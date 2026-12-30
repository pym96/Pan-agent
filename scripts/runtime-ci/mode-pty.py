"""Installed CLI, sealed events, deterministic SSE and a non-launching desktop spy."""
import fcntl
import json
import os
from pathlib import Path
import signal
import struct
import sys
import termios

from installed_pty import Terminal

cli, root = (Path(arg).resolve() for arg in sys.argv[1:])
root.mkdir()
work, home, memory = root / "work", root / "home", root / "memory"
work.mkdir()
(home / ".pan-agent").mkdir(parents=True)
settings = home / ".pan-agent/settings.json"
settings.write_text(json.dumps(dict(schemaVersion=1, provider="deepseek", modelId="deepseek-v4-flash",
                                    thinkingLevel="high", credentialSource="environment",
                                    permissions={"deny": ["bash(touch forbidden)"]})))
initial = settings.read_bytes()
(root / "outside.txt").write_text("host-visible")
(work / "marker.txt").write_text("ordinary")
commands = {
    "Boundary": "/bin/sh -c 'if test -r ../outside.txt; then echo host >> observed; else echo native >> observed; fi'",
    "Deny": "touch forbidden",
    "Fail": "exit 42",
}
links = {
    "Find a page and open it": "https://store.steampowered.com/search/?tags=4231%2C4236&os=mac",
    "Open another link": "https://example.org/declined",
    "Open a long link": "https://example.org/" + "X" * 300 + "END",
    "Open unavailable link": "https://example.org/failed",
}
log = root / "launcher.jsonl"
log.touch()
env = dict(PATH=os.environ["PATH"], HOME=str(home), TERM="xterm-256color", DEEPSEEK_API_KEY="synthetic",
           PAN_TURN_GATE=str(root / "release"), PAN_LAUNCH_LOG=str(log), PAN_TEST_MODEL_LOG=str(root / "requests.jsonl"),
           PAN_TEST_HOST_COMMANDS=json.dumps(commands), PAN_TEST_LINKS=json.dumps(links),
           NODE_OPTIONS="--import=" + Path(__file__).with_name("mode-model.mjs").as_uri())


def launches():
    return [json.loads(row) for row in log.read_text().splitlines()]


def task(name, approval=False):
    term.send(name + "\r")
    term.wait("· running ·")
    if approval:
        term.wait("Approval required")
        term.wait("Selected: Deny")
        term.send("\x1b[B\r")
    term.wait("Observed result")
    term.wait("· idle ·")


def resize(width, height):
    term.offset = len(term.buffer)
    fcntl.ioctl(term.master, termios.TIOCSWINSZ, struct.pack("HHHH", height, width, 0, 0))
    term.process.send_signal(signal.SIGWINCH)


def browser(name, allow):
    before = len(launches())
    term.send(name + "\r")
    term.wait("open_url · Host browser")
    term.wait(links[name])
    term.wait("Selected: Deny")
    assert len(launches()) == before
    term.send("\x1b[B\r" if allow else "\r")
    term.wait("Observed result")
    term.wait("· idle ·")
    assert len(launches()) == before + int(allow)


# Linux native setup requires the dedicated FUSE runner. Full-access does not.
modes = ["strict", "auto", "full-access", "adaptive"] if sys.platform == "darwin" else ["full-access"]
for mode in modes:
    args = [] if mode == "adaptive" else ["--mode", mode]
    plain = mode == "auto"
    term = Terminal(cli, args + ["--memory-root", str(memory)], work,
                    {**env, **({"NO_COLOR": "1"} if plain else {})})
    try:
        term.wait("FULL ACCESS" if mode == "full-access" else mode)
        term.wait("Write a task.")
        if mode == "full-access":
            term.wait("WARNING · FULL ACCESS · no sandbox")
        term.wait("· idle ·")
        for command, expected in [(":help", "--mode adaptive"), (":details", "Session mode: " + mode)]:
            term.send(command + "\r")
            term.wait(expected)
            term.send("\x07")
            term.wait("· idle ·")
        asks = mode in ["strict", "adaptive"]
        task("Boundary", asks)
        assert (work / "observed").read_text().splitlines()[-1] == ("host" if mode == "full-access" else "native")
        task("Deny")
        assert not (work / "forbidden").exists()
        if mode == "strict":
            task("Read marker", True)
            assert b"Trust shell for this session" not in term.buffer
            task("Open another link")
            assert not launches()
        elif mode == "full-access":
            task("Find a page and open it")
            assert launches()[-1]["args"][-1] == links["Find a page and open it"]
        else:
            task("Fail", asks)
            browser("Open another link", False)
            browser("Find a page and open it", True)
            browser("Open unavailable link", True)
            size = len(launches())
            term.send("Open a long link\r")
            term.wait("Selected: Deny")
            term.send("\x1b[B")
            term.wait("Selected: Allow once")
            resize(40, 12)
            term.wait("Review all pages")
            term.send("\x1b[B")
            term.send("\x1b[6~")
            term.wait("END")
            term.wait("Selected: Deny")
            term.send("\x03")
            term.wait("· idle ·")
            assert len(launches()) == size
        if mode == "full-access":
            requests = root / "requests.jsonl"
            before = len(requests.read_text().splitlines())
            term.send("Read marker original\r")
            term.wait("Ctrl-T Steer")
            term.wait("Ctrl-F Follow-up")
            term.until(lambda: (root / "release.started").exists(), "model exchange")
            term.send("Read marker later\x06")
            term.wait("Pending Follow 1")
            term.send("Read marker now\x14")
            term.wait("Pending Steer 1 / Follow 1")
            term.send("untouched draft")
            term.wait("untouched draft")
            (root / "release").touch()
            term.wait("Skipped for steer")
            term.wait("Steer sent")
            term.wait("Follow-up")
            term.wait("Observed result")
            term.wait("untouched draft")
            term.wait("· idle ·")
            calls = [json.loads(row)["messages"] for row in requests.read_text().splitlines()[before:]]
            assert len(calls) == 5, calls
            assert calls[1][-1] == {"role": "user", "content": "Read marker now"}
            assert calls[1][-2]["role"] == "tool" and "steered" in calls[1][-2]["content"]
            assert calls[3][-1] == {"role": "user", "content": "Read marker later"}
            assert "untouched draft" not in str(calls)
            runs = []
            for archive in (memory / "runs").glob("*/events.jsonl"):
                events = [json.loads(row)["record"] for row in archive.read_text().splitlines()]
                if events[0]["task"] in ("Read marker original", "Read marker later"):
                    assert events[-1]["type"] == "run.settled"
                    assert sum(e["type"] == "tool.started" for e in events) == 1
                    runs.append(events[0]["runId"])
            assert len(set(runs)) == 2
            print("TURN/1 installed steering and follow-up PASS", flush=True)

            # At minimum size, release the primary exchange first. Its read
            # must stay blocked until the separate classifier returns.
            term.send("\x15")
            resize(40, 12)
            term.wait("· idle ·")
            (root / "release").unlink()
            (root / "release.started").unlink()
            before = len(requests.read_text().splitlines())
            term.send("Read marker original\r")
            term.wait("Enter sends")
            term.wait("Ctrl-T Steer")
            term.until(lambda: (root / "release.started").exists(), "model gate")
            term.send("Read marker differently\r")
            term.wait("Classifying")
            term.wait("Ctrl-G")
            term.until(lambda: (root / "release.intent.started").exists(), "intent gate")
            (root / "release").touch()
            term.wait("Received")
            assert len(requests.read_text().splitlines()) == before + 2
            (root / "release.intent").touch()
            term.wait("Pending Steer 1")
            term.wait("Skipped for steer")
            term.wait("Steer sent")
            term.wait("Observed result")
            term.wait("· idle ·")
            calls = [json.loads(row) for row in requests.read_text().splitlines()[before:]]
            assert len(calls) == 4, calls
            classifier = calls[0]
            assert len(classifier["messages"]) == 2 and "tools" not in classifier
            assert json.loads(classifier["messages"][1]["content"]) == {
                "task": "Read marker original", "phase": "model", "input": "Read marker differently"}
            assert "steered" in calls[2]["messages"][-2]["content"]
            assert calls[2]["messages"][-1]["content"] == "Read marker differently"
            assert "Classify timing" not in str(calls[1:])
            (root / "release").unlink()
            (root / "release.started").unlink()
            term.send("Read marker original\r")
            term.until(lambda: (root / "release.started").exists(), "second model gate")
            (root / "release.intent").unlink()
            term.send("other request\r")
            term.wait("Classifying")
            term.wait("Ctrl-T Steer")
            term.send("\x07")
            term.wait("Dismissed")
            term.wait("other request")
            (root / "release").touch()
            term.wait("Observed result")
            term.wait("other request")
            term.wait("· idle ·")
            assert "other request" not in requests.read_text().splitlines()[-1]
            print("ROUTE/1 installed 40x12 concurrent routing and dismissal PASS", flush=True)

            # A model saying "ambiguous" must not leave the primary call
            # waiting for a second key, even at the minimum screen size.
            term.send("\x15")
            (root / "release.intent").touch()
            (root / "release").unlink()
            (root / "release.started").unlink()
            before = len(requests.read_text().splitlines())
            term.send("Read marker original\r")
            term.until(lambda: (root / "release.started").exists(), "third model gate")
            term.send("Read marker another way\r")
            term.wait("Steer · Unsure")
            term.wait("Ctrl-B timing")
            (root / "release").touch()
            term.wait("Skipped for steer")
            term.wait("Steer sent")
            term.wait("Observed result")
            term.wait("· idle ·")
            calls = [json.loads(row) for row in requests.read_text().splitlines()[before:]]
            assert len(calls) == 4 and "max_tokens" in calls[0]
            assert calls[2]["messages"][-1] == {"role": "user", "content": "Read marker another way"}
            assert "steered" in calls[2]["messages"][-2]["content"]

            # Explicit correction of an automatically routed follow-up.
            (root / "release").unlink()
            (root / "release.started").unlink()
            before = len(requests.read_text().splitlines())
            term.send("Read marker original\r")
            term.until(lambda: (root / "release.started").exists(), "fourth model gate")
            term.send("Next, Read marker again\r")
            term.wait("Pending Follow 1")
            term.send("\x02")
            term.wait("Left/Right")
            term.wait("Ctrl-T Steer")
            term.send("\x14")
            term.wait("Pending Steer 1")
            (root / "release").touch()
            term.wait("Skipped for steer")
            term.wait("Steer sent")
            term.wait("Observed result")
            term.wait("· idle ·")
            calls = [json.loads(row) for row in requests.read_text().splitlines()[before:]]
            assert len(calls) == 3 and "steered" in calls[1]["messages"][-2]["content"]
            assert calls[1]["messages"][-1] == {"role": "user", "content": "Next, Read marker again"}
            print("ENTER/1 installed 40x12 automatic fallback and optional timing correction PASS", flush=True)
        term.send("\x04")
        term.wait("Pan closed")
        assert term.process.wait(timeout=8) == 0
        assert settings.read_bytes() == initial
        assert b"private-launcher-canary" not in term.buffer
        print(mode, "PASS", flush=True)
    finally:
        term.close(root / (mode + ".pty"))

assert len(launches()) == (5 if sys.platform == "darwin" else 1)
for item in launches():
    assert item["file"] == ("/usr/bin/open" if sys.platform == "darwin" else "/usr/bin/gio")
    assert item["cwd"] == "/" and item["shell"] is False
    assert not {"NODE_OPTIONS", "BROWSER", "DEEPSEEK_API_KEY"}.intersection(item["envKeys"])
for archive in (memory / "runs").glob("*/events.jsonl"):
    records = [json.loads(row)["record"] for row in archive.read_text().splitlines()]
    boundary, = [r for r in records if r["type"] == "execution.boundary"]
    assert boundary["mode"] in modes
    for r in records:
        if r.get("toolName") == "open_url":
            assert "example.org" not in str(r) and "steampowered" not in str(r)
        if r["type"] == "tool.settled" and r["toolName"] == "bash":
            expected = {"strict": "allow-once", "adaptive": "allow-once", "auto": "auto", "full-access": "full-access"}
            assert r["details"]["authorization"]["decision"] == ("deny" if r["text"] == "permission_denied" else expected[boundary["mode"]])
