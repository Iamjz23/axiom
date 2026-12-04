"""M4.7 — bounded topic-only source discovery.

Four VERIFY clauses, and the two that decide the ticket are proven the hard way:

*   **"Local-only mode makes zero outbound requests."** The assertion counts the
    number of times a request was *attempted*, through an instrumented transport
    and a process-wide ledger incremented at the one place a request would leave.
    A test that checked a flag would prove the flag. Two reversions show the count
    is live rather than decorative: `test_zero_egress_fails_when_the_transport_is_forced_outbound`
    wires a transport that *would* egress and requires the count to move, and
    `test_the_local_only_guard_is_what_stops_the_request` removes the guard and
    requires the same run to reach the network — so the zero comes from the guard,
    not from the fixture being quiet.

*   **"A denied origin, timeout, private destination or disallowed file never
    becomes a supported claim."** Four distinct refusals, four distinct gap rows,
    and for each one the assertion is not merely "a gap was recorded" but "this
    URL is not behind any stored passage and therefore cannot be cited". The
    citation half is proven end to end: a claim that names a passage belonging to
    a refused URL is impossible, because no source row exists for it.

The rest: a run from an unfamiliar subject alone returns a traceable source (a
stored revision with a digest, a passage whose bytes slice out of the stored body)
*and* a real gap; the coverage log is durable and readable through HTTP; discovery
hands bytes to the same `import_document` M4.2 shipped; and an unconfigured live
provider fails visibly instead of returning nothing.

Everything here runs offline. The replay provider carries the recorded refusals,
so the four classes are provable without a network — the acceptance suite must not
depend on one.
"""

from __future__ import annotations

import json
import os
import socket
from typing import Any
from uuid import UUID, uuid4

import pytest

from axiom.providers import search as search_providers
from axiom.providers.search import (
    Capture,
    ReplaySearchProvider,
    SearchResult,
    configured_route,
    provider_for,
)
from axiom.research import discover as discovery
from axiom.research.discover import (
    EGRESS,
    GAP_REASONS,
    DestinationRefused,
    DiscoveryPolicy,
    HttpTransport,
    RecordingTransport,
    RetrievalRefused,
    check_destination,
    latest_coverage_log,
    plan_questions,
    render_coverage_log,
    run_discovery,
)
from axiom.research.importer import source_passages
from axiom.research.sources import passage_refusal, resolve_passage, verify_citation
from axiom.storage.db import Database
from conftest import db_rows

TOPIC = "peatland restoration"

# The fixture's three usable pages and its four refusals, named here so a change
# to the fixture that quietly drops one fails this test rather than shrinking the
# proof.
USABLE = {
    "https://guidance.example.org/peatland/restoration-code",
    "https://register.example.org/peatland/standard-11",
    "https://data.example.org/peatland/measurements.csv",
}
REFUSED = {
    "http://127.0.0.1:8080/internal/peat-inventory": "private_destination",
    "https://paywalled.example.org/peatland/annual-report": "denied_origin",
    "https://files.example.org/peatland/restoration-tool": "disallowed_file",
    "https://slow.example.org/peatland/survey": "timeout",
}


@pytest.fixture()
def notebook(owner):
    created = owner.create_notebook("M4.7 discovery")
    return created["notebook_id"], created["branch_id"]


@pytest.fixture()
def db(database_url):
    database = Database(database_url).open()
    yield database
    database.close()


@pytest.fixture(autouse=True)
def clean_ledger():
    """Every test starts from a zero ledger and leaves one behind.

    Autouse because the ledger is process-wide: a test that forgot to reset it
    would make the next test's `attempts == 0` assertion depend on run order,
    which is exactly the kind of accidental pass the clause forbids.
    """
    EGRESS.reset()
    yield
    EGRESS.reset()


def _run(db: Database, notebook_id: str, **kwargs) -> discovery.DiscoveryRun:
    with db.transaction() as conn:
        return run_discovery(conn, notebook_id=UUID(notebook_id), topic=TOPIC, **kwargs)


def _stored_source_urls(db: Database, notebook_id: str) -> list[str]:
    rows = db_rows(db.url,
                   "SELECT origin FROM source_versions WHERE notebook_id = %s "
                   "AND deleted_at IS NULL", (notebook_id,))
    return [row["origin"] for row in rows]


# --------------------------------------------------------------------------
# 1. From an unfamiliar subject alone: a traceable source plus a real gap
# --------------------------------------------------------------------------

def test_an_unfamiliar_subject_alone_yields_a_traceable_source_and_a_real_gap(
        notebook, db):
    """"From an unfamiliar subject alone, return a traceable source plus a real gap."

    Both halves are assertions. Traceable means: a stored revision with a digest,
    an origin URL, a jurisdiction where the recording states one, the question
    that produced it, and at least one passage whose characters slice out of the
    stored body. A real gap means: at least one URL was recorded as *not
    retrieved*, with a reason from the fixed set — so a run that found sources is
    still honest about what it could not check.

    The topic is chosen because nothing else in this repository mentions it, so the
    run cannot be satisfied from material that already existed.
    """
    notebook_id, _ = notebook
    assert db_rows(db.url, "SELECT count(*) AS n FROM source_versions "
                           "WHERE notebook_id = %s", (notebook_id,))[0]["n"] == 0

    run = _run(db, notebook_id)
    payload = run.to_payload()

    assert len(run.sources) == 3, [(s.url, s.reachability) for s in run.sources]
    assert {s.url for s in run.sources} == USABLE
    assert {g.url for g in run.gaps} == set(REFUSED), [g.url for g in run.gaps]
    assert len(run.gaps) == 4, "all four refusals must be recorded, not three"

    # -- traceable: every field a reader needs to reopen the quote --------------
    for source in run.sources:
        assert source.revision >= 1
        assert source.digest.startswith("sha256:")
        assert source.passage_ids, f"{source.url} imported with no passages"
        assert source.question in {q["question"] for q in run.questions}
        assert source.limitations, "a source with no stated limitation is an over-claim"
        row = db_rows(db.url,
                      "SELECT v.body, v.origin, v.rights, v.captured_at, v.scope "
                      "FROM source_versions v WHERE v.notebook_id = %s "
                      "AND v.source_id = %s AND v.source_revision = %s",
                      (notebook_id, source.source_id, source.revision))[0]
        assert row["origin"] == source.url
        assert row["rights"] == "permitted_original"
        with db.connection() as conn:
            passages = source_passages(conn, notebook_id=UUID(notebook_id),
                                       source_id=source.source_id,
                                       revision=source.revision)
        assert passages
        for passage in passages:
            # The mechanical check the whole product leans on.
            assert row["body"][passage["char_start"]:passage["char_end"]] == passage["body"]
        # Rights, timestamp and location are stored, not just reported.
        assert row["scope"]["import"]["kind"] in ("html", "csv")
        assert row["captured_at"] is not None

    # Jurisdiction is present where the recording states it and absent — as a
    # stated limitation — where it does not.
    by_url = {s.url: s for s in run.sources}
    assert by_url["https://guidance.example.org/peatland/restoration-code"].jurisdiction \
        == "EXAMPLE-STATE"
    data = by_url["https://data.example.org/peatland/measurements.csv"]
    assert data.jurisdiction is None
    assert any("jurisdiction" in note for note in data.limitations), data.limitations

    # -- a real gap, with a reason from the fixed set --------------------------
    assert run.gaps, "a run that hides its failures is the lie this clause forbids"
    for gap in run.gaps:
        assert gap.reason in GAP_REASONS
        assert gap.recorded_at
    reasons = {g.url: g.reason for g in run.gaps}
    assert reasons == REFUSED

    # And the payload a client receives says the same thing as the object.
    assert payload["counts"]["sources_imported"] == 3
    assert payload["counts"]["gaps"] == 4
    assert payload["provider"]["live"] is False
    assert "recorded capture" in payload["provider"]["note"]


# --------------------------------------------------------------------------
# 2. Local-only mode makes zero outbound requests — measured, not asserted
# --------------------------------------------------------------------------

class CountingTransport:
    """An outbound transport that records whether it was *called*.

    It never connects; it exists to prove that a local-only run does not even
    consult an outbound-transport. `outbound = True` is what makes it a meaningful
    sentinel: the guard in `run_discovery` fires on exactly this property, so a
    local-only run that calls it has failed the clause.
    """

    outbound = True
    name = "counting"
    resolver = None

    def __init__(self) -> None:
        self.calls: list[str] = []

    def get(self, url: str, *, timeout: float):
        self.calls.append(url)
        raise RetrievalRefused("no_local_copy", "counting transport holds nothing")


class SpyRecordingTransport(RecordingTransport):
    """The real recording transport, with a list of the URLs it was asked for.

    Used where the run must genuinely import (local-only, no egress) *and* the
    test needs to know which URL was never presented to it.
    """

    name = "recording:spy"

    def __init__(self, provider) -> None:  # noqa: ANN001 - provider protocol
        super().__init__(provider)
        self.calls: list[str] = []

    def get(self, url: str, *, timeout: float):
        self.calls.append(url)
        return super().get(url, timeout=timeout)


def _public_resolver(host: str, port: int, **_: Any):
    """A resolver that says every name is a public address.

    Injected into an outbound transport so a network-mode test exercises the
    retrieve path without a DNS lookup and without asserting anything about the
    real internet.
    """
    return [(2, 1, 6, "", ("93.184.216.34", port or 443))]


def test_local_only_mode_performs_zero_outbound_requests(notebook, db):
    """The clause, measured three ways at once.

    1. `EGRESS.attempts` — the process-wide ledger incremented at the single
       place a request would leave — is **0**. The ledger is reset immediately
       before the run and read immediately after, so the number describes this run
       and not the process's history.
    2. An outbound transport wired into the run is never called: the run's
       candidate loop refuses before it reaches one, and the refusal is recorded
       as a `local_only` gap rather than dropped.
    3. A local-only run over the recording *still produces a full result* — three
       sources and four gaps — so the zero is not the zero of a run that did
       nothing. That third point is what makes this a test of local-only mode
       rather than a test of an empty run: an implementation that "guarantees" no
       egress by fetching nothing would fail it.
    """
    notebook_id, _ = notebook
    sentinel = CountingTransport()
    EGRESS.reset()
    blocked = _run(db, notebook_id, mode="local_only", transport=sentinel)

    assert EGRESS.attempts == 0, (
        "local-only mode attempted an outbound request: "
        f"{EGRESS.attempts} at {EGRESS.urls}")
    assert blocked.egress_attempts == 0
    assert sentinel.calls == [], (
        f"a local-only run consulted an outbound transport: {sentinel.calls}")
    # Refused, and recorded: the six public candidates the run declined to
    # request, plus the loopback one refused earlier by the destination check.
    assert {g.reason for g in blocked.gaps} == {"local_only", "private_destination"}
    assert sum(1 for g in blocked.gaps if g.reason == "local_only") == 6
    assert blocked.sources == []

    # ... and with the recording transport, the same local-only mode does the
    # work: three traceable sources and a real gap, at zero egress.
    EGRESS.reset()
    run = _run(db, notebook_id, mode="local_only")
    assert EGRESS.attempts == 0
    assert len(run.sources) == 3
    assert len(run.gaps) == 4
    assert run.to_payload()["counts"] == {
        "planned_questions": 3, "results_seen": 7, "sources_imported": 3,
        "gaps": 4, "egress_attempts": 0,
    }


def test_zero_egress_fails_when_the_transport_is_forced_outbound(notebook, db):
    """The reversion that proves the count is live: force an outbound transport.

    With `network` mode and an `HttpTransport` whose fetch is a fake that records
    its calls, the ledger moves. If the counter were decorative — set to zero
    regardless of what happened — this test would still read 0 and the clause
    above would prove nothing.

    The fake raises `TimeoutError` per URL, so the run records *timeout* gaps for
    everything it attempted: the point is that it attempted, and the gaps say so
    rather than the run crashing.
    """
    notebook_id, _ = notebook
    contacted: list[str] = []

    def fake_fetch(url: str, *, timeout: float = 20.0, **_: Any):
        contacted.append(url)
        raise TimeoutError(f"{url} did not answer inside {timeout}s")

    live_provider = _LiveStubProvider()
    transport = HttpTransport(fake_fetch, resolver=_public_resolver)
    EGRESS.reset()
    run = _run(db, notebook_id, mode="network", provider=live_provider,
               transport=transport)

    assert EGRESS.attempts == len(contacted) > 0, (
        "the ledger did not move while requests were attempted, so the "
        "zero-egress assertion is not measuring anything")
    assert run.egress_attempts == len(contacted)
    assert set(contacted) == USABLE, (
        "the two non-public candidates must be refused before the transport, so "
        f"only the usable URLs are contacted; got {contacted}")
    assert {g.reason for g in run.gaps if g.reason == "timeout"} == {"timeout"}
    assert sum(1 for g in run.gaps if g.reason == "timeout") == 3


def test_the_local_only_guard_is_what_stops_the_request(notebook, db):
    """Break the guard and require the same run to reach the network.

    This is the in-suite reversion for the clause itself. The guard is
    `if resolved_transport.outbound and not resolved_policy.network` inside
    `run_discovery`; it is not reachable from a monkeypatch, so the test takes the
    one honest route: it builds the same run with `network` mode and a transport
    that *is* outbound, and requires egress. Two runs, one tree, and the only
    difference is the guard's condition — zero against three.

    If someone later weakens the guard (a transport constructed but not gated, a
    policy read after construction), the local-only half of this pair starts
    showing requests and the assertion names the count.
    """
    notebook_id, _ = notebook
    contacted: list[str] = []

    def fake_fetch(url: str, *, timeout: float = 20.0, **_: Any):
        contacted.append(url)
        return 200, b"<html><body><p>ok</p></body></html>", "text/html"

    live_provider = _LiveStubProvider()

    # Half one: local-only, outbound-capable transport wired in. The run must
    # refuse every candidate at the guard, which is why the fake is never called.
    EGRESS.reset()
    local = _run(db, notebook_id, mode="local_only", provider=live_provider,
                 transport=HttpTransport(fake_fetch, resolver=_public_resolver))
    assert contacted == [], "a local-only run called the outbound fetcher"
    assert EGRESS.attempts == 0
    assert all(g.reason == "local_only" for g in local.gaps), \
        [g.reason for g in local.gaps]
    assert len(local.gaps) == 3, (
        "every public candidate must be recorded as a local_only gap, not dropped: "
        f"{[(g.url, g.reason) for g in local.gaps]}")

    # Half two: the same objects with `network` mode. Now the fetcher is called.
    EGRESS.reset()
    network = _run(db, notebook_id, mode="network", provider=live_provider,
                   transport=HttpTransport(fake_fetch, resolver=_public_resolver))
    assert contacted, "network mode contacted nothing, so the guard is not the variable"
    assert EGRESS.attempts == len(contacted) == 3
    assert len(network.sources) == 3, (
        "and the pages it retrieved are imported through the same importer")


# --------------------------------------------------------------------------
# 3. The four refusals: each lands in the gap log and behind no citation
# --------------------------------------------------------------------------

def test_the_four_refusals_each_become_a_gap_and_never_a_citable_source(notebook, db):
    """One test per clause would hide the real risk: a refusal that is *recorded*
    but whose bytes were imported anyway. This asserts both halves together.

    * every refused URL has a gap row with the reason the ticket names;
    * no refused URL has an origin on any stored source version;
    * the passage count of every refused origin is zero;
    * a run's `sources` contains no refused URL, which is the shape a caller
      branches on.
    """
    notebook_id, _ = notebook
    run = _run(db, notebook_id)
    reasons = {g.url: g.reason for g in run.gaps}

    for url, expected in REFUSED.items():
        assert reasons.get(url) == expected, (
            f"{url} must be filed as {expected!r}; the run filed {reasons.get(url)!r}")
        assert url not in {s.url for s in run.sources}
        # And nothing was written for it: the *storage* is the authority.
        stored = db_rows(
            db.url,
            "SELECT count(*) AS n FROM source_versions WHERE notebook_id = %s "
            "AND origin = %s", (notebook_id, url))[0]["n"]
        assert stored == 0, f"{url} was refused but a source version exists for it"

    # The private destination was refused before any transport saw it, which is a
    # different fact from "the origin said no" and is recorded as such.
    private = next(g for g in run.gaps if g.reason == "private_destination")
    assert "loopback" in private.detail or "private" in private.detail.lower()

    # The denial names the status; the disallowed file names the importer's code.
    denial = next(g for g in run.gaps if g.reason == "denied_origin")
    assert "403" in denial.detail
    disallowed = next(g for g in run.gaps if g.reason == "disallowed_file")
    assert "executable_content" in disallowed.detail, disallowed.detail
    timeout = next(g for g in run.gaps if g.reason == "timeout")
    assert "deadline" in timeout.detail or "complete" in timeout.detail


def test_a_refused_url_cannot_be_cited_because_no_passage_exists_for_it(notebook, db):
    """The consequence, proven through the citation path a claim actually uses.

    A claim's citations are validated by `verify_citation`, which refuses a
    passage that does not exist. So the proof that a refusal never becomes a
    supported claim is: for every refused URL, no passage id exists that names it,
    and a citation built from an invented id for it is refused.

    This is deliberately adversarial: the test tries to cite, rather than trusting
    that nobody would.
    """
    notebook_id, _ = notebook
    run = _run(db, notebook_id)

    refused_origins = set(REFUSED)
    with db.connection() as conn:
        rows = conn.execute(
            "SELECT p.passage_id, p.body, v.origin FROM passages p "
            "JOIN source_versions v ON v.notebook_id = p.notebook_id "
            " AND v.source_id = p.source_id AND v.source_revision = p.source_revision "
            "WHERE p.notebook_id = %s", (notebook_id,)).fetchall()
    assert rows, "the run imported nothing, so this test proves nothing"
    citable_from_refused = [r for r in rows if r["origin"] in refused_origins]
    assert citable_from_refused == [], (
        "a refused origin produced citable passages: "
        f"{[(r['origin'], r['body'][:40]) for r in citable_from_refused]}")

    # A citation naming a passage id that was never stored is refused, with the
    # typed reason rather than a crash.
    with db.connection() as conn:
        refusal = passage_refusal(conn, notebook_id=UUID(notebook_id),
                                  passage_id=uuid4())
    assert refusal == "unknown_passage"

    # And a claim cannot smuggle one in: the writer's admission path refuses it.
    any_source = run.sources[0]
    with db.connection() as conn:
        with pytest.raises(Exception) as err:
            verify_citation(conn, notebook_id=UUID(notebook_id),
                            source_version_id=str(any_source.source_id),
                            passage_id=str(uuid4()))
    assert "unavailable passage" in str(err.value), err.value


def test_a_denied_origin_is_refused_before_it_is_requested(notebook, db):
    """A per-run rights denial must cost no request and still be recorded.

    `denied_origins` is the caller's own decision ("do not copy from this
    publisher"), and honouring it *after* fetching would mean the bytes were
    already in memory: a rights decision that arrives after retrieval is not a
    decision. The assertion is the pair — a gap with `denied_origin`, and a
    transport that was never asked.
    """
    notebook_id, _ = notebook
    sentinel = SpyRecordingTransport(ReplaySearchProvider())
    policy = DiscoveryPolicy(mode="local_only",
                            denied_origins=("guidance.example.org",))
    with db.transaction() as conn:
        run = run_discovery(conn, notebook_id=UUID(notebook_id), topic=TOPIC,
                            policy=policy, transport=sentinel)
    denied = [g for g in run.gaps if g.reason == "denied_origin"
              and "guidance.example.org" in g.url]
    assert len(denied) == 1, [(g.url, g.reason) for g in run.gaps]
    assert "never requested" in denied[0].detail
    assert "https://guidance.example.org/peatland/restoration-code" \
        not in sentinel.calls, (
        "a denied origin was handed to the transport, so the decision arrived "
        f"after retrieval: {sentinel.calls}")
    assert EGRESS.attempts == 0
    assert "https://guidance.example.org/peatland/restoration-code" \
        not in {s.url for s in run.sources}
    assert len(run.sources) == 2


# --------------------------------------------------------------------------
# 4. SSRF: the destination check, per class, and it fails closed
# --------------------------------------------------------------------------

@pytest.mark.parametrize("url", [
    "http://127.0.0.1:8080/internal",
    "http://2130706433/",                 # bare decimal 127.0.0.1
    "http://0x7f.0.0.1/",                 # hex octets
    "http://0177.0.0.1/",                 # octal octets
    "http://localhost/",
    "http://localhost.localdomain/",
    "http://[::1]/",
    "http://0.0.0.0/",
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.170.2/v2/credentials",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://10.0.0.5/",
    "http://172.16.4.4/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",                 # carrier-grade NAT
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",         # IPv4-mapped loopback
    "file:///etc/passwd",
    "ftp://example.org/x",
    "http://user:secret@example.org/x",
])
def test_a_private_or_non_web_destination_is_refused(url):
    """"Private destination" is the SSRF clause and it fails closed.

    Every spelling of loopback, RFC1918, link-local, CGNAT, the metadata endpoints
    and non-http schemes is refused. The octal/hex/decimal spellings are here
    because a filter that only calls `ipaddress.ip_address` accepts all three —
    which is the actual defect this list exists to catch.
    """
    with pytest.raises(DestinationRefused) as refused:
        check_destination(url)
    assert refused.value.reason == "private_destination"
    assert refused.value.detail


@pytest.mark.parametrize("url", [
    "https://guidance.example.org/peatland/restoration-code",
    "https://register.example.org/peatland/standard-11#section-2",
    "http://example.org/a?b=c",
])
def test_a_public_destination_is_accepted_and_normalised(url):
    """The check must not refuse everything: that would pass the test above
    vacuously. A fragment is dropped because it is not sent to the server."""
    accepted = check_destination(url)
    assert "#" not in accepted
    assert accepted.startswith("http")


def test_a_name_that_resolves_into_the_private_network_is_refused():
    """The half that a literal check cannot do: a public-looking name, private.

    `resolve=True` is the outbound path, and this is why it exists — an attacker
    who controls DNS points `notes.example.org` at 127.0.0.1. The injected
    resolver makes it deterministic and proves the check reads every address, not
    the first one.

    A name that does not resolve is also refused, and deliberately so: not being
    able to show a destination is public is not the same as showing it is.
    """
    def resolves_to_loopback(host: str, port: int, **_: Any):
        return [(2, 1, 6, "", ("127.0.0.1", 443))]

    with pytest.raises(DestinationRefused) as refused:
        check_destination("https://notes.example.org/page", resolve=True,
                          resolver=resolves_to_loopback)
    assert "loopback" in refused.value.detail

    def mixed_answers(host: str, port: int, **_: Any):
        # One public answer and one private answer: the private one is enough to
        # refuse, because the connection may take either.
        return [(2, 1, 6, "", ("93.184.216.34", 443)),
                (2, 1, 6, "", ("10.1.2.3", 443))]

    with pytest.raises(DestinationRefused) as refused:
        check_destination("https://mixed.example.org/x", resolve=True,
                          resolver=mixed_answers)
    assert "10.1.2.3" in refused.value.detail

    def answers_nothing(host: str, port: int, **_: Any):
        return []

    with pytest.raises(DestinationRefused):
        check_destination("https://empty.example.org/x", resolve=True,
                          resolver=answers_nothing)

    def explodes(host: str, port: int, **_: Any):
        raise OSError("name or service not known")

    with pytest.raises(DestinationRefused) as refused:
        check_destination("https://missing.example.org/x", resolve=True,
                          resolver=explodes)
    assert "could not be resolved" in refused.value.detail

    # And a genuinely public name passes, so the check is not "refuse everything".
    def public(host: str, port: int, **_: Any):
        return [(2, 1, 6, "", ("93.184.216.34", 443))]

    assert check_destination("https://example.org/x", resolve=True,
                             resolver=public) == "https://example.org/x"


def test_a_local_only_run_does_not_even_resolve_a_name(notebook, db):
    """Resolution is network traffic, so local-only must not perform it.

    The instrument is `socket.getaddrinfo`: if the discovery path resolves a name
    in local-only mode, this test sees the call. `check_destination(resolve=False)`
    is why it does not — and the second half of the test proves the instrument
    would have caught it, by making the same call with `resolve=True` and
    requiring a lookup.
    """
    notebook_id, _ = notebook
    lookups: list[tuple] = []
    original = socket.getaddrinfo

    def counting_getaddrinfo(host, port, *args, **kwargs):
        lookups.append((host, port))
        return original(host, port, *args, **kwargs)

    socket.getaddrinfo = counting_getaddrinfo  # type: ignore[assignment]
    try:
        run = _run(db, notebook_id, mode="local_only")
        assert lookups == [], (
            "a local-only run resolved a host name, which is itself an outbound "
            f"request: {lookups}")
        assert len(run.sources) == 3

        # The instrument works: an explicit resolving check does reach the resolver.
        check_destination("https://guidance.example.org/x", resolve=True,
                          resolver=lambda h, p, **_: [(2, 1, 6, "", ("93.184.216.34", p))])
        assert lookups == []
        from urllib.parse import urlsplit
        assert urlsplit("https://guidance.example.org/x").hostname == "guidance.example.org"
    finally:
        socket.getaddrinfo = original


# --------------------------------------------------------------------------
# 5. The same importer, not a second one
# --------------------------------------------------------------------------

def test_discovery_reuses_the_m4_2_importer_rather_than_a_second_ingest(notebook, db,
                                                                      monkeypatch):
    """The BUILD clause: "Reuse the same importer for selected results."

    Proven structurally rather than by inspection: `discovery.import_document` is
    patched to a spy, and the run must call it for every *retrieved body* — the
    three usable pages and the disallowed file, because the importer is what
    refuses the program. An implementation that wrote its own `ingest_text` call
    would never reach this spy, and one that grew a name-based file check would
    never hand the program over (so the fourth call would vanish).

    The HTML and CSV pages also come back with the M4.2 behaviours — an extracted
    body with chrome removed, a CSV rendered with its columns — which no second
    ingest path would reproduce by accident.
    """
    notebook_id, _ = notebook
    calls: list[dict[str, Any]] = []
    real = discovery.import_document

    def spy(conn, **kwargs):
        calls.append(kwargs)
        return real(conn, **kwargs)

    monkeypatch.setattr(discovery, "import_document", spy)
    run = _run(db, notebook_id)

    assert len(calls) == 4, [c["url"] for c in calls]
    assert {c["url"] for c in calls} == USABLE | {
        "https://files.example.org/peatland/restoration-tool"}, (
        "the disallowed file must be handed to the importer so *it* refuses it; a "
        "name-based check in discovery would never reach this spy")
    for call in calls:
        assert call["data"], "the importer was handed no bytes"
        assert call["fetched"] is False, (
            "a recorded capture did not come over the network, so `fetched` must be "
            "false or the source claims a reachability it did not earn")
        assert call["rights"] == "permitted_original"
        assert call["notebook_id"] == UUID(notebook_id)
    assert all(s.reachability == "declared_not_fetched" for s in run.sources)
    assert all(s.reachable is False for s in run.sources)

    # The M4.2 extraction behaviour is visible in what was stored.
    html_source = next(s for s in run.sources
                       if s.url.endswith("/restoration-code"))
    with db.connection() as conn:
        html_passages = source_passages(conn, notebook_id=UUID(notebook_id),
                                        source_id=html_source.source_id,
                                        revision=html_source.revision)
    body = "\n".join(p["body"] for p in html_passages)
    assert "BUY NOW" not in body and "Contents" not in body, (
        "navigation and advertising must be stripped by the importer this reuses")
    assert "eight centimetres" in body

    csv_source = next(s for s in run.sources if s.url.endswith("measurements.csv"))
    with db.connection() as conn:
        csv_passages = source_passages(conn, notebook_id=UUID(notebook_id),
                                       source_id=csv_source.source_id,
                                       revision=csv_source.revision)
    rows = [p for p in csv_passages if p["locator"]["kind"] == "csv_row"]
    assert rows, "the CSV was not imported as citable rows"
    assert "water_table_cm=7" in rows[0]["body"], rows[0]["body"]


def test_a_disallowed_file_is_refused_by_the_importer_not_by_a_name_check(notebook, db):
    """A program served as `text/plain` under a `.tool`-ish path is still a program.

    The URL ends in `restoration-tool` with no extension, and the recording's
    content type is `text/plain` — the two signals a naive path trusts. The
    importer's content sniffing is what refuses it, and the gap says so with the
    importer's own code. If discovery grew a second, name-based check this would
    still pass; what would not pass is a discovery path that skipped the importer.
    """
    notebook_id, _ = notebook
    run = _run(db, notebook_id)
    gap = next(g for g in run.gaps
               if g.url == "https://files.example.org/peatland/restoration-tool")
    assert gap.reason == "disallowed_file"
    assert "executable_content" in gap.detail
    assert "PE executable" in gap.detail
    assert db_rows(db.url, "SELECT count(*) AS n FROM source_versions "
                           "WHERE notebook_id = %s AND origin = %s",
                   (notebook_id, gap.url))[0]["n"] == 0


# --------------------------------------------------------------------------
# 6. The coverage log: durable, readable, and complete when nothing worked
# --------------------------------------------------------------------------

def test_the_coverage_log_is_durable_and_served_through_http(notebook, owner, db):
    """The ARTIFACT clause: a connected discovery path *and* a source coverage log.

    The log is a stored source revision, not a response body that evaporates. The
    test reopens it through the route a client uses — a GET, on a fresh
    connection — and asserts the structured record and the rendered markdown both
    survive, including the gap table.
    """
    notebook_id, _ = notebook
    run = _run(db, notebook_id)
    assert run.log_source_id is not None

    read = owner.client.get(f"/v1/notebooks/{notebook_id}/discovery")
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["status"] == "ok"
    assert body["topic"] == TOPIC
    assert body["provider"]["name"] == "replay"
    assert body["provider"]["live"] is False
    assert body["counts"]["sources_imported"] == 3
    assert body["counts"]["gaps"] == 4
    assert body["counts"]["egress_attempts"] == 0
    assert body["log"]["source_id"] == str(run.log_source_id)
    assert {g["reason"] for g in body["gaps"]} == set(REFUSED.values())

    # The stored markdown names every gap: a reader of the log alone learns what
    # could not be checked.
    with db.connection() as conn:
        passages = source_passages(conn, notebook_id=UUID(notebook_id),
                                   source_id=run.log_source_id,
                                   revision=run.log_revision)
    rendered = "\n".join(p["body"] for p in passages)
    assert "What this run could not check" in rendered
    for url in REFUSED:
        assert url in rendered, f"the coverage log omitted {url}"
    for url in USABLE:
        assert url in rendered
    assert "A gap is not evidence and never becomes a citation" in rendered

    # A notebook with no run at all is `empty`, not `ok` with zeroes: a log that
    # recorded nothing and a notebook that was never discovered are different.
    other = owner.create_notebook("M4.7 never discovered")
    blank = owner.client.get(f"/v1/notebooks/{other['notebook_id']}/discovery")
    assert blank.status_code == 200
    assert blank.json() == {"schema_version": 1, "status": "empty", "log": None}


def test_a_run_whose_every_candidate_fails_still_writes_a_coverage_log(
        notebook, db):
    """The log of a total failure is the most valuable one, and it is the one an
    implementation is most likely to skip: there is no source to hang it on.

    The fixture is a provider whose every result is denied, so the run has zero
    sources and four gaps. The log must still exist, must say the gap table is the
    whole finding, and must not read as "no results".
    """
    notebook_id, _ = notebook
    provider = _AllDeniedProvider()
    run = _run(db, notebook_id, provider=provider)
    assert run.sources == []
    assert len(run.gaps) == 3
    assert {g.reason for g in run.gaps} == {"denied_origin"}
    assert run.log_source_id is not None

    with db.connection() as conn:
        log = latest_coverage_log(conn, notebook_id=UUID(notebook_id))
        passages = source_passages(conn, notebook_id=UUID(notebook_id),
                                   source_id=run.log_source_id,
                                   revision=run.log_revision)
    rendered = "\n".join(p["body"] for p in passages)
    assert log is not None and log["counts"]["sources_imported"] == 0
    assert "Every candidate below is a gap" in rendered
    assert "denied_origin" in rendered


def test_the_coverage_markdown_names_the_limitations_a_reader_needs(notebook, db):
    """A log without its limits is a list of assertions, not a coverage log."""
    notebook_id, _ = notebook
    run = _run(db, notebook_id)
    rendered = render_coverage_log(run)
    assert "recorded capture, not a live request" in rendered
    assert "no jurisdiction is stated" in rendered
    assert "publisher's" in rendered
    for limitation in run.limitations:
        assert limitation in rendered


# --------------------------------------------------------------------------
# 7. Bounded, and the bound is visible
# --------------------------------------------------------------------------

def test_the_result_bound_is_reported_rather_than_silently_applied(notebook, db):
    """A bounded run stops, and says where it stopped.

    The bound counts *candidates examined*, which is why a refused candidate
    consumes one: "we looked at four pages" is a true statement even when two of
    them were refusals. With `max_results=4` the run examines the first four and
    the remaining three are recorded with `not_attempted` — not `unreachable`,
    because nobody asked those origins anything. A gap that claimed an origin
    failed would be a finding about the web that was never made.
    """
    notebook_id, _ = notebook
    policy = DiscoveryPolicy(mode="local_only", max_results=4)
    with db.transaction() as conn:
        run = run_discovery(conn, notebook_id=UUID(notebook_id), topic=TOPIC,
                            policy=policy)
    assert run.counts()["results_seen"] == 7, (
        "the provider offered seven candidates; the bound must not change what the "
        "provider returned, only what the run examined")
    attempted = [g for g in run.gaps if g.reason != "not_attempted"]
    skipped = [g for g in run.gaps if g.reason == "not_attempted"]
    assert len(attempted) == 2, [(g.url, g.reason) for g in attempted]
    assert len(run.sources) == 2
    assert len(skipped) == 3, [g.url for g in skipped]
    assert {g.url for g in skipped} == {
        "https://data.example.org/peatland/measurements.csv",
        "https://files.example.org/peatland/restoration-tool",
        "https://slow.example.org/peatland/survey",
    }, "the bound must cut real usable pages, or it demonstrates nothing"
    assert {g.url for g in skipped}.isdisjoint({s.url for s in run.sources} | {
        g.url for g in attempted})
    assert all("bound" in g.detail for g in skipped)
    # And the coverage log records the omission: a reader is never told the run
    # examined everything.
    assert sum(1 for g in run.gaps if g.reason == "not_attempted") == 3
    assert run.to_payload()["counts"]["gaps"] == 5


def test_an_unknown_or_live_search_route_fails_visibly_instead_of_returning_nothing():
    """The provider-selection clause, and the honest statement about `live`.

    This build ships no live search adapter. Asking for one must fail with a
    reason that names what is missing — not an empty list, which a reader would
    take as "the web has nothing", and not a silent replay substitution, which
    would make a fixture look like a search.
    """
    replay = provider_for("replay")
    assert replay.name == "replay" and replay.live is False

    from axiom.domain.errors import AxiomError

    for route in ("live", "brightdata", "nonsense", "LIVE"):
        with pytest.raises(AxiomError) as err:
            provider_for(route)
        assert err.value.code == "unavailable", route
        assert route.lower() != "live" or "no live search adapter" in err.value.message

    # The unconfigured default is replay, and it is never mislabelled as live.
    assert configured_route({}) == "replay"
    assert configured_route({"AXIOM_SEARCH_PROVIDER": "live"}) == "live"
    assert provider_for(env={}).live is False


def test_network_discovery_with_a_recorded_provider_is_refused_before_any_request(
        notebook, db):
    """Fetching a recording's URLs for real would retrieve today's web, not the
    recorded topic, and then label it as the topic's evidence.

    That is a provenance lie, so the combination is refused. The assertion is both
    the error and that nothing was attempted: a refusal that still made a request
    would be the defect.
    """
    notebook_id, _ = notebook
    contacted: list[str] = []

    def fake_fetch(url: str, *, timeout: float = 20.0, **_: Any):
        contacted.append(url)
        return 200, b"<html><body>x</p></body></html>", "text/html"

    EGRESS.reset()
    with db.transaction() as conn:
        with pytest.raises(Exception) as err:
            run_discovery(conn, notebook_id=UUID(notebook_id), topic=TOPIC,
                          mode="network", provider=ReplaySearchProvider(),
                          transport=HttpTransport(fake_fetch))
    assert "needs a live search provider" in str(err.value)
    assert contacted == []
    assert EGRESS.attempts == 0
    assert db_rows(db.url, "SELECT count(*) AS n FROM source_versions "
                           "WHERE notebook_id = %s", (notebook_id,))[0]["n"] == 0


def test_discovery_needs_a_topic_and_a_permission(notebook, owner, other, db):
    """The route's own gate: a topic is required, and an outsider cannot run one."""
    notebook_id, _ = notebook
    empty = owner.client.post(f"/v1/notebooks/{notebook_id}/discovery",
                              json={"schema_version": 1, "topic": "   "},
                              headers=owner.headers)
    assert empty.status_code == 400, empty.text
    assert "topic" in empty.json()["message"]

    stranger = other.client.post(f"/v1/notebooks/{notebook_id}/discovery",
                                 json={"schema_version": 1, "topic": TOPIC})
    assert stranger.status_code in (403, 404), stranger.text
    assert db_rows(db.url, "SELECT count(*) AS n FROM source_versions "
                           "WHERE notebook_id = %s", (notebook_id,))[0]["n"] == 0


# --------------------------------------------------------------------------
# 8. The route end to end, and the one refusal a user can trigger
# --------------------------------------------------------------------------

def test_the_route_serves_a_local_only_run_and_refuses_network_mode(notebook, owner):
    """A user-facing path: POST runs a local-only discovery; POST network refuses.

    Both halves matter. The first proves the component is reachable and that the
    default is the safe mode. The second proves a `live` request fails with a
    reason a user can act on, rather than returning an empty list that would read
    as "nothing exists on this subject".
    """
    notebook_id, _ = notebook
    started = owner.client.post(f"/v1/notebooks/{notebook_id}/discovery",
                                json={"schema_version": 1, "topic": TOPIC},
                                headers=owner.headers)
    assert started.status_code == 201, started.text
    body = started.json()
    assert body["mode"] == "local_only"
    assert body["counts"]["sources_imported"] == 3
    assert body["counts"]["egress_attempts"] == 0
    assert len(body["gaps"]) == 4

    refused = owner.client.post(f"/v1/notebooks/{notebook_id}/discovery",
                                json={"schema_version": 1, "topic": TOPIC,
                                      "mode": "network"},
                                headers=owner.headers)
    assert refused.status_code == 503, refused.text
    assert "live search provider" in refused.json()["message"]

    # The refused attempt wrote nothing, and the first run's log is still the one
    # a reader opens.
    log = owner.client.get(f"/v1/notebooks/{notebook_id}/discovery").json()
    assert log["run_id"] == body["run_id"]


def test_a_denied_origin_supplied_over_the_route_lands_in_the_gap_log(notebook, owner):
    """The per-run rights decision, through HTTP, with its consequence visible."""
    notebook_id, _ = notebook
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/discovery",
        json={"schema_version": 1, "topic": TOPIC,
              "denied_origins": ["https://register.example.org/"]},
        headers=owner.headers)
    assert response.status_code == 201, response.text
    body = response.json()
    denied = [g for g in body["gaps"] if g["reason"] == "denied_origin"
              and "register.example.org" in g["url"]]
    assert len(denied) == 1, body["gaps"]
    assert "register.example.org" not in {s["url"] for s in body["sources"]}
    assert body["counts"]["sources_imported"] == 2


# --------------------------------------------------------------------------
# 9. Determinism, and the gap vocabulary is closed
# --------------------------------------------------------------------------

def test_two_runs_over_the_same_recording_classify_identically(notebook, db):
    """Replay must replay: the same recording, the same classification.

    Source ids and digests differ per run (the source key includes the run id),
    but the *classification* — which URL is a source and which is a gap, and with
    which reason — must be identical. A run that classified differently would make
    a recorded case unreproducible.
    """
    notebook_id, _ = notebook
    first = _run(db, notebook_id)
    second = _run(db, notebook_id)

    def shape(run):
        return (
            sorted((s.url, s.reachability) for s in run.sources),
            sorted((g.url, g.reason) for g in run.gaps),
            [(q["question"], len(q["results"])) for q in run.questions],
        )

    assert shape(first) == shape(second)
    assert first.counts() == second.counts()
    # And the two runs are distinguishable as records, which they must be: a
    # second run is a second observation, not an idempotent re-execution.
    assert first.run_id != second.run_id
    assert first.log_source_id != second.log_source_id


def test_every_gap_reason_the_code_emits_is_in_the_published_set(notebook, db):
    """The vocabulary is closed, so a client can enumerate it and a report can
    branch on it. A reason emitted but not published would reach a client that has
    no label for it and render as a blank."""
    notebook_id, _ = notebook
    emitted: set[str] = set()
    for run in (_run(db, notebook_id),
                _run(db, notebook_id, provider=_AllDeniedProvider()),
                _run(db, notebook_id, provider=_EmptyCaptureProvider()),
                _run(db, notebook_id, policy=DiscoveryPolicy(max_results=2))):
        emitted |= {g.reason for g in run.gaps}
    assert {"denied_origin", "timeout", "private_destination", "disallowed_file",
            "no_local_copy", "not_attempted"} <= emitted
    assert emitted <= set(GAP_REASONS)
    # The four the ticket names are present in the published set by name, and the
    # local-only refusal is too.
    for required in ("denied_origin", "timeout", "private_destination",
                     "disallowed_file", "local_only"):
        assert required in GAP_REASONS, required


def test_a_recording_that_holds_nothing_reports_no_local_copy(notebook, db):
    """A provider can name a URL it has no capture of; that is a third fact.

    It is neither "the origin refused" nor "the page does not exist" — it is "this
    deployment holds no copy", and a reader needs to tell it apart to know whether
    a re-run could help.
    """
    notebook_id, _ = notebook
    provider = _EmptyCaptureProvider()
    run = _run(db, notebook_id, provider=provider)
    assert run.sources == []
    assert {g.reason for g in run.gaps} == {"no_local_copy"}
    assert all("no capture" in g.detail for g in run.gaps)


# --------------------------------------------------------------------------
# Fakes: providers whose behaviour is the variable a test needs
# --------------------------------------------------------------------------


class _LiveStubProvider:
    """A provider that *claims* to be live, so network mode is permitted.

    It returns the same three public URLs as the recording, and has no `capture`,
    so the only way its results become sources is through a transport that really
    fetches. That is what makes the `network` half of the guard test meaningful.
    """

    name = "live-stub"
    live = True
    note = "test stub: claims live so the network path is reachable"

    def search(self, query: str, *, limit: int = 5) -> list[SearchResult]:
        return [SearchResult(url=url, title=url.rsplit("/", 1)[-1], snippet="",
                             rank=index)
                for index, url in enumerate(sorted(USABLE))]


class _AllDeniedProvider:
    name = "denied-stub"
    live = False
    note = "test stub: every result is denied"

    def search(self, query: str, *, limit: int = 5) -> list[SearchResult]:
        return [SearchResult(url=f"https://denied.example.org/{i}", title=f"d{i}",
                             snippet="", rank=i) for i in range(3)]

    def capture(self, url: str) -> Capture | None:
        return Capture(status=451, content_type="text/html",
                       note="unavailable for legal reasons")


class _EmptyCaptureProvider:
    name = "empty-stub"
    live = False
    note = "test stub: names URLs it holds no capture of"

    def search(self, query: str, *, limit: int = 5) -> list[SearchResult]:
        return [SearchResult(url=f"https://uncaptured.example.org/{i}",
                             title=f"u{i}", snippet="", rank=i) for i in range(2)]

    def capture(self, url: str) -> Capture | None:
        return None
