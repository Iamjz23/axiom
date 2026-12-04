"""Search providers: one query signature, typed results, and a visible mode.

A search provider answers "which pages might address this question" and nothing
else. It never returns page text as evidence, never decides whether a page may be
imported, and never becomes the source of a claim: a result is a *pointer* with a
title and the provider's own snippet, and the snippet is the provider's words.

Two rules, and each exists because the alternative is a lie the product cannot
recover from:

*   **A route that is not available fails visibly.** `provider_for` refuses an
    unknown route and refuses `live`, because this build ships no live search
    adapter: there is no credential and no endpoint in this environment, and
    inventing one would put an untested network client behind the product's most
    consequential sentence ("we found this"). A caller that asked for `live` gets
    an `unavailable` error naming what is missing; nothing silently falls back to
    the fixture, because a silent fallback would make an empty answer look like a
    search that ran.

*   **The replay provider replays a capture, it does not invent one.** Results
    and the pages they point at come from one versioned fixture with a
    `recorded_at`, and `capture(url)` returns exactly what was recorded — a 200
    with bytes, a 403, or a recorded timeout. A recorded failure is a real
    failure for the run that consumes it: it is classified and logged as a gap,
    never smoothed into "no result". A URL the fixture never recorded has no
    capture at all, which is a different fact again (`no_local_copy`) and is
    reported as such.

`live` is a property of the provider, not a parameter of the call, because the
rest of the discovery path branches on it: a live provider's bytes were fetched
over the network (and set `reachability = fetched`), while a replay provider's
bytes are a recording (and set `declared_not_fetched`). Collapsing the two would
be the link-clone lie M4.2 exists to prevent.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Protocol

from ..domain.errors import unavailable

SEARCH_PROVIDER_ENV = "AXIOM_SEARCH_PROVIDER"

# The recorded fixture's own date. It is deliberately a literal rather than
# `now()`: a capture that claimed to be recorded "just now" every time it was
# read would be the opposite of a record.
FIXTURE_RECORDED_AT = "2026-12-04T00:00:00Z"
FIXTURE_VERSION = "search-replay-1"


@dataclass(frozen=True)
class SearchResult:
    """One page a provider thinks might address the question.

    `url` is the only field discovery acts on. `title` and `snippet` are shown
    before a fetch so a reader can see why the page was even considered, and both
    are attributed to the provider in the run record — a snippet displayed as if
    we had read the page would be a small forgery.
    """

    url: str
    title: str
    snippet: str
    rank: int = 0


@dataclass(frozen=True)
class Capture:
    """What a recorded retrieval of one URL produced.

    Exactly one of `error` and a status is meaningful: `error` is a transport
    failure the recording witnessed ("timeout", "connection"), and otherwise
    `status`/`body`/`content_type` are the recorded response. A 403 is a capture
    too — the recording is of the refusal, which is why a denial can be tested
    without a network.
    """

    status: int | None = None
    body: bytes = b""
    content_type: str | None = None
    recorded_at: str = FIXTURE_RECORDED_AT
    error: str | None = None
    note: str | None = None


class SearchProvider(Protocol):
    name: str
    live: bool
    note: str

    def search(self, query: str, *, limit: int = 5) -> list[SearchResult]: ...

    def capture(self, url: str) -> Capture | None: ...


# --------------------------------------------------------------------------
# The fixture: one recorded topic, with its refusals kept
# --------------------------------------------------------------------------
#
# The topic is deliberately unfamiliar: nothing else in this repository mentions
# peatland, so a run against it starts from a subject alone and cannot be
# satisfied from material that was already here.
#
# The fixture holds SEVEN results and exactly three usable pages. The other four
# are the four refusals the ticket names — a denial, a recorded timeout, a
# destination inside the private network, and a file that is a program — and they
# are recorded rather than dropped, because a fixture with only happy results
# would let a discovery path that hides failures pass every test it has.

_CODE_PAGE = b"""<!doctype html>
<html lang="en"><head>
  <title>Peatland restoration code &mdash; guidance</title>
  <meta name="author" content="Land Restoration Directorate">
  <meta property="article:published_time" content="2026-03-14T00:00:00Z">
  <link rel="canonical" href="https://guidance.example.org/peatland/restoration-code">
  <style>.hero { color: #063 }</style>
</head>
<body>
  <nav class="site-nav"><a href="/">Contents</a><a href="/search">Search</a></nav>
  <div class="ad-slot">BUY NOW &mdash; RESTORATION SOFTWARE</div>
  <article>
    <header><h1>Peatland restoration code</h1>
      <p class="byline">Land Restoration Directorate, 2026 edition</p></header>
    <p>Restoration of a drained peatland begins with a hydrological survey of the
       whole catchment, never of the individual parcel alone.</p>
    <h2>Water table</h2>
    <p>The water table must be held within eight centimetres of the surface for at
       least three consecutive growing seasons before a parcel is recorded as
       restored.</p>
    <aside class="related">Read next: our newsletter</aside>
    <h2>Reporting</h2>
    <p>Each growing season is reported separately. A season with no measurement is
       recorded as unmeasured, not as a season that met the standard.</p>
  </article>
  <footer class="site-footer">&copy; 2026 Example Directorate.</footer>
</body></html>
"""

_REGISTER_PAGE = b"""<!doctype html>
<html lang="en"><head>
  <title>Restoration standard 11 &mdash; register entry</title>
  <meta name="author" content="Restoration Standards Register">
  <meta property="article:published_time" content="2025-11-02T00:00:00Z">
  <link rel="canonical" href="https://register.example.org/peatland/standard-11">
</head>
<body>
  <nav><a href="/">Register home</a></nav>
  <article>
    <h1>Restoration standard 11</h1>
    <p>A parcel counts as restored only when the mean growing-season water table is
       at or above the eight-centimetre threshold and the vegetation survey records
       at least two of the three indicator species.</p>
    <h2>Scope</h2>
    <p>This standard applies to lowland raised bog on holdings above ten hectares.
       Upland blanket bog is covered by standard 14 instead.</p>
  </article>
</body></html>
"""

_MEASUREMENTS_CSV = (
    b"parcel,hectares,water_table_cm,recorded_year\r\n"
    b"Ballymoss North,142,7,2024\r\n"
    b"Ballymoss South,96,12,2023\r\n"
    b"Tullycree,58,9,2024\r\n"
)

# Served as text/plain on purpose. A provider's content type is a claim by the
# server, and M4.2's rule is that content beats the name: this is a program
# whatever the header says, and a discovery path that trusted the header would
# import it.
_DISGUISED_PROGRAM = b"MZ\x90\x00\x03\x00\x00\x00fake-pe-header-restoration-tool"

_TOPIC = "peatland restoration"

_FIXTURE: dict[str, object] = {
    "version": FIXTURE_VERSION,
    "recorded_at": FIXTURE_RECORDED_AT,
    "topic": _TOPIC,
    # Keyed by the planned question, because a recorded search is a recording of
    # one query and its answer together. An unrecorded query returns no results,
    # which discovery reports as "the provider returned nothing for this
    # question" — a fact about the provider, not a finding about the world.
    "queries": {
        f"{_TOPIC} official guidance primary source": [
            {"url": "https://guidance.example.org/peatland/restoration-code",
             "title": "Peatland restoration code (2026 edition)",
             "snippet": "The water table must be held within eight centimetres of the surface …"},
            # A provider result can point inside the network. It is recorded here
            # because that is exactly how an SSRF attempt arrives: as an ordinary
            # result from an ordinary search.
            {"url": "http://127.0.0.1:8080/internal/peat-inventory",
             "title": "Internal peat inventory (loopback)",
             "snippet": "Internal inventory service"},
        ],
        f"{_TOPIC} regulation or standard text": [
            {"url": "https://register.example.org/peatland/standard-11",
             "title": "Restoration standard 11 — register entry",
             "snippet": "at or above the eight-centimetre threshold and the vegetation survey …"},
            {"url": "https://paywalled.example.org/peatland/annual-report",
             "title": "Annual restoration report (subscribers)",
             "snippet": "Full report available to subscribers"},
        ],
        f"{_TOPIC} independent analysis measured results": [
            {"url": "https://data.example.org/peatland/measurements.csv",
             "title": "Parcel water-table measurements (CSV)",
             "snippet": "parcel,hectares,water_table_cm,recorded_year"},
            {"url": "https://files.example.org/peatland/restoration-tool",
             "title": "Restoration calculator download",
             "snippet": "Download the restoration calculator"},
            {"url": "https://slow.example.org/peatland/survey",
             "title": "Catchment survey (slow origin)",
             "snippet": "Survey of the upper catchment"},
        ],
    },
    "captures": {
        "https://guidance.example.org/peatland/restoration-code": Capture(
            status=200, body=_CODE_PAGE, content_type="text/html; charset=utf-8"),
        "https://register.example.org/peatland/standard-11": Capture(
            status=200, body=_REGISTER_PAGE, content_type="text/html; charset=utf-8"),
        "https://data.example.org/peatland/measurements.csv": Capture(
            status=200, body=_MEASUREMENTS_CSV, content_type="text/csv; charset=utf-8"),
        # The recording witnessed a refusal. Nothing was retrieved, and the run
        # must say so rather than pretending the page is absent from the world.
        "https://paywalled.example.org/peatland/annual-report": Capture(
            status=403, content_type="text/html",
            note="the origin answered 403 to the recorded request"),
        # A program behind a text/plain header.
        "https://files.example.org/peatland/restoration-tool": Capture(
            status=200, body=_DISGUISED_PROGRAM, content_type="text/plain; charset=utf-8",
            note="served as text/plain; the bytes are a Windows PE image"),
        # A recorded transport failure, not a status.
        "https://slow.example.org/peatland/survey": Capture(
            error="timeout",
            note="the recorded request did not complete inside the deadline"),
        # No capture for the loopback result at all: the policy refuses it before
        # any transport is consulted, which is the point of having a policy.
    },
    "jurisdictions": {
        "guidance.example.org": "EXAMPLE-STATE",
        "register.example.org": "EXAMPLE-STATE",
        "data.example.org": None,
    },
}


def _normalise(query: str) -> str:
    return " ".join(str(query or "").split()).lower()


class ReplaySearchProvider:
    """The deterministic provider: a recorded topic, replayed byte for byte.

    It is the CI path and the honest local default, and it is not a substitute
    for a live call — `live` is False, so discovery records every page it hands
    over as `declared_not_fetched`, and the run says in words that no live search
    was performed.
    """

    name = "replay"
    live = False
    note = (
        "Deterministic replay of one recorded search topic: every result and every "
        "page body is a recorded capture. No live search provider was contacted, and "
        "no result here is a live observation of the web."
    )

    def __init__(self, fixture: dict[str, object] | None = None) -> None:
        self.fixture = fixture or _FIXTURE
        self._queries: dict[str, list[dict[str, str]]] = {
            _normalise(key): value  # type: ignore[assignment]
            for key, value in (self.fixture["queries"] or {}).items()  # type: ignore[union-attr]
        }
        self._captures: dict[str, Capture] = dict(
            self.fixture["captures"] or {})  # type: ignore[arg-type]

    @property
    def recorded_at(self) -> str:
        return str(self.fixture.get("recorded_at") or FIXTURE_RECORDED_AT)

    def search(self, query: str, *, limit: int = 5) -> list[SearchResult]:
        rows = self._queries.get(_normalise(query)) or []
        return [
            SearchResult(url=row["url"], title=row["title"], snippet=row["snippet"],
                         rank=index)
            for index, row in enumerate(rows[: max(0, limit)])
        ]

    def capture(self, url: str) -> Capture | None:
        return self._captures.get(url)

    def jurisdiction_for(self, url: str) -> str | None:
        """The jurisdiction the recording associates with an origin, if any.

        Absent is a real answer: a data file on a generic host has no jurisdiction
        the recording can name, and discovery turns that into a limitation rather
        than guessing one from the country code of a domain.
        """
        host = ""
        if "//" in url:
            host = url.split("//", 1)[1].split("/", 1)[0].lower()
        return (self.fixture.get("jurisdictions") or {}).get(host)  # type: ignore[union-attr]


def configured_route(env: dict[str, str] | None = None) -> str:
    """The route this deployment is configured to use.

    Read from the environment here rather than from `Settings` because
    `config.py` is not in this ticket's write set; the value belongs beside
    `provider_mode` and should move there.
    """
    source = dict(os.environ if env is None else env)
    return (source.get(SEARCH_PROVIDER_ENV) or "replay").strip().lower()


def provider_for(route: str | None = None, *, env: dict[str, str] | None = None
                 ) -> SearchProvider:
    """Select a provider, or refuse by name. Never a silent fallback.

    Three outcomes a caller can tell apart:

    * `replay` (the default) — the deterministic recorded topic;
    * `live` — refused, because this build ships no live search adapter. The
      message says exactly what a live route would need, so an operator reading
      it knows whether they are misconfigured or asking for a feature that does
      not exist yet;
    * anything else — refused as an unknown route.
    """
    resolved = (route or configured_route(env)).strip().lower()
    if resolved in ("", "replay"):
        return ReplaySearchProvider()
    if resolved == "live":
        raise unavailable(
            "a live search provider was requested but this build ships no live "
            "search adapter: it needs both a credential and a reviewed endpoint "
            "client, and neither exists here. No replay results were substituted "
            "for the request."
        )
    raise unavailable(
        f"unknown search provider route {resolved!r}; this build serves 'replay' "
        "and refuses 'live' until a live adapter exists"
    )


__all__ = [
    "Capture",
    "FIXTURE_RECORDED_AT",
    "FIXTURE_VERSION",
    "ReplaySearchProvider",
    "SEARCH_PROVIDER_ENV",
    "SearchProvider",
    "SearchResult",
    "configured_route",
    "provider_for",
]
