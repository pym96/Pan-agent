# Memory

Memory formats and packaged Runbook bytes are preserved.

- [`run-archive.ts`](run-archive.ts): append-only then sealed Run Archive.
- [`retrospective-ledger.ts`](retrospective-ledger.ts): post-run ledger.
- [`serialization.ts`](serialization.ts) encodes archive and ledger JSON and hashes stored bytes.
- [`runbook.ts`](runbook.ts): versioned Runbook loading/editing.

Each active writer or recoverer holds an exclusive transaction on its own empty
SQLite file in `runs.owners/<run-id>/lock`, using Node's built-in SQLite module.
The file has a stable name and inode. The local OS releases the lock on process
exit (including SIGKILL). There is one directory and empty file per identity,
and one open connection per active writer. A session releases its writer on
every exit path. Direct callers should settle or close writers they abandon.
No archive bytes are stored in SQLite.

Use one machine and a local filesystem with working SQLite advisory locks and
atomic rename on macOS or Linux. Keep the ownership directory with the archive
while processes are active. A legacy run without a manifest is recoverable
after old Pan processes have exited. Old binaries do not take or check these
locks, so stop them before sharing an upgraded archive root. Shared/network
filesystems and abrupt power loss are outside this process-crash guarantee.

Opening sealed history only stats manifest paths; reads work from a read-only
archive without creating ownership files or loading SQLite. New writes and
recovery require writable local storage and the built-in `node:sqlite` in
supported Node releases (package minimum 22.19.0). Node 22 can print its
experimental SQLite warning on the first write. Root aliases resolve to the
same physical runs directory for locking. Only an absent manifest and an
available lock permit recovery. Read/lock errors propagate, and malformed
complete records remain in place for inspection.

Recovery opens the original events file for reading and writing, keeping its
inode, permissions, ownership, ACL and hard links. A read-only events file
remains unsealed if the OS denies write access. Complete records missing only
their final newline keep their bytes. Before repairing a tail in place, Pan
records its inode identity, byte counts and hashes in a private
`tail-repair.json` in the run's ownership directory. After a crash it verifies
the original prefix and recognizes a partial settlement append. It removes the
repair metadata after syncing the final bytes. Recovery never stages a copy of
an events file, and creates new recovery manifests with mode 0600.
