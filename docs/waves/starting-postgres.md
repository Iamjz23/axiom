# Starting PostgreSQL here: `pg_ctl start` is the wrong tool

Written after a Postgres outage that took ~25 minutes to diagnose and had nothing to do with the
code. The symptom looked alarming — the API refused to boot with
`psycopg_pool.PoolTimeout: pool initialization incomplete after 15 sec`, which reads like a
database or connection bug.

## What actually happened

`pg.log` held the real answer, several layers below the API's message:

```
LOG:  startup process (PID 26428) was terminated by exception 0xC0000142
LOG:  aborting startup due to startup process failure
```

`0xC0000142` is `STATUS_DLL_INIT_FAILED` — a Windows process dying while initialising DLLs. It is
an **environment** failure, not a data or code failure. Two contributing causes were found:

1. **`pg_ctl start` from this MSYS/git-bash shell is unreliable.** Launched in the foreground it
   blocks (the postmaster holds the parent), so it hits any timeout and takes the server down with
   it. Launched via `Start-Process` it silently failed to start anything.
2. **Orphaned uv Python processes had accumulated**: 14 `uv`/`cpython-3.12` pairs left behind by
   repeated `uv run --project` invocations, on top of 377 total processes and 159k handles. Each
   holds DLL init state, which is what makes `0xC0000142` likely.

## What works

Run `postgres.exe` **directly**, as a background process, with the data directory explicit:

```bash
# the postmaster must outlive the shell that starts it — use a background process,
# not pg_ctl, and not `timeout`, which kills the server when it expires
./tools/pgsql/bin/postgres.exe -D "C:/Users/jerem/AppData/Local/axiom/pgdata" -p 55432
```

Then wait for readiness rather than assuming it:

```bash
for i in $(seq 1 12); do
  sleep 5
  pg_isready -h 127.0.0.1 -p 55432 | grep -q "accepting connections" && break
done
```

`pg_isready` reports three distinct states worth distinguishing:

| output | meaning |
| --- | --- |
| `no response` | nothing listening — the postmaster died or never started |
| `rejecting connections` | **up and recovering**; wait, do not restart |
| `accepting connections` | ready |

"rejecting connections" during recovery is normal and took about 5 s here after a crash. Killing
the server at that point because it "is not working" restarts the whole cycle.

## The diagnosis order that works

1. `pg_isready` — is anything listening at all?
2. `Get-CimInstance Win32_Process -Filter "Name='postgres.exe'"` — is the postmaster alive?
3. **`tail pg.log`** — the actual reason. The API's error message is always downstream of this;
   never debug from the API's `PoolTimeout` alone.
4. If the log shows `0xC0000142`, count processes and look for orphaned `uv` interpreters:

```powershell
(Get-Process | Measure-Object).Count
Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'python.exe' -and $_.CommandLine -like '*uv*cache*archive*'
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

## Two traps in writing that cleanup

- In PowerShell, `-match 'uv\cache\archive'` throws *"Insufficient hexadecimal digits"* because
  `\u` reads as a unicode escape. Use `-like '*uv*cache*archive*'` instead.
- Killing the uv **launcher** does not reap its `cpython-3.12` child. Filter on the command line
  and kill both, exactly as the earlier worker-leak fix does.

## The general lesson

This is the third environmental failure in this project that presented as a product failure —
after the duplicate worker (which made a drag test look broken) and a concurrent pytest suite
(which made a healthy screen time out). The pattern is worth stating plainly: **when several
tests or services fail at once and nothing was edited, check the processes and the log before
reading the code.**
