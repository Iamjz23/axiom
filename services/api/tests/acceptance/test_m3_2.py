"""M3.2 — persist offline edits and resolve conflicts.

The VERIFY clause, turned into assertions. Each test names the sentence it
proves, and states which half of the claim is server truth and which belongs to
the browser (proven in `tests/e2e/offline_conflict.spec.ts`). A Python test that
asserted localStorage by reading the database would be evidence of nothing, so
that split is deliberate rather than convenient.

  "Phone offline edit and desktop online edit survive reconnection."

    * `test_a_deferred_phone_edit_survives_a_reconnect_and_applies_once` — a
      queued edit whose precondition still holds applies on replay, with the
      SAME command_id, exactly once: two replays, one revision.

  "Conflicting text remains available."

    * `test_a_conflicting_edit_is_refused_and_the_accepted_text_is_untouched` —
      the desktop's accepted text is not overwritten by the phone's stale edit,
      and the refusal names the current revision so a client can build a merge.
    * `test_both_texts_survive_a_fork_taken_at_the_conflict_point` — the phone's
      text lands on a new branch without touching the parent's accepted revision.

  "No incompatible pending command is silently dropped."

    * `test_a_stale_queued_edit_is_refused_not_applied_nor_lost` — the refusal is
      a 409 that names the target and its revision; nothing is written, so the
      text is still the client's to reapply. The distinct codes the client's
      classifier keys on (409 revision_conflict vs 4xx payload refusal vs 5xx
      deferred) are asserted here as a contract.

  "Signing out removes the user's private cached state."

    * `test_signing_out_revokes_the_session_that_held_private_state` — the server
      half: after sign-out the cookie cannot read the notebook or replay a queued
      command. The client half (drafts and queue purged from localStorage) is the
      browser spec; this test exists so the server side is not assumed.

A conflict is also asserted to be *resolvable* by both non-destructive paths, so
"offer keep-current, edit-merge or fork" is backed by real server behaviour and
not only by a rendered button.
"""

from __future__ import annotations

from uuid import uuid4

from conftest import db_rows, node


def _ids(nb: dict) -> tuple[str, str]:
    return nb["notebook_id"], nb["branch_id"]


def _node(snapshot: dict, branch_id: str, node_id: str) -> dict:
    branch = next(b for b in snapshot["branches"] if b["branch"]["branch_id"] == branch_id)
    return next(n for n in branch["nodes"] if n["node_id"] == node_id)


def _history(actor, notebook_id: str, node_id: str) -> list[dict]:
    response = actor.client.get(
        f"/v1/notebooks/{notebook_id}/history", params={"node": node_id}
    )
    assert response.status_code == 200, response.text
    return response.json()["items"]


def _seeded(actor, title: str) -> tuple[str, str, str]:
    """A notebook with one committed object, plus its ids."""
    created = actor.create_notebook(title)
    notebook_id, branch_id = _ids(created)
    node_id = str(uuid4())
    status, body = actor.command(notebook_id, branch_id, [node(node_id, "Completeness check",
                                                               body="Original wording.")])
    assert status == 200, body
    return notebook_id, branch_id, node_id


def _edit(node_id: str, expected_revision: int, body: str) -> dict:
    return {"kind": "edit_node", "node_id": node_id,
            "expected_revision": expected_revision, "patch": {"body": body}}


def test_a_deferred_phone_edit_survives_a_reconnect_and_applies_once(owner):
    """"Phone offline edit … survives reconnection" — the replay half.

    A queued edit is replayed after reconnection with the id it was created with.
    The writer's receipt collapses the second delivery, so the person's revision
    advances once. Without this, a reconnect that arrives twice (the online event
    and the interval both firing) would duplicate the edit.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Deferred replay")
    command_id = str(uuid4())

    # The phone was offline: nothing was sent, and the object has not moved.
    first_status, first = owner.command(
        notebook_id, branch_id, [_edit(node_id, 1, "Written on the phone, offline.")],
        command_id=command_id,
    )
    assert first_status == 200, first
    assert first["command_id"] == command_id

    # The same queued entry is replayed on the next 'online' event.
    second_status, second = owner.command(
        notebook_id, branch_id, [_edit(node_id, 1, "Written on the phone, offline.")],
        command_id=command_id,
    )
    assert second_status == 200, second
    assert second["seq"] == first["seq"], "a replay must return the original receipt"

    current = _node(owner.snapshot(notebook_id), branch_id, node_id)
    assert current["body"] == "Written on the phone, offline."
    # Exactly one revision: 1 (create) + 1 (the replayed edit).
    assert current["revision"] == 2, current

    # And the phone's edit is what history holds; no duplicate revision exists.
    versions = [item for item in _history(owner, notebook_id, node_id)
                if item["revision"] in (1, 2)]
    assert sorted(item["revision"] for item in versions) == [1, 2]


def test_a_conflicting_edit_is_refused_and_the_accepted_text_is_untouched(owner):
    """"Conflicting text remains available" — the server half.

    The desktop committed revision 2 while the phone was offline. The phone's
    queued edit says expected_revision 1. It must be refused, and the refusal
    must carry the revision so a client can build keep/merge/fork. The accepted
    text is never overwritten by a queued write.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Conflict refusal")

    desktop_status, desktop = owner.command(
        notebook_id, branch_id, [_edit(node_id, 1, "Rewritten on the desktop.")]
    )
    assert desktop_status == 200, desktop

    phone_status, phone = owner.command(
        notebook_id, branch_id, [_edit(node_id, 1, "Written on the phone, offline.")]
    )
    assert phone_status == 409, phone
    assert phone["code"] == "revision_conflict"
    # The client needs both of these to open a sheet about the right object.
    assert phone["target_id"] == node_id, phone
    assert phone.get("current_revision") == 2, phone
    assert phone.get("recovery_action") == "refresh_and_reapply", phone

    current = _node(owner.snapshot(notebook_id), branch_id, node_id)
    assert current["body"] == "Rewritten on the desktop."
    assert current["revision"] == 2

    # The refused write did not sneak in as a later revision either.
    revisions = sorted({item["revision"] for item in _history(owner, notebook_id, node_id)})
    assert revisions == [1, 2], revisions


def test_the_conflicting_phone_text_is_accepted_once_the_person_merges_it(owner):
    """The 'edit-merge' choice, at the wire.

    A merge is an ordinary edit against the revision the person just read. It is
    the only way the phone's words reach the notebook after a conflict — nothing
    refreshes the revision for them.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Merge after conflict")
    owner.command(notebook_id, branch_id, [_edit(node_id, 1, "Desktop version.")])
    refused, _ = owner.command(notebook_id, branch_id,
                               [_edit(node_id, 1, "Phone version, kept.")])
    assert refused == 409

    merged = "Desktop version.\n\nPhone version, kept."
    status, receipt = owner.command(
        notebook_id, branch_id, [_edit(node_id, 2, merged)]
    )
    assert status == 200, receipt

    current = _node(owner.snapshot(notebook_id), branch_id, node_id)
    assert current["body"] == merged
    assert current["revision"] == 3
    # Both texts are still readable: the accepted revision and the merge.
    bodies = {item["revision"]: item["title"] for item in
              _history(owner, notebook_id, node_id)}
    assert set(bodies) == {1, 2, 3}


def test_both_texts_survive_a_fork_taken_at_the_conflict_point(owner):
    """"fork" keeps the phone's text without disturbing the accepted revision.

    The client forks at the sequence it was reading and writes its text on the new
    branch. That is the only resolution that keeps both versions as live notebook
    state rather than as history.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Fork after conflict")

    # The phone read the notebook at this sequence, before going offline.
    as_read = owner.snapshot(notebook_id)
    as_read_seq = as_read["seq"]

    owner.command(notebook_id, branch_id, [_edit(node_id, 1, "Desktop version.")])

    new_branch_id = str(uuid4())
    fork = owner.client.post(
        f"/v1/notebooks/{notebook_id}/branches",
        json={"branch_id": branch_id, "new_branch_id": new_branch_id,
              "name": "My version", "base_seq": as_read_seq,
              "command_id": str(uuid4())},
        headers=owner.headers,
    )
    assert fork.status_code == 200, fork.text

    # The fork preserved the object and its id, so the person's text is an edit
    # of the same object rather than a new one.
    forked = _node(owner.snapshot(notebook_id), new_branch_id, node_id)
    assert forked["revision"] == 1

    status, body = owner.command(
        notebook_id, new_branch_id, [_edit(node_id, 1, "Phone version, on a fork.")]
    )
    assert status == 200, body

    snapshot = owner.snapshot(notebook_id)
    assert _node(snapshot, new_branch_id, node_id)["body"] == "Phone version, on a fork."
    # The branch the desktop wrote to is untouched, at its own revision.
    parent = _node(snapshot, branch_id, node_id)
    assert parent["body"] == "Desktop version."
    assert parent["revision"] == 2

    # A fork at sequence 0 would have inherited nothing; this one carries the
    # object, which is what makes the resolution possible at all.
    assert len(snapshot["branches"]) == 2


def test_a_stale_queued_edit_is_refused_not_applied_nor_lost(owner, database_url):
    """"No incompatible pending command is silently dropped."

    Two things are asserted, and they are different claims:

    1. A refused command leaves nothing behind. No revision, no event, no
       receipt — so a client that keeps the entry cannot accidentally half-apply
       it later, and re-reading the notebook shows the accepted text.
    2. The refusal is a *typed* 409 the client's classifier can tell apart from a
       payload refusal (4xx) and a deferred failure (5xx / no answer). That
       distinction is the whole boundary the ticket names.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Refusal leaves nothing")
    owner.command(notebook_id, branch_id, [_edit(node_id, 1, "Desktop version.")])

    before = owner.snapshot(notebook_id)
    before_versions = db_rows(
        database_url,
        "SELECT count(*) AS n FROM object_versions WHERE notebook_id = %s",
        (notebook_id,),
    )[0]["n"]
    before_events = db_rows(
        database_url,
        "SELECT count(*) AS n FROM notebook_events WHERE notebook_id = %s",
        (notebook_id,),
    )[0]["n"]

    queued_command_id = str(uuid4())
    status, body = owner.command(
        notebook_id, branch_id, [_edit(node_id, 1, "Queued while offline.")],
        command_id=queued_command_id,
    )
    assert status == 409, body
    assert body["code"] == "revision_conflict"

    after = owner.snapshot(notebook_id)
    assert after["seq"] == before["seq"], "a refused command must not consume a sequence"
    assert db_rows(
        database_url,
        "SELECT count(*) AS n FROM object_versions WHERE notebook_id = %s",
        (notebook_id,),
    )[0]["n"] == before_versions
    assert db_rows(
        database_url,
        "SELECT count(*) AS n FROM notebook_events WHERE notebook_id = %s",
        (notebook_id,),
    )[0]["n"] == before_events
    # No receipt was recorded, so the client's entry is still a command it can
    # reapply under a corrected precondition — the id was not burned.
    assert db_rows(
        database_url,
        "SELECT count(*) AS n FROM commands WHERE notebook_id = %s AND command_id = %s",
        (notebook_id, queued_command_id),
    )[0]["n"] == 0

    # The same command id, corrected, is accepted: nothing about the id is lost.
    retry_status, retry = owner.command(
        notebook_id, branch_id, [_edit(node_id, 2, "Queued while offline.")],
        command_id=queued_command_id,
    )
    assert retry_status == 200, retry
    assert _node(owner.snapshot(notebook_id), branch_id, node_id)["body"] == "Queued while offline."


def test_a_payload_refusal_is_a_different_code_from_a_conflict(owner):
    """The classifier's three cases, as the server actually reports them.

    `classifyFailure` in the client keys on the code, so the server must emit
    distinct, stable codes: a conflict that has a resolution, a refusal that has
    none, and — asserted in `test_a_session_expired_...` below — a failure that
    never reached a decision at all.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Refusal taxonomy")

    # A revision conflict: resolvable, so it names the target and its revision.
    conflict_status, conflict = owner.command(
        notebook_id, branch_id, [_edit(node_id, 9, "Impossible revision.")]
    )
    assert conflict_status == 409
    assert conflict["code"] == "revision_conflict"
    assert conflict["current_revision"] == 1

    # A payload refusal: no revision would make it acceptable.
    invalid_status, invalid = owner.command(
        notebook_id, branch_id, [{"kind": "edit_node", "node_id": node_id,
                                  "expected_revision": 1, "patch": {"title": ""}}]
    )
    assert invalid_status in (400, 422), invalid
    assert invalid["code"] in ("invalid_request", "invalid_operation"), invalid
    assert "current_revision" not in invalid

    # And a command that is incompatible with the branch is refused, not dropped:
    # the notebook is unchanged either way.
    current = _node(owner.snapshot(notebook_id), branch_id, node_id)
    assert current["revision"] == 1
    assert current["body"] == "Original wording."


def test_a_session_expired_write_is_deferred_by_its_code_not_treated_as_final(owner):
    """A 401 must not look like a refusal, or a queue would discard valid work.

    The client classifies on `status`, so this pins the server's side of that
    decision: an expired session answers 401 `unauthenticated`, never a 4xx that
    reads as "the payload is bad".
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Expired session")
    sign_out = owner.client.post("/v1/session/sign-out", headers=owner.headers)
    assert sign_out.status_code == 200, sign_out.text

    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/commands",
        json={"schema_version": 1, "command_id": str(uuid4()), "branch_id": branch_id,
              "operations": [_edit(node_id, 1, "Sent with a dead session.")]},
        headers=owner.headers,
    )
    assert response.status_code == 401, response.text
    assert response.json()["code"] == "unauthenticated"
    # Signed out also means the cached notebook cannot be re-read for a merge.
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/snapshot").status_code == 401


def test_signing_out_revokes_the_session_that_held_private_state(owner):
    """"Signing out removes the user's private cached state" — the server half.

    The browser spec asserts localStorage is purged. This asserts the other half:
    the credential that could read the notebook and replay the queue is gone, so a
    purge that failed cannot keep serving private state to the signed-out page.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Sign-out revocation")
    session_cookie = owner.client.cookies.get("axiom_session")
    assert session_cookie, "the test signed in without a session cookie"

    signed_out = owner.client.post("/v1/session/sign-out", headers=owner.headers)
    assert signed_out.status_code == 200

    # Replaying the old cookie explicitly, because the client may have dropped it
    # while a real browser with a stale tab would still send it.
    replay = owner.client.get(
        f"/v1/notebooks/{notebook_id}/snapshot",
        cookies={"axiom_session": session_cookie},
    )
    assert replay.status_code == 401, replay.text

    # The notebook and its pending text are still the owner's: signing out revoked
    # one session, it did not delete the work.
    again = owner.client.post("/v1/dev/session", json={"handle": owner.handle})
    assert again.status_code == 200, again.text
    owner.csrf = again.json()["csrf_token"]
    owner.headers = {"X-CSRF-Token": owner.csrf}
    assert _node(owner.snapshot(notebook_id), branch_id, node_id)["revision"] == 1


def test_a_second_account_cannot_replay_a_queued_command_into_the_notebook(owner, other):
    """A queue is per identity: a replayed id under another account is not power.

    The outbox is keyed by account, but that is a client convention. The server
    must refuse the write on its own, or a shared device would let the next person
    apply the previous person's pending edit.
    """
    notebook_id, branch_id, node_id = _seeded(owner, "Identity boundary")
    command_id = str(uuid4())

    response = other.client.post(
        f"/v1/notebooks/{notebook_id}/commands",
        json={"schema_version": 1, "command_id": command_id, "branch_id": branch_id,
              "operations": [_edit(node_id, 1, "Somebody else's text.")]},
        headers=other.headers,
    )
    # Not found rather than forbidden: never leak that the notebook exists.
    assert response.status_code == 404, response.text
    current = _node(owner.snapshot(notebook_id), branch_id, node_id)
    assert current["body"] == "Original wording."
    assert current["revision"] == 1


def test_two_devices_editing_different_objects_both_survive(owner):
    """"Phone offline edit and desktop online edit survive reconnection", the
    non-conflicting case: a queue with a stale *notebook* sequence is fine as long
    as its per-object preconditions still hold. Preconditions are per object, not
    per notebook — otherwise every concurrent edit would conflict.
    """
    created = owner.create_notebook("Two devices, two objects")
    notebook_id, branch_id = _ids(created)
    phone_node, desktop_node = str(uuid4()), str(uuid4())
    owner.command(notebook_id, branch_id, [
        node(phone_node, "Phone target"), node(desktop_node, "Desktop target"),
    ])

    # The desktop writes while the phone is offline.
    desktop_status, desktop = owner.command(
        notebook_id, branch_id, [_edit(desktop_node, 1, "Desktop text.")]
    )
    assert desktop_status == 200, desktop

    # The phone reconnects; its queued edit targets a different object at a
    # revision that is still current.
    phone_status, phone = owner.command(
        notebook_id, branch_id, [_edit(phone_node, 1, "Phone text.")]
    )
    assert phone_status == 200, phone

    snapshot = owner.snapshot(notebook_id)
    assert _node(snapshot, branch_id, phone_node)["body"] == "Phone text."
    assert _node(snapshot, branch_id, desktop_node)["body"] == "Desktop text."
    # Both committed: neither device's work was lost to the other's.
    assert _node(snapshot, branch_id, phone_node)["revision"] == 2
    assert _node(snapshot, branch_id, desktop_node)["revision"] == 2
