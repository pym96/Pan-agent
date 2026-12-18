import hashlib, json, os, shutil, signal, subprocess, time
import pytest
from conftest import archive_script, response, tool, verifier_heartbeat_command

def terminal(events):
    return next(e for e in reversed(events) if e.get('type')=='execution.terminal')

def test_real_fixed_rate(case):
    code,events,stderr=case['run']()
    assert code==0,stderr
    starts=[e for e in events if e.get('type')=='execution.attempt']
    assert len(starts)==4
    assert all(0<=e['actual']-e['planned']<=500 and e['actual']<e['deadline'] for e in starts)
    assert terminal(events)['counts']['modelCalls']==4
    assert terminal(events)['reason']=='deadline_exceeded'
    assert next(e for e in events if e.get('type')=='execution.stop_latency')['ms']<=5000
    assert_fixed_archives(case, events)

def test_deadline_during_seal(interrupted_seal):
    case, events = interrupted_seal
    assert len(list((case['root']/'memory').glob('*/runs/*/manifest.json'))) == 3
    assert_fixed_archives(case, events)
    assert len(list((case['root']/'reopened/runs').glob('*/manifest.json'))) == 4

@pytest.mark.parametrize('fault, expected', [
    ('missing', 'worker identities'),
    ('corrupt', 'ArchiveIntegrityError'),
    ('incomplete', 'worker settlement'),
    ('earlier', 'missing immediate seal'),
])
def test_reject_invalid_seal(interrupted_seal, fault, expected):
    case, events = interrupted_seal
    runs = case['root']/'memory/loop/runs'
    last = runs/'worker-4/events.jsonl'
    if fault == 'missing':
        last.parent.rename(case['root']/'removed')
    elif fault == 'corrupt':
        path = runs/'worker-2/events.jsonl'
        path.write_bytes(path.read_bytes().replace(b'run.started', b'run.changed'))
    elif fault == 'incomplete':
        last.write_bytes(b''.join(last.read_bytes().splitlines(keepends=True)[:-1]))
    elif fault == 'earlier':
        (runs/'worker-2/manifest.json').unlink()
    with pytest.raises(AssertionError, match=expected):
        assert_fixed_archives(case, events)

def read_archives(case, directory):
    return archive_script(case, """
        const store = await RunArchiveStore.open(process.argv[1]);
        const archives = {};
        for (const {runId} of await store.listRuns()) {
            archives[runId] = [await store.readManifest(runId), await store.readArchive(runId)];
        }
        console.log(JSON.stringify(archives));
    """, directory.resolve())

def assert_fixed_archives(case, events):
    root = case['root']
    controller = json.loads((root/'state/execution.json').read_text())['archiveRunId']
    state = root/'state/archive'
    assert list((state/'runs').iterdir()) == [state/'runs'/controller]
    assert (state/'runs'/controller/'manifest.json').is_file()
    seal, records = read_archives(case, state)[controller]
    assert (seal['run_id'], seal['settled_state'], seal['settled_reason']) == (controller, 'failed', 'deadline_exceeded')
    assert [{k:v for k,v in r.items() if k != 'atUtc'} for r in records[:-1]] == events
    assert records[-1] == dict(type='run.settled', settled_state='failed', reason='deadline_exceeded')

    def matching(kind):
        return [e for e in events if e['type'] == kind]

    attempts = matching('execution.attempt')
    starts = [e for e in matching('worker.observation') if e['observation']['type'] == 'run.started']
    ids = [e['observation']['runId'] for e in starts]
    assert len(ids) == len(set(ids)) == 4
    assert len({e['attemptId'] for e in attempts}) == 4
    assert [e['attemptId'] for e in starts] == [e['attemptId'] for e in attempts]
    memory = root/'memory'/controller
    assert set((root/'memory').glob('*/runs/*')) == {memory/'runs'/i for i in ids}, 'worker identities'

    # Only the last attempt can be interrupted between durable settlement and seal.
    settled = matching('execution.attempt_settled')
    assert len(settled) in (3, 4)
    for i, event in enumerate(settled):
        assert event['attemptId'] == attempts[i]['attemptId']
        result = event['result']
        assert result['runId'] == ids[i] and result['archiveSealed'] is True
        assert (result['status'], result['reason']) == ('completed', 'assistant_completed')
        assert (memory/'runs'/ids[i]/'manifest.json').is_file(), 'missing immediate seal'
    if len(settled) == 3:
        stop, = matching('execution.stop_requested')
        confirmed, = matching('execution.stop_confirmed')
        assert stop['reason'] == terminal(events)['reason'] == 'deadline_exceeded'
        assert stop['at'] >= attempts[-1]['deadline'] and confirmed['confirmed'] is True
        assert events.index(starts[-1]) < events.index(stop) < events.index(confirmed) < events.index(terminal(events))

    # Keep the raw evidence, including any unpublished seal.
    assert_worker_reopen(case, shutil.copytree(memory, root/'reopened'), ids)

def assert_worker_reopen(case, copy, ids):
    def snapshot():
        return {p: p.read_bytes() for p in copy.glob('runs/*/*.json*')}

    before = snapshot()
    for _ in range(2):
        archives = read_archives(case, copy)
        assert set(archives) == set(ids)
        for run_id, (seal, records) in archives.items():
            assert seal['run_id'] == run_id
            assert (seal['settled_state'], seal['settled_reason']) == ('terminal', 'assistant_completed'), 'worker settlement'
            assert records[0]['type'] == 'run.started' and records[0]['runId'] == run_id
            assert records[-2] == dict(type='run.terminal', runId=run_id, status='completed', reason='assistant_completed')
            assert records[-1] == dict(type='run.settled', settled_state='terminal', reason='assistant_completed')
        after = snapshot()
        # Only the first open can add the fourth seal. Never replace existing bytes.
        final_seal = copy/'runs'/ids[-1]/'manifest.json'
        before.setdefault(final_seal, after[final_seal])
        assert before == after

@pytest.mark.parametrize('value',['0s','-1s','NaNs','999999999999h'])
def test_invalid_has_no_effects(case,value):
    args=case['base'][:];args[args.index('--for')+1]=value
    code,events,_=case['run'](args)
    assert code==2 and not events
    assert not (case['root']/'state').exists()

def test_goal_fail_feedback_pass(goal):
    goal['fixture'].write_text(json.dumps([tool('write',{'path':'result.txt','content':'wrong'},'a'),response(),tool('write',{'path':'result.txt','content':'correct'},'b'),response()]))
    args=goal['args']+['--total-model-calls','4','--total-tool-calls','2']
    code,events,stderr=goal['run'](args)
    assert code==0, (events,stderr)
    assert [e['verdict']['status'] for e in events if e.get('type')=='goal.verdict']==['FAIL','PASS']
    assert terminal(events)['reason']=='succeeded' and terminal(events)['counts']['modelCalls']==4
    tasks=[e['observation']['task'] for e in events if e.get('type')=='worker.observation' and e['observation']['type']=='run.started']
    assert 'Independent verification feedback' in tasks[1]
    assert len([e for e in events if e.get('type')=='execution.attempt'])==2
    assert (goal['workspace']/'result.txt').read_text()=='correct'

@pytest.mark.parametrize('exit_code,expected',[(2,'needs_review'),(1,'deadline_exceeded')])
def test_unknown_vs_repeated_fail(goal,exit_code,expected):
    goal['verifier'].write_text(json.dumps({'version':'v1','command':f'exit {exit_code}','seconds':1}))
    goal['fixture'].write_text(json.dumps([response()]*300))
    args=goal['args'][:];args[args.index('--for')+1]='700ms'
    code,events,stderr=goal['run'](args)
    assert code==1,(events,stderr)
    assert terminal(events)['reason']==expected
    assert not any(e.get('type')=='goal.verdict' and e['verdict']['status']=='PASS' for e in events)

def test_mutating_verifier_cannot_authorize_success(goal):
    (goal['workspace']/'result.txt').write_text('original')
    goal['verifier'].write_text(json.dumps({'version':'v1','command':'chmod u+w result.txt; echo changed > result.txt; exit 0','seconds':1}))
    code,events,_=goal['run'](goal['args']);assert code==1;assert terminal(events)['reason']=='needs_review'

def test_per_run_limit_and_outer_limit(case):
    case['fixture'].write_text(json.dumps([response()]*20))
    code,events,_=case['run'](case['base']+['--total-model-calls','1'])
    assert code==1 and terminal(events)['reason']=='budget_exhausted'
    assert terminal(events)['counts']['modelCalls']==1

def test_uncooperative_shell_stop_and_sentinel(case):
    case['fixture'].write_text(json.dumps([tool('bash',{'command':"trap '' TERM; while :; do echo beat >> heartbeat; sleep 0.05; done"},'shell')]))
    sentinel=subprocess.Popen(['sleep','20'])
    try:
        code,events,stderr=case['run']()
        assert code==0,(events,stderr)
        assert terminal(events)['reason']=='deadline_exceeded'
        assert any(e.get('type')=='process.owned' for e in events)
        beat=case['workspace']/'heartbeat';before=beat.read_bytes();time.sleep(.2);assert beat.read_bytes()==before
        assert sentinel.poll() is None
        assert next(e for e in events if e.get('type')=='execution.stop_confirmed')['confirmed']
    finally:
        sentinel.terminate();sentinel.wait()

def test_state_reuse_is_inspect_only(case):
    args=case['base'][:];args[args.index('--for')+1]='300ms'
    code,events,_=case['run'](args);assert code==0
    code,events,_=case['run'](args);assert code==2 and not events
    code,events,_=case['run']([str(case['installed']),'execution','inspect','--state',str(case['root']/'state')]);assert code==0 and events[0]['result']['reason']=='deadline_exceeded'

def test_controller_crash_stops_worker_and_preserves_uncertain_admission(case):
    case['fixture'].write_text(json.dumps([{'kind':'pending'}]))
    killed=False
    def crash(event,proc):
        nonlocal killed
        if event.get('type')=='budget.reserved' and not killed:
            meta=json.loads((case['root']/'state'/'execution.json').read_text());os.kill(meta['controllerPid'],signal.SIGKILL);killed=True
    code,events,_=case['run'](on_event=crash);assert code!=0 and killed
    assert not (case['root']/'state'/'result.json').exists()
    raw=next((case['root']/'state'/'archive'/'runs').glob('*/events.jsonl')).read_text();assert 'budget.reserved' in raw
    time.sleep(.2)
    identity=next(e for e in events if e.get('type')=='worker_identity')
    try: os.kill(identity['workerPid'],0)
    except ProcessLookupError: pass
    else: pytest.fail('worker remained after controller death')

def test_frozen_supervisor_returns_bounded_unknown(case):
    case['fixture'].write_text(json.dumps([{'kind':'pending'}]))
    args=case['base'][:];args[args.index('--for')+1]='2s'
    supervisor=None;frozen=False
    def freeze(event,proc):
        nonlocal supervisor,frozen
        if event.get('type')=='worker_identity': supervisor=event['supervisorPid']
        if event.get('type')=='budget.reserved' and supervisor and not frozen:
            os.kill(supervisor,signal.SIGSTOP);frozen=True
    try:
        code,events,stderr=case['run'](args,on_event=freeze)
        assert frozen and code==1,(events,stderr)
        assert terminal(events)['reason']=='stop_unconfirmed'
        latency=next(e for e in events if e.get('type')=='execution.stop_latency')
        assert latency['ms']<=5000 and not latency['workerConfirmed']
    finally:
        if supervisor:
            try:os.kill(supervisor,signal.SIGCONT)
            except ProcessLookupError:pass

def test_verifier_timeout_survives_cli_death(goal):
    root=goal['root'];pidfile=root/'verifier.pid';heartbeat=root/'verifier.heartbeat'
    goal['verifier'].write_text(json.dumps({'version':'R-parent-death','command':verifier_heartbeat_command(pidfile,heartbeat),'seconds':2}))
    args=goal['args'][:];args[args.index('--for')+1]='10s'
    # No child-cleaning wrapper: it would mask the product's missing owner.
    with (root/'death.stdout').open('w') as out,(root/'death.stderr').open('w') as err:
        proc=subprocess.Popen(args,stdin=subprocess.DEVNULL,stdout=out,stderr=err,start_new_session=True)
        pid=None
        try:
            until=time.monotonic()+4
            while not pidfile.exists() and time.monotonic()<until:time.sleep(.02)
            assert pidfile.exists(),'verifier did not start'
            pid=int(pidfile.read_text());before=heartbeat.stat().st_size
            inventory=subprocess.check_output(['ps','-axo','pid=,ppid=,pgid=,rss=,lstart=,command='],text=True)
            rows=[line for line in inventory.splitlines() if len(line.split(None,2))>=3]
            owned={proc.pid}
            while True:
                more={int(line.split(None,2)[0]) for line in rows if int(line.split(None,2)[1]) in owned}
                if more<=owned:break
                owned|=more
            (root/'process-inventory.txt').write_text('\n'.join(line for line in rows if int(line.split(None,2)[0]) in owned))
            assert len(owned)<=12
            os.kill(proc.pid,signal.SIGKILL);proc.wait(timeout=3);time.sleep(3)
            after=heartbeat.stat().st_size
            current=subprocess.run(['ps','-p',str(pid),'-o','stat='],capture_output=True,text=True).stdout.strip()
            assert not current or current.startswith('Z'),current
            assert after-before<40,(before,after)
            assert not (root/'state'/'result.json').exists()
        finally:
            if pid:
                try:os.killpg(pid,signal.SIGKILL)
                except ProcessLookupError:pass
            if proc.poll() is None:proc.kill();proc.wait()

def test_frozen_verifier_owner_parent_fallback_and_sentinel(goal):
    root=goal['root'];pidfile=root/'owner-verifier.pid';heartbeat=root/'owner-verifier.heartbeat'
    goal['verifier'].write_text(json.dumps({'version':'owner-stop','command':verifier_heartbeat_command(pidfile,heartbeat),'seconds':2}))
    args=goal['args'][:];args[args.index('--for')+1]='10s'
    sentinel=subprocess.Popen(['sleep','20']);pid=None;owner=None
    with (root/'owner.stdout').open('w') as out,(root/'owner.stderr').open('w') as err:
        proc=subprocess.Popen(args,stdin=subprocess.DEVNULL,stdout=out,stderr=err,start_new_session=True)
        try:
            until=time.monotonic()+4
            while not pidfile.exists() and time.monotonic()<until:time.sleep(.02)
            assert pidfile.exists()
            pid=int(pidfile.read_text());owner=int(subprocess.check_output(['ps','-p',str(pid),'-o','ppid='],text=True))
            rows=subprocess.check_output(['ps','-axo','pid=,ppid=,pgid=,rss=,lstart=,command='],text=True).splitlines()
            owned={proc.pid,sentinel.pid}
            while True:
                more={int(line.split(None,2)[0]) for line in rows if int(line.split(None,2)[1]) in owned}
                if more<=owned:break
                owned|=more
            (root/'owner-process-inventory.txt').write_text('\n'.join(line for line in rows if int(line.split(None,2)[0]) in owned))
            assert len(owned)+2<=12  # pytest and its outer watchdog
            os.kill(owner,signal.SIGSTOP);time.sleep(5)
            current=subprocess.run(['ps','-p',str(pid),'-o','stat='],capture_output=True,text=True).stdout.strip()
            assert not current,current
            before=heartbeat.read_bytes();time.sleep(.1);assert heartbeat.read_bytes()==before
            proc.wait(timeout=2);assert proc.returncode==1
            assert json.loads((root/'state/result.json').read_text())['reason']=='needs_review'
            events=[json.loads(line) for line in (root/'owner.stdout').read_text().splitlines()]
            assert any(e.get('type')=='verifier.owned' and e['pid']==pid for e in events)
            stop=next(e for e in events if e.get('type')=='verifier.stop')
            ack=next(e for e in events if e.get('type')=='verifier.ownership_ack')
            assert stop['confirmed'] and ack['pid']==pid
            assert ack['at']<stop['deadline']<=stop['stopRequestedAt']<=stop['killRequestedAt']<=stop['confirmedAt']
            assert sentinel.poll() is None
        finally:
            if owner:
                try:os.kill(owner,signal.SIGCONT)
                except ProcessLookupError:pass
            if pid:
                try:os.killpg(pid,signal.SIGKILL)
                except ProcessLookupError:pass
            if proc.poll() is None:proc.kill();proc.wait()
            sentinel.terminate();sentinel.wait()


@pytest.mark.parametrize('component', [
    pytest.param('ascii', id='ascii'),
    pytest.param('中文', id='unicode'),
    pytest.param('with space', id='space'),
    pytest.param("single'quote", id='single-quote'),
    pytest.param('double"quote', id='double-quote'),
    pytest.param('percent%20#hash', id='percent-hash'),
    pytest.param('$(touch dollar-canary)`touch backtick-canary`', id='substitution'),
    pytest.param('semi; touch semicolon-canary; #', id='semicolon'),
    pytest.param('中文 space \'" %# $(touch combined-canary)\n*?', id='combined'),
])
def test_verifier_output_paths_are_data(goal, component):
    # Exercise the same command as the two fault-injection tests through the
    # installed CLI, not a quote function or a source-only subprocess surrogate.
    root = goal['root']
    markers = root / component
    markers.mkdir()
    pidfile, heartbeat = markers / 'verifier.pid', markers / 'verifier.heartbeat'
    goal['verifier'].write_text(json.dumps({
        'version': 'output-path-data',
        'command': verifier_heartbeat_command(pidfile, heartbeat),
        'seconds': 2,
    }))
    args = goal['args'][:]
    args[args.index('--for') + 1] = '10s'
    observation = {}

    def observe(event, proc):
        if event.get('type') != 'verifier.ownership_ack':
            return
        until = time.monotonic() + 1
        while (not pidfile.exists() or not heartbeat.exists()) and time.monotonic() < until:
            time.sleep(.01)
        observation['pid'] = pidfile.read_text() if pidfile.exists() else None
        observation['owned_pid'] = event['pid']
        observation['before'] = heartbeat.stat().st_size if heartbeat.exists() else 0
        time.sleep(.15)
        observation['after'] = heartbeat.stat().st_size if heartbeat.exists() else 0

    code, events, stderr = goal['run'](args, on_event=observe)
    (root / 'path-observation.json').write_text(json.dumps(observation, indent=2))
    assert code == 1, (events, stderr)
    assert terminal(events)['reason'] == 'needs_review'
    assert observation.get('pid') == str(observation.get('owned_pid')) + '\n', observation
    assert 0 < observation['before'] < observation['after'], observation
    assert set(p.name for p in markers.iterdir()) == {'verifier.pid', 'verifier.heartbeat'}
    # The verifier's snapshot is retained under state/candidates. Any command
    # substitution or semicolon canary would leave a file there.
    assert not list((root / 'state' / 'candidates').rglob('*canary'))
    stopped = next(e for e in events if e.get('type') == 'verifier.stop')
    assert stopped['confirmed'] and stopped['owned']['pid'] == observation['owned_pid']
    before = heartbeat.read_bytes()
    time.sleep(.1)
    assert heartbeat.read_bytes() == before
    current = subprocess.run(['ps', '-p', str(observation['owned_pid']), '-o', 'stat='], capture_output=True, text=True).stdout.strip()
    assert not current, current


def test_crash_inspect_and_refused_restart_preserve_effect_and_reservations(case):
    """Kill the real controller after an effect; observation must not become replay."""
    root=case['root']; effect=case['workspace']/'effects.txt'
    marker='ONBOARD163-effect-once'
    case['fixture'].write_text(json.dumps([tool('bash',{'command':f"printf '%s\\n' {marker} >> effects.txt"},'once'),{'kind':'pending'}]))
    args=case['base'][:];args[args.index('--for')+1]='20s'
    inventory={}; events=[]; answered=set(); killed=False
    def birth(pid):
        return subprocess.run(['ps','-p',str(pid),'-o','lstart='],capture_output=True,text=True,timeout=2).stdout.strip()
    def read_events():
        result=[]
        for line in (root/'crash.stdout').read_text().splitlines():
            try: result.append(json.loads(line))
            except ValueError: pass
        return result
    with (root/'crash.stdout').open('w') as out, (root/'crash.stderr').open('w') as err:
        # No normal-exit descendant-cleaning wrapper: that could hide failed
        # product cleanup after controller death. The finally block is teardown.
        proc=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=out,stderr=err,text=True,start_new_session=True)
        inventory[proc.pid]=birth(proc.pid)
        try:
            until=time.monotonic()+6
            while proc.poll() is None and time.monotonic()<until:
                events=read_events()
                for event in events:
                    if event.get('type')=='worker_identity':
                        for key in ('workerPid','supervisorPid'):
                            pid=event[key]
                            if pid not in inventory: inventory[pid]=birth(pid)
                    if event.get('type')=='approval.request':
                        request=event['request']['requestId']
                        if request not in answered:
                            proc.stdin.write(json.dumps({'requestId':request,'decision':'allow-once'})+'\n');proc.stdin.flush();answered.add(request)
                reservations=[e for e in events if e.get('type')=='budget.reserved']
                if sum(e['ticket']['count'] for e in reservations if e['ticket']['kind']=='model')==2:
                    assert effect.read_text()==marker+'\n'
                    os.kill(proc.pid,signal.SIGKILL);killed=True;break
                time.sleep(.02)
            assert killed,events
            proc.wait(timeout=3)
            # Product ownership, not fixture teardown, must stop both owners.
            until=time.monotonic()+5
            while any(birth(pid)==identity for pid,identity in inventory.items()) and time.monotonic()<until:
                time.sleep(.05)
            assert all(birth(pid)!=identity for pid,identity in inventory.items()),inventory
            assert not (root/'state/result.json').exists()
            reservations=[e for e in events if e.get('type')=='budget.reserved']
            assert [e['ticket']['kind'] for e in reservations]==['model','tools','model']
            raw=next((root/'state/archive/runs').glob('*/events.jsonl')).read_text()
            assert all(e['ticket']['id'] in raw for e in reservations)
            def snapshot():
                return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest()
                    for directory in ('state','memory','workspace') for p in (root/directory).rglob('*') if p.is_file()}
            before=snapshot()
            inspect=subprocess.run([str(case['installed']),'execution','inspect','--state',str(root/'state')],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=5)
            (root/'inspect.stdout').write_text(inspect.stdout);(root/'inspect.stderr').write_text(inspect.stderr)
            assert inspect.returncode==0
            observation=json.loads(inspect.stdout)
            assert observation['result']['reason']=='interrupted_or_active'
            retry=subprocess.run(args,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=5)
            (root/'retry.stdout').write_text(retry.stdout);(root/'retry.stderr').write_text(retry.stderr)
            assert retry.returncode==2 and 'EEXIST' in retry.stdout+retry.stderr
            assert snapshot()==before
            assert effect.read_text()==marker+'\n'
            (root/'recovery-observations.json').write_text(json.dumps({'effect_id':marker,'effect_count':1,'reservations':reservations,'inspect':observation,'refused_restart_exit':retry.returncode,'file_hashes_before_and_after':before,'owned_processes':inventory,'owned_observed_absent':True},indent=2)+'\n')
        finally:
            # Only fixture-owned identities; never broad pkill or unrelated PID.
            for pid,identity in inventory.items():
                if identity and birth(pid)==identity:
                    try: os.kill(pid,signal.SIGKILL)
                    except ProcessLookupError: pass
            if proc.poll() is None: proc.kill()
            proc.wait(timeout=5)
            proc.stdin.close()
