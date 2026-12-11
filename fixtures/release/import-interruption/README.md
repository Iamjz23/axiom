# Interrupted import fixture (D-75)

Five synthetic invoice rows, one of them unparseable, used to prove that an import
is one transaction:

| File | What it is |
|---|---|
| `cases.csv` | the file a person would drop into the Import panel: four good rows and one bad price |
| `expected.json` | the preview totals, the counts after a crash inside the transaction, and the counts after a clean retry |

The crash is real, not simulated with a mock: a child process runs the commit,
reaches the event trace inside the write transaction, and calls `os._exit(9)`
without closing the database. The parent process then reopens the file and checks
that no import, source, event or object row survived, and that a retry commits
exactly once.

Run it:

~~~bash
api/.venv/Scripts/python.exe -m pytest api/tests/test_interruption_recovery.py -q
~~~

Synthetic: every case key, amount and actor was written for the test suite.
