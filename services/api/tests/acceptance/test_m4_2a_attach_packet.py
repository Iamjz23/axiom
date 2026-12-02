"""Evidence attachment for a notebook started from one word.

The first product decision is that typing "Accounting" leads to a claim you can
question against a real passage. A notebook created from the home input therefore
has to be able to gain authorized evidence on demand — otherwise every claim is
unsupported by construction, which is what the product currently did.

This proves the endpoint, its idempotency, its rights gate, and that another
account cannot read or write the result.
"""

from __future__ import annotations

import pytest

PACKET = "/v1/notebooks/{}/sources/packet"


def _attach(actor, notebook_id: str, packet: str = "accounting-reference-v1"):
    return actor.client.post(
        PACKET.format(notebook_id),
        json={"schema_version": 1, "packet": packet},
        headers=actor.headers,
    )


def test_attaching_gives_a_new_notebook_citable_passages(owner):
    """The gap this closes: a word-started notebook had zero sources."""
    created = owner.create_notebook("Accounting attach")
    notebook_id = created["notebook_id"]

    # Nothing is cited before attachment, and the sources list is empty.
    sources = owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()
    assert sources["items"] == []

    response = _attach(owner, notebook_id)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["imported"] is True
    assert body["source_count"] == 3
    assert body["passage_count"] == 14

    # The passages are now reachable and carry their exact words and locators.
    search = owner.client.get(
        f"/v1/notebooks/{notebook_id}/search", params={"q": "portal"}
    ).json()
    assert search["items"], "an attached packet must be searchable"
    assert all(item["quote"] for item in search["items"])


def test_attaching_twice_imports_nothing_again(owner):
    """Idempotent: a retry after a dropped response must not double the corpus."""
    notebook_id = owner.create_notebook("Accounting idempotent")["notebook_id"]

    assert _attach(owner, notebook_id).status_code == 201
    second = _attach(owner, notebook_id)
    assert second.status_code == 201, second.text
    body = second.json()
    assert body["imported"] is False
    assert body["source_count"] == 3
    assert body["passage_count"] == 14

    listed = owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()
    assert len(listed["items"]) == 3


def test_an_unknown_packet_is_refused_rather_than_guessed(owner):
    """Only a packet whose rights and locators were reviewed may be imported."""
    notebook_id = owner.create_notebook("Accounting bad packet")["notebook_id"]
    response = _attach(owner, notebook_id, packet="something-else-v1")
    assert response.status_code == 400
    assert "accounting-reference-v1" in response.text

    # And nothing was written as a side effect of the refusal.
    sources = owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()
    assert sources["items"] == []


def test_another_account_cannot_attach_or_read(owner, other):
    """Attachment is a write: a foreign notebook must look nonexistent."""
    notebook_id = owner.create_notebook("Accounting private")["notebook_id"]

    denied = _attach(other, notebook_id)
    # Uniform missing-resource response, not a permission lecture.
    assert denied.status_code == 404
    assert "Accounting" not in denied.text

    # The owner's notebook is still empty, so the refusal wrote nothing.
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()["items"] == []

    # After the owner attaches, the other account still cannot enumerate sources.
    assert _attach(owner, notebook_id).status_code == 201
    blocked = other.client.get(f"/v1/notebooks/{notebook_id}/sources")
    assert blocked.status_code == 404


def test_attachment_requires_a_mutation_token(owner):
    """A valid session cookie alone must not authorize an import."""
    notebook_id = owner.create_notebook("Accounting csrf")["notebook_id"]
    response = owner.client.post(
        PACKET.format(notebook_id),
        json={"schema_version": 1, "packet": "accounting-reference-v1"},
    )
    assert response.status_code in (400, 403), response.text
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()["items"] == []
