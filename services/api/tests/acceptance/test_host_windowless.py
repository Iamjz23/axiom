"""Host guard: starting the local database must not open a console window.

This is a regression test for a real defect class on this machine. Windows 11
routes every newly allocated console to Windows Terminal, so:

* `pg_ctl start`            -> allocates a console -> a visible window/tab
* `postgres.exe` (bare)     -> allocates a console -> a visible window/tab
* `DETACHED_PROCESS`        -> allocates a *new* console -> a visible window/tab
* `CREATE_NO_WINDOW`        -> allocates no console -> nothing to render

Process counts cannot detect this: a console can exist with no visible window,
and a hidden console is still rendered by a terminal host. The check enumerates
top-level windows and filters on console host window classes.
"""

from __future__ import annotations

import ctypes
import os
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

import pytest

from repo import ROOT

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows console model")

CONSOLE_CLASSES = ("CASCADIA_HOSTING_WINDOW_CLASS", "ConsoleWindowClass",
                   "PseudoConsoleWindow")


def _console_windows() -> list[str]:
    user32 = ctypes.windll.user32
    found: list[str] = []

    def callback(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length == 0:
            return True
        title = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, title, length + 1)
        klass = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, klass, 256)
        if klass.value in CONSOLE_CLASSES:
            found.append(f"{klass.value}: {title.value[:80]}")
        return True

    proc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)(callback)
    user32.EnumWindows(proc, 0)
    return found


def _count(name: str) -> int:
    out = subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {name}", "/FO", "CSV", "/NH"],
                         capture_output=True, text=True,
                         creationflags=0x08000000).stdout
    return len([line for line in out.splitlines() if name.split(".")[0].lower() in line.lower()])


def test_launcher_uses_create_no_window_and_never_a_new_console():
    """The failure is encoded as a rule, so a future edit cannot reintroduce it.

    Checked on the parsed source (the value actually assigned to FLAGS), not on
    prose, so the comments may explain the trap in any wording.
    """
    import ast

    script = (ROOT / "infra" / "scripts" / "pg.py").read_text(encoding="utf-8")
    tree = ast.parse(script)
    flags_value: int | None = None
    hidden_value: int | None = None
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
            name = target.id if isinstance(target, ast.Name) else None
            value = node.value
            # `HIDDEN = 0x08000000 if IS_WINDOWS else 0` is a conditional, so
            # read the branch that applies on Windows.
            literal = None
            if isinstance(value, ast.Constant) and isinstance(value.value, int):
                literal = value.value
            elif isinstance(value, ast.IfExp):
                body = value.body
                if isinstance(body, ast.Constant) and isinstance(body.value, int):
                    literal = body.value
            if literal is not None:
                if name == "HIDDEN":
                    hidden_value = literal
                elif name == "FLAGS":
                    flags_value = literal
            elif isinstance(value, ast.Name) and name == "FLAGS":
                # FLAGS must alias HIDDEN directly, never an OR of two flags.
                assert value.id == "HIDDEN", "FLAGS must be HIDDEN itself, not a combination"
    assert hidden_value == 0x08000000, hidden_value
    assert flags_value in (None, 0x08000000), "FLAGS must stay CREATE_NO_WINDOW only"
    create_no_window = 0x08000000
    detached_process = 0x00000008
    assert create_no_window & detached_process == 0

    # pg_ctl may only be used to *stop*. Check the call sites (ast.Call nodes),
    # not comments, so documentation can mention the trap in any wording.
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Attribute) and func.attr == "run":
            if node.args and isinstance(node.args[0], ast.List):
                first = node.args[0].elts[0] if node.args[0].elts else None
                if isinstance(first, ast.Call):
                    inner = first.func
                    if isinstance(inner, ast.Attribute) and inner.attr == "pg_ctl":
                        raise AssertionError("pg_ctl must not be used to start the server")
                    if (isinstance(inner, ast.Name) and inner.id == "tool"
                            and first.args and isinstance(first.args[0], ast.Constant)
                            and str(first.args[0].value).startswith("pg_ctl")):
                        flags = [kw for kw in node.keywords if kw.arg == "creationflags"]
                        args_text = ast.dump(node)
                        assert flags, "pg_ctl call must pass hidden creationflags"
                        assert "'stop'" in args_text, "pg_ctl is only used to stop"

    pg_sh = (ROOT / "infra" / "scripts" / "pg.sh").read_text(encoding="utf-8")
    assert "pg.py" in pg_sh, "the shell entry point must delegate to the windowless launcher"
    assert pg_sh.lstrip().startswith("#!/usr/bin/env bash")


def test_start_is_windowless_and_idempotent():
    before = _console_windows()
    start = subprocess.run(["bash", "infra/scripts/pg.sh", "start"],
                           capture_output=True, text=True, cwd=str(ROOT),
                           creationflags=0x08000000)
    assert start.returncode == 0, start.stdout + start.stderr
    time.sleep(2)
    after = _console_windows()
    new_windows = [w for w in after if w not in before]
    assert new_windows == [], f"starting the database opened a console: {new_windows}"
    assert _count("postgres.exe") >= 1

    again = subprocess.run(["bash", "infra/scripts/pg.sh", "start"],
                           capture_output=True, text=True, cwd=str(ROOT),
                           creationflags=0x08000000)
    assert again.returncode == 0
    assert _console_windows() == after


def test_status_and_psql_are_usable_from_scripts():
    status = subprocess.run(["bash", "infra/scripts/pg.sh", "status"],
                            capture_output=True, text=True, cwd=str(ROOT),
                            creationflags=0x08000000)
    assert status.returncode == 0
    assert "up 17" in (status.stdout + status.stderr)
    query = subprocess.run(["bash", "infra/scripts/pg.sh", "psql", "-tAc", "select 1"],
                           capture_output=True, text=True, cwd=str(ROOT),
                           creationflags=0x08000000)
    assert query.returncode == 0
    assert "1" in query.stdout
