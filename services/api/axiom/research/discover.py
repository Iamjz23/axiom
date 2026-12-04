"""Bounded, topic-only source discovery: plan questions, retrieve originals, log gaps.

The clause this module exists for is not "find sources". It is:

    **A denied origin, a timeout, a private destination or a disallowed file never
    becomes a supported claim — and none of them disappears.**

Four things follow, and each is a structural decision rather than a convention:

*   **A gap is a first-class record, not an absence.** `Gap` carries the URL, one
    reason from the fixed `GAP_REASONS` set, a human detail, the question that
    produced it and when it was observed. Every candidate URL leaves this module
    as either a `SelectedSource` (a stored, citable revision) or a `Gap`. Nothing
    is dropped, so a run that retrieves two pages and fails on three is reported
    as two sources *and* three gaps, never as a clean list of two.

*   **Discovery does not ingest.** It hands bytes to `importer.import_document`,
    the same six-format importer M4.2 shipped, so a discovered page gets exactly
    the offsets, rights, reachability and refusal behaviour a file upload gets.
    A disallowed file therefore fails inside the importer's own content sniffing
    and comes back as a typed gap, rather than through a second, weaker check
    written here.

*   **A retrieval transport declares whether it egresses.** `RecordingTransport`
    reads a capture that is already in the repository (`outbound = False`);
    `HttpTransport` calls `research.fetch.fetch_url` (`outbound = True`). In
    `local_only` mode an outbound transport is refused **before** it is called and
    recorded as a `local_only` gap, so the guarantee is a property of the code
    path, not of a flag a caller could flip: `EGRESS` is a process-wide counter
    incremented at the single place a request would leave, and a local-only run
    leaves it at zero. A recording still produces real refusals (a recorded 403, a
    recorded timeout), which is how the four classes are provable offline.

*   **A recorded page is not a live page.** The replay provider's bytes never came
    over the network, so an import from it is `declared_not_fetched`, and network
    mode *requires* a live provider: fetching a recording's URLs for real would
    retrieve whatever those addresses serve today, which is not the topic the
    recording describes. That refusal is explicit (`unavailable`) rather than a
    silent downgrade.

SSRF defence is `check_destination`, and it fails closed. It is a pure check on
the URL plus, on the outbound path only, a resolution check on every address the
name returns. The residual risk it does *not* close is named in `LIMITATIONS`:
`fetch.fetch_url` resolves the name again when it connects, so a hostile DNS
answer between the check and the connection is not pinned. Closing that means
connecting to the validated address with a Host override, which belongs in
`fetch.py` — outside this ticket's write set — and the limit is recorded rather
than papered over.
"""

from __future__ import annotations

import ipaddress
import re
import socket
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Iterable, Protocol
from uuid import UUID, uuid4

from psycopg import Connection

from ..domain.errors import invalid_operation, unavailable
from ..providers.search import (
    ReplaySearchProvider,
    SearchProvider,
    SearchResult,
    provider_for,
)
from .importer import (
    DECLARED_NOT_FETCHED,
    FETCHED,
    ImportRefusal,
    ImportResult,
    import_document,
)
from .sources import ingest_text

# --------------------------------------------------------------------------
# Gap reasons: the fixed set
# --------------------------------------------------------------------------
#
# These are stable codes, not prose. A reader, a test and a later report all
# branch on them, so adding a reason is a decision with a migration-shaped cost
# and removing one would silently reclassify recorded history.

GAP_REASONS = {
    "denied_origin": "the origin refused to serve the page, or this run is not permitted to copy from it",
    "timeout": "the request did not complete inside the deadline",
    "private_destination": "the URL addresses a loopback, private, link-local or metadata endpoint",
    "disallowed_file": "what came back is not a document this product may ingest",
    "local_only": "this run was local-only, so the request was refused before it was made",
    "no_local_copy": "the provider named this URL but no capture of it is held here",
    "unreachable": "the origin could not be reached, or answered with an error status",
    # Not a refusal: the run's own bound stopped it. Kept in the set because a
    # candidate that was never attempted must not be filed under "unreachable",
    # which would be a claim about the origin that nobody checked.
    "not_attempted": "the run's result bound was reached before this candidate",
}

# Status codes that mean "we are not allowed", as distinct from "it is not there".
_DENIAL_STATUSES = frozenset({401, 402, 403, 407, 451})

# How many results one question is asked for. Fixed, and separate from the run's
# import bound, because "how many candidates did the provider offer" and "how many
# may this run retrieve" are different questions and a report needs both.
SEARCH_RESULT_LIMIT = 5

# Import refusals that mean "these bytes are not a document we may ingest".
_DISALLOWED_IMPORT_CODES = frozenset({
    "executable_content", "unsupported_content", "extraction_unavailable",
    "file_too_large", "record_limit",
})


class RetrievalRefused(Exception):
    """A transport-level refusal, already classified into a gap reason."""

    def __init__(self, reason: str, detail: str) -> None:
        if reason not in GAP_REASONS:
            raise AssertionError(f"unregistered gap reason {reason!r}")
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


class DestinationRefused(Exception):
    """An SSRF refusal. Kept apart from `RetrievalRefused` because it is decided
    before any transport exists, and a caller must be able to tell that the
    request was never made."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.reason = "private_destination"
        self.detail = detail


# --------------------------------------------------------------------------
# The outbound ledger: the instrument the local-only guarantee rests on
# --------------------------------------------------------------------------


@dataclass
class EgressLedger:
    """Counts requests that would leave the process.

    Incremented in exactly one place — `HttpTransport.get`, immediately before
    `fetch_url` is called — so `attempts == 0` means no request was made, not
    that a flag said so. The recent URLs are kept for diagnosis; they are capped
    so a runaway loop cannot grow this without bound.
    """

    attempts: int = 0
    urls: list[str] = field(default_factory=list)
    cap: int = 64

    def record(self, url: str) -> None:
        self.attempts += 1
        self.urls.append(url)
        if len(self.urls) > self.cap:
            del self.urls[: len(self.urls) - self.cap]

    def reset(self) -> None:
        self.attempts = 0
        self.urls.clear()


EGRESS = EgressLedger()


# --------------------------------------------------------------------------
# SSRF defence
# --------------------------------------------------------------------------

_BLOCKED_HOSTNAMES = frozenset({
    "localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback",
    "metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal",
})
_BLOCKED_SUFFIXES = (".localhost", ".local", ".localdomain", ".internal", ".home.arpa")
_METADATA_ADDRESSES = frozenset({
    "169.254.169.254",      # EC2 / GCP / Azure / OpenStack instance metadata
    "169.254.170.2",        # ECS task metadata
    "100.100.100.200",      # Alibaba Cloud metadata
    "fd00:ec2::254",        # EC2 IMDS over IPv6
})
_HEX_OCTET = re.compile(r"^0x[0-9a-f]+$", re.IGNORECASE)
_DOTTED = re.compile(r"^[0-9a-fx.]+$", re.IGNORECASE)


def _octet(part: str) -> int:
    """One dotted-quad octet in the decimal, octal or hex form a URL may use."""
    if _HEX_OCTET.match(part):
        return int(part, 16)
    if len(part) > 1 and part.startswith("0"):
        return int(part, 8)
    return int(part, 10)


def _as_ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """The address a hostname denotes, including the encodings a filter misses.

    `ipaddress.ip_address` reads dotted quads and IPv6. It does NOT read the two
    forms attackers actually use to slip past a naive filter: a bare decimal
    integer (`http://2130706433/` is 127.0.0.1) and per-octet octal or hex
    (`http://0177.0.0.1/`, `http://0x7f.0.0.1/`). Both are resolved here, because
    "refuse private destinations" is worth nothing if four spellings of 127.0.0.1
    are accepted.
    """
    raw = host.strip().strip("[]").lower()
    if not raw:
        return None
    try:
        parsed = ipaddress.ip_address(raw)
    except ValueError:
        parsed = None
    if parsed is not None:
        if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
            return parsed.ipv4_mapped
        return parsed
    if raw.isdigit() and len(raw) <= 12:
        try:
            return ipaddress.IPv4Address(int(raw))
        except ValueError:
            return None
    if _HEX_OCTET.match(raw):
        try:
            return ipaddress.IPv4Address(int(raw, 16))
        except (ValueError, OverflowError):
            return None
    if _DOTTED.match(raw):
        parts = raw.split(".")
        if len(parts) == 4 and all(parts):
            try:
                value = 0
                for part in parts:
                    value = (value << 8) | _octet(part)
                return ipaddress.IPv4Address(value)
            except (ValueError, OverflowError):
                return None
    return None


def _address_problem(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str | None:
    """Why this address may not be fetched, or None when it is a public host."""
    if str(address) in _METADATA_ADDRESSES:
        return "it is a cloud instance-metadata endpoint"
    if getattr(address, "is_loopback", False):
        return "it is this machine (loopback)"
    if getattr(address, "is_link_local", False):
        return "it is a link-local address"
    if getattr(address, "is_unspecified", False):
        return "it is the unspecified address"
    if getattr(address, "is_multicast", False):
        return "it is a multicast address"
    if getattr(address, "is_private", False) or not address.is_global:
        return "it is inside a private, reserved or non-routable range"
    return None


def _split_url(url: str):
    from urllib.parse import urlsplit

    return urlsplit(str(url or "").strip())


def check_destination(url: str, *, resolve: bool = False,
                      resolver: Callable[..., list] | None = None) -> str:
    """Return the fetchable form of `url`, or refuse it.

    Pure except when `resolve` is true, and that exception is the point: the
    literal checks catch a private address written as an address, and resolution
    catches a *name* that resolves into the private network. Resolution is only
    performed on the outbound path, because it is itself network traffic — a
    local-only run must not perform it either.

    Refusal is typed and specific, so the gap log says which rule fired and a
    reader can tell "you pointed at the metadata service" from "this name could
    not be resolved at all". The second half of that is deliberate: an
    unresolvable name cannot be *shown* to be public, so it fails closed.
    """
    parts = _split_url(url)
    if parts.scheme.lower() not in ("http", "https"):
        raise DestinationRefused(
            f"{url!r} is not an http(s) URL; only a web page has an origin this run may fetch")
    if parts.username or parts.password:
        raise DestinationRefused(
            f"{url!r} carries credentials in the URL; a fetch never sends a secret to an "
            "unverified origin")
    host = (parts.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise DestinationRefused(f"{url!r} names no host")
    try:
        port = parts.port
    except ValueError as exc:
        raise DestinationRefused(f"{url!r} has an unreadable port: {exc}") from exc
    if port is not None and not (0 < port <= 65535):
        raise DestinationRefused(f"{url!r} names port {port}, which is not a usable port")

    if host in _BLOCKED_HOSTNAMES or host.endswith(_BLOCKED_SUFFIXES):
        raise DestinationRefused(
            f"{host!r} is a local or internal host name; a discovery fetch reaches public "
            "origins only")

    literal = _as_ip(host)
    if literal is not None:
        problem = _address_problem(literal)
        if problem is not None:
            raise DestinationRefused(f"{host} is not a public destination: {problem}")
    elif resolve:
        lookup = resolver or socket.getaddrinfo
        try:
            answers = lookup(host, port or 443, proto=socket.IPPROTO_TCP)
        except TypeError:  # a simpler injected resolver in a test
            answers = lookup(host, port or 443)
        except OSError as exc:
            raise DestinationRefused(
                f"{host} could not be resolved ({exc}), so a public destination cannot be "
                "established; the fetch is refused rather than attempted") from exc
        addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
        for answer in answers or []:
            try:
                candidate = answer[4][0]
            except (IndexError, TypeError):
                continue
            parsed = _as_ip(str(candidate))
            if parsed is not None:
                addresses.append(parsed)
        if not addresses:
            raise DestinationRefused(
                f"{host} resolved to no usable address, so a public destination cannot be "
                "established")
        for address in addresses:
            problem = _address_problem(address)
            if problem is not None:
                raise DestinationRefused(
                    f"{host} resolves to {address}, which may not be fetched: {problem}")

    normalised = parts._replace(fragment="").geturl()
    return normalised


# --------------------------------------------------------------------------
# Question planning
# --------------------------------------------------------------------------

# Three source-seeking shapes, in the order a careful reader would work: what the
# rule *is* (the issuing body's own text), what the rule *requires* (a standard or
# register), and what *happened* (independent measurement). A question that asks
# for a summary would find commentary; these ask for originals.
_QUESTION_SHAPES: tuple[tuple[str, str], ...] = (
    ("{topic} official guidance primary source",
     "the issuing body's own text, so the rule is read rather than reported"),
    ("{topic} regulation or standard text",
     "the requirement in its own words, with its scope and its commencement"),
    ("{topic} independent analysis measured results",
     "measurement rather than assertion, from a party with no stake in the rule"),
)


def plan_questions(topic: str, *, limit: int = 3) -> list[dict[str, str]]:
    """A few questions aimed at originals, derived from the topic alone."""
    cleaned = " ".join(str(topic or "").split())
    if not cleaned:
        raise invalid_operation("discovery needs a topic to plan questions from")
    if len(cleaned) > 200:
        raise invalid_operation("a discovery topic is at most 200 characters")
    return [
        {"question": template.format(topic=cleaned), "why": why, "intent": intent}
        for (template, why), intent in zip(
            _QUESTION_SHAPES[: max(1, limit)],
            ("primary_source", "rule_text", "measurement"),
        )
    ]


# --------------------------------------------------------------------------
# Transports
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Retrieved:
    """What one retrieval produced, before any import decision is made."""

    status: int
    body: bytes = b""
    content_type: str | None = None
    transport: str = "recording"


class Transport(Protocol):
    name: str
    outbound: bool
    # Optional: the transport that will actually connect supplies the resolver the
    # destination check uses, so the check and the connection agree on how a name
    # is read — and so a fake transport can make a name resolve as the test needs.
    resolver: Any

    def get(self, url: str, *, timeout: float) -> Retrieved: ...


class RecordingTransport:
    """Reads a capture the repository already holds. Never egresses.

    A recording may be of a refusal — a 403, a program served as text, a request
    that timed out — and that is what makes the four gap classes provable without
    a network. A URL with no capture raises `no_local_copy`, which is a fact about
    this deployment rather than about the web.
    """

    outbound = False
    resolver: Any = None

    def __init__(self, provider: SearchProvider) -> None:
        self.provider = provider
        self.name = f"recording:{provider.name}"

    def get(self, url: str, *, timeout: float) -> Retrieved:
        capture = getattr(self.provider, "capture", None)
        if capture is None:
            raise RetrievalRefused(
                "no_local_copy",
                f"the {self.provider.name} provider holds no capture and cannot retrieve")
        recorded = capture(url)
        if recorded is None:
            raise RetrievalRefused(
                "no_local_copy",
                f"no capture of {url} is held here, and this transport cannot fetch it")
        if recorded.error == "timeout":
            raise RetrievalRefused(
                "timeout",
                recorded.note or f"the recorded request for {url} did not complete in time")
        if recorded.error:
            raise RetrievalRefused(
                "unreachable", recorded.note or f"the recorded request failed: {recorded.error}")
        assert recorded.status is not None
        return Retrieved(status=recorded.status, body=recorded.body,
                         content_type=recorded.content_type, transport="recording")


class HttpTransport:
    """The real outbound path: `fetch.fetch_url`, counted, classified, bounded.

    Every call passes through `EGRESS.record` first, so the counter is a count of
    requests actually attempted. Classification lives here so the run's gap log
    names a deadline miss as a timeout and a 403 as a denial, rather than
    "something went wrong" for both.

    `resolver` is the lookup the destination check uses. It is settable because a
    test must be able to say what a name resolves to without a network, and because
    the transport is the component that knows how names are read on this host.
    """

    outbound = True
    name = "http"

    def __init__(self, fetch: Callable[..., tuple[int, bytes, str | None]] | None = None,
                 *, max_bytes: int | None = None,
                 resolver: Callable[..., list] | None = None) -> None:
        self._fetch = fetch
        self.max_bytes = max_bytes
        self.resolver = resolver

    def _fetcher(self) -> Callable[..., tuple[int, bytes, str | None]]:
        if self._fetch is not None:
            return self._fetch
        from .fetch import fetch_url  # local: importing httpx is not free and not always needed
        return fetch_url

    def get(self, url: str, *, timeout: float) -> Retrieved:
        EGRESS.record(url)
        fetcher = self._fetcher()
        try:
            result = fetcher(url, timeout=timeout, **(
                {"max_bytes": self.max_bytes} if self.max_bytes is not None else {}))
        except TimeoutError as exc:
            raise RetrievalRefused(
                "timeout", f"{url} did not answer inside {timeout:.0f}s") from exc
        except ValueError as exc:
            text = str(exc)
            reason = "disallowed_file" if "import cap" in text else "unreachable"
            raise RetrievalRefused(reason, text) from exc
        except Exception as exc:  # a transport failure is a gap, never a crash
            name = type(exc).__name__
            reason = "timeout" if "timeout" in name.lower() else "unreachable"
            raise RetrievalRefused(reason, f"{url}: {name}: {exc}") from exc
        status, body, content_type = result
        return Retrieved(status=status, body=body, content_type=content_type,
                         transport="http")


# --------------------------------------------------------------------------
# Records
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Gap:
    url: str
    reason: str
    detail: str
    question: str | None
    recorded_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "reason": self.reason,
            "label": GAP_REASONS[self.reason],
            "detail": self.detail,
            "question": self.question,
            "recorded_at": self.recorded_at,
        }


@dataclass(frozen=True)
class SelectedSource:
    url: str
    question: str
    title: str
    source_id: UUID
    revision: int
    digest: str
    passage_ids: list[UUID]
    reachability: str
    rights: str
    jurisdiction: str | None
    captured_at: str
    limitations: list[str]
    created: bool

    @property
    def reachable(self) -> bool:
        return self.reachability == FETCHED

    def to_dict(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "question": self.question,
            "title": self.title,
            "source_id": str(self.source_id),
            "revision": self.revision,
            "digest": self.digest,
            "passage_count": len(self.passage_ids),
            "reachability": self.reachability,
            "reachable": self.reachable,
            "rights": self.rights,
            "jurisdiction": self.jurisdiction,
            "captured_at": self.captured_at,
            "limitations": list(self.limitations),
            "created": self.created,
        }


@dataclass(frozen=True)
class DiscoveryPolicy:
    """What one run is permitted to do. Defaults are the conservative ones."""

    mode: str = "local_only"
    denied_origins: tuple[str, ...] = ()
    max_results: int = 8
    timeout_seconds: float = 10.0

    def __post_init__(self) -> None:
        if self.mode not in ("local_only", "network"):
            raise invalid_operation(
                f"unknown discovery mode {self.mode!r}; use 'local_only' or 'network'")
        if self.max_results < 1 or self.max_results > 20:
            raise invalid_operation("max_results must be between 1 and 20")
        if not (0 < self.timeout_seconds <= 120):
            raise invalid_operation("timeout_seconds must be greater than 0 and at most 120")

    @property
    def network(self) -> bool:
        return self.mode == "network"


@dataclass
class DiscoveryRun:
    run_id: str
    topic: str
    policy: DiscoveryPolicy
    provider_name: str
    provider_live: bool
    provider_note: str
    started_at: str
    finished_at: str
    questions: list[dict[str, Any]]
    sources: list[SelectedSource]
    gaps: list[Gap]
    limitations: list[str]
    egress_attempts: int
    log_source_id: UUID | None = None
    log_revision: int | None = None

    def counts(self) -> dict[str, int]:
        return {
            "planned_questions": len(self.questions),
            "results_seen": sum(len(q["results"]) for q in self.questions),
            "sources_imported": len(self.sources),
            "gaps": len(self.gaps),
            "egress_attempts": self.egress_attempts,
        }

    def to_payload(self) -> dict[str, Any]:
        """The wire and storage shape. One function, so the log a reader opens is
        the payload a client received."""
        return {
            "schema_version": 1,
            "run_id": self.run_id,
            "topic": self.topic,
            "mode": self.policy.mode,
            "provider": {
                "name": self.provider_name,
                "live": self.provider_live,
                "note": self.provider_note,
            },
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "questions": self.questions,
            "sources": [s.to_dict() for s in self.sources],
            "gaps": [g.to_dict() for g in self.gaps],
            "counts": self.counts(),
            "limitations": list(self.limitations),
        }


# --------------------------------------------------------------------------
# Rendering the human artifact
# --------------------------------------------------------------------------

_RIGHTS_NOTE = {
    "permitted_original": "permitted original",
    "permitted_reference": "permitted reference",
    "permitted_synthetic": "permitted synthetic fixture",
    "restricted": "restricted",
}


def render_coverage_log(run: DiscoveryRun) -> str:
    """The coverage log as markdown: what was reached, and what could not be.

    The gap table is the part that matters. A log listing only successes reads as
    complete; a log that names each failure, with its reason, tells the reader
    exactly what this run did not check.
    """
    lines: list[str] = []
    lines.append(f"# Discovery coverage — {run.topic}")
    lines.append("")
    lines.append(
        f"Run `{run.run_id}` · mode **{run.policy.mode}** · provider "
        f"**{run.provider_name}** · {run.started_at} to {run.finished_at}")
    lines.append("")
    lines.append(f"Provider note: {run.provider_note}")
    lines.append("")
    lines.append("## Questions planned")
    for item in run.questions:
        lines.append(f"- {item['question']} — {item['why']} "
                     f"({len(item['results'])} result(s))")
    lines.append("")
    lines.append("## Sources reached")
    if not run.sources:
        lines.append("None. Every candidate below is a gap, which is the whole finding "
                     "of this run.")
    for source in run.sources:
        lines.append(
            f"- [{source.title}]({source.url}) — {_RIGHTS_NOTE.get(source.rights, source.rights)}; "
            f"revision {source.revision}; {source.reachability}; "
            f"jurisdiction {source.jurisdiction or 'not stated'}")
        for limitation in source.limitations:
            lines.append(f"  - limitation: {limitation}")
    lines.append("")
    lines.append("## What this run could not check")
    if not run.gaps:
        lines.append("No gaps were recorded. That is a statement about this run, not "
                     "about the subject.")
    else:
        lines.append("| URL | reason | detail |")
        lines.append("| --- | --- | --- |")
        for gap in run.gaps:
            detail = gap.detail.replace("|", "\\|")
            lines.append(f"| {gap.url} | {gap.reason} | {detail} |")
    lines.append("")
    lines.append("## Limitations of this run")
    for limitation in run.limitations:
        lines.append(f"- {limitation}")
    lines.append("")
    lines.append(
        "A gap is not evidence and never becomes a citation. Nothing listed under "
        "\"could not check\" may be cited as support; the absence is recorded so it "
        "cannot be mistaken for agreement.")
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------
# The run
# --------------------------------------------------------------------------


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _filename_for(url: str) -> str | None:
    """The URL's own basename when it carries an extension, else nothing.

    A name is a *hint* to the importer and a guessed one is a lie: a path with no
    extension says nothing about the format, so inventing `.html` would let the
    name overrule the bytes. With no hint the importer falls back to content
    sniffing, which is where that decision belongs.
    """
    from urllib.parse import urlsplit

    tail = urlsplit(url).path.rsplit("/", 1)[-1]
    return tail if "." in tail else None


_CONTENT_TYPE_KIND = {
    "text/html": "html", "application/xhtml+xml": "html",
    "text/plain": "text", "text/markdown": "markdown",
    "text/csv": "csv", "application/json": "json", "application/pdf": "pdf",
}


def _declared_of(content_type: str | None) -> str | None:
    """The format the origin declared, as a hint the bytes may overrule."""
    if not content_type:
        return None
    return _CONTENT_TYPE_KIND.get(content_type.split(";", 1)[0].strip().lower())


def _host_of(url: str) -> str:
    from urllib.parse import urlsplit

    return (urlsplit(url).hostname or "").lower()


def _limitations_for(provider: SearchProvider, transport: Transport) -> list[str]:
    notes: list[str] = []
    if not provider.live:
        notes.append(
            "the search results and the page bytes are a recorded capture, not a live "
            "request; this run says nothing about what the web serves today")
    if transport.outbound:
        notes.append(
            "each page was fetched once; a page that changes between runs is a new "
            "revision, not a correction of the old one")
    else:
        notes.append(
            "retrieval read captures already held in this repository, so a page that "
            "the origin would now refuse still imports here")
    return notes


LIMITATIONS = (
    "The SSRF check validates the URL and, on the outbound path, every address the "
    "name resolves to. `fetch.fetch_url` resolves the name again when it connects, so a "
    "hostile DNS answer in that window is not pinned: closing it means connecting to the "
    "validated address with a Host override, which belongs in fetch.py.",
    "No live search provider exists in this build. Every result this module can obtain "
    "comes from a versioned recording, so no part of this path has been exercised "
    "against a real search API.",
    "Discovery is topic-only: it plans questions from the topic string and imports what "
    "the provider returns. It does not read the notebook's claims, and it makes no "
    "judgement about whether a retrieved page supports anything already written.",
)


def run_discovery(
    conn: Connection,
    *,
    notebook_id: UUID,
    topic: str,
    policy: DiscoveryPolicy | None = None,
    mode: str | None = None,
    provider: SearchProvider | None = None,
    provider_route: str | None = None,
    transport: Transport | None = None,
    clock: Callable[[], str] | None = None,
    run_id: str | None = None,
) -> DiscoveryRun:
    """Plan questions, retrieve originals, import them, and record every gap.

    The order is deliberate and load-bearing:

    1. **Select a provider first.** A deployment with no live search route must
       fail here, visibly, before anything is written — an empty run that looks
       like "we searched and found nothing" is the failure this ordering prevents.
    2. **Check the destination before the transport.** A private destination is
       refused while no transport has been consulted, which is what makes the
       refusal a policy outcome rather than a network accident.
    3. **Refuse egress in local-only mode before the call, not after.** The
       transport is not invoked at all, so `EGRESS` cannot move.
    4. **Import through `import_document`.** The M4.2 importer decides whether the
       bytes are a document, records rights, reachability and the digest, and its
       refusals become typed gaps.
    5. **Write the coverage log last,** including when every source failed, so the
       record of a run with no successes survives the run.
    """
    resolved_policy = policy or DiscoveryPolicy(mode=mode or "local_only")
    if mode is not None and policy is not None and mode != policy.mode:
        raise invalid_operation("pass either a policy or a mode, not both")
    selected_provider = provider or provider_for(provider_route)
    resolved_transport: Transport = transport or (
        HttpTransport() if resolved_policy.network
        else RecordingTransport(selected_provider))
    clock = clock or _now_iso
    run_id = run_id or f"disc-{uuid4().hex[:16]}"

    if resolved_policy.network and not selected_provider.live:
        raise unavailable(
            "network discovery needs a live search provider: the "
            f"{selected_provider.name} provider's results are a recording, so fetching "
            "those URLs would retrieve whatever they serve today rather than the topic "
            "that was searched. No request was made.")
    if resolved_policy.network and not resolved_transport.outbound:
        raise invalid_operation(
            "network discovery was asked for with a transport that cannot fetch; "
            "nothing would be retrieved and the run would look empty")

    started_at = clock()
    attempts_before = EGRESS.attempts
    questions = plan_questions(topic, limit=3)

    planned: list[dict[str, Any]] = []
    candidates: list[tuple[str, str, str, str]] = []  # (question, url, title, snippet)
    seen: set[str] = set()
    for item in questions:
        # The provider is asked for a fixed number of results and the *retrieval*
        # bound is applied separately. Using `max_results` for both would make the
        # number of candidates the provider returns depend on how many this run
        # intends to import, which is two different questions.
        results = selected_provider.search(item["question"], limit=SEARCH_RESULT_LIMIT)
        planned.append({
            "question": item["question"],
            "why": item["why"],
            "intent": item["intent"],
            "results": [{"url": r.url, "title": r.title, "snippet": r.snippet,
                         "rank": r.rank} for r in results],
        })
        for result in results:
            if result.url in seen:
                continue
            seen.add(result.url)
            candidates.append((item["question"], result.url, result.title, result.snippet))

    sources: list[SelectedSource] = []
    gaps: list[Gap] = []
    limitations = _limitations_for(selected_provider, resolved_transport)

    attempted = candidates[: resolved_policy.max_results]
    # Whether this run may actually reach the network. Both conditions are
    # required: a recording transport has nothing to egress with, and a
    # local-only policy forbids it. Kept as one value because it also decides
    # whether a DNS lookup may be performed — resolution is itself network
    # traffic, and a local-only run must not emit it either.
    will_egress = bool(resolved_transport.outbound) and resolved_policy.network
    for question, raw_url, _title, _snippet in attempted:
        # -- 1. the destination, on the literal URL, before any transport exists
        try:
            url = check_destination(raw_url, resolve=False)
        except DestinationRefused as refused:
            gaps.append(Gap(url=raw_url, reason=refused.reason, detail=refused.detail,
                            question=question, recorded_at=clock()))
            continue

        # -- 2. the run's own rights policy, also before any transport ---------
        host = _host_of(url)
        if host in {h.lower() for h in resolved_policy.denied_origins}:
            gaps.append(Gap(
                url=url, reason="denied_origin",
                detail=(f"this run is not permitted to copy from {host}; the page was "
                        "never requested"),
                question=question, recorded_at=clock()))
            continue

        # -- 3. the local-only guarantee, before the request -------------------
        if resolved_transport.outbound and not resolved_policy.network:
            gaps.append(Gap(
                url=url, reason="local_only",
                detail=("this run was local-only, so the request was refused before it was "
                        f"made (transport {resolved_transport.name})"),
                question=question, recorded_at=clock()))
            continue

        # -- 4. a name that resolves into the private network is refused only
        #       now, because resolving is itself a request: a local-only run
        #       must not perform it.
        if will_egress:
            try:
                url = check_destination(
                    url, resolve=True,
                    resolver=getattr(resolved_transport, "resolver", None))
            except DestinationRefused as refused:
                gaps.append(Gap(url=url, reason=refused.reason, detail=refused.detail,
                                question=question, recorded_at=clock()))
                continue

        # -- 5. retrieve -------------------------------------------------------
        try:
            retrieved = resolved_transport.get(url, timeout=resolved_policy.timeout_seconds)
        except RetrievalRefused as refused:
            gaps.append(Gap(url=url, reason=refused.reason, detail=refused.detail,
                            question=question, recorded_at=clock()))
            continue
        if retrieved.status in _DENIAL_STATUSES:
            gaps.append(Gap(
                url=url, reason="denied_origin",
                detail=(f"the origin answered {retrieved.status}; an error page is not the "
                        "source, so nothing from it was imported"),
                question=question, recorded_at=clock()))
            continue
        if retrieved.status < 200 or retrieved.status >= 300:
            gaps.append(Gap(
                url=url, reason="unreachable",
                detail=f"the origin answered {retrieved.status}; nothing was imported",
                question=question, recorded_at=clock()))
            continue
        if not retrieved.body:
            gaps.append(Gap(url=url, reason="unreachable",
                            detail="the origin answered 200 with an empty body",
                            question=question, recorded_at=clock()))
            continue

        # -- 6. the importer decides, and its refusals are gaps -----------------
        fetched = retrieved.transport == "http"
        try:
            imported: ImportResult = import_document(
                conn,
                notebook_id=notebook_id,
                source_key=f"discovery:{run_id}:{len(sources) + len(gaps)}",
                data=retrieved.body,
                filename=_filename_for(url),
                declared=_declared_of(retrieved.content_type),
                url=url,
                fetched=fetched,
                rights="permitted_original",
                jurisdiction=_jurisdiction_of(selected_provider, url),
            )
        except ImportRefusal as refused:
            reason = ("disallowed_file" if refused.code in _DISALLOWED_IMPORT_CODES
                      else "unreachable")
            gaps.append(Gap(url=url, reason=reason,
                            detail=f"{refused.code}: {refused.message}",
                            question=question, recorded_at=clock()))
            continue

        source_limitations = []
        if not fetched:
            source_limitations.append(
                "imported from a recorded capture, not a live request; the origin was "
                "not contacted by this run")
        if not _jurisdiction_of(selected_provider, url):
            source_limitations.append(
                "no jurisdiction is stated by the recording, so the rule's reach is "
                "unknown from this source alone")
        source_limitations.append(
            "the page's assertions are the publisher's; this run records what it says, "
            "not that it is true")
        sources.append(SelectedSource(
            url=url,
            question=question,
            title=imported.title,
            source_id=imported.source_id,
            revision=imported.revision,
            digest=imported.digest,
            passage_ids=list(imported.passage_ids),
            reachability=imported.reachability,
            rights="permitted_original",
            jurisdiction=_jurisdiction_of(selected_provider, url),
            captured_at=clock(),
            limitations=source_limitations,
            created=imported.created,
        ))

    for _question, candidate_url, *_rest in candidates[len(attempted):]:
        # A bounded run is a bound, and the bound is visible: anything past it is
        # recorded rather than silently omitted. The reason is `not_attempted`,
        # NOT `unreachable` — nobody asked this origin anything, and a gap that
        # claimed otherwise would be a finding about the web that was never made.
        gaps.append(Gap(
            url=candidate_url, reason="not_attempted",
            detail=("this candidate was past the run's result bound and was not "
                    "retrieved; a later run must reach it"),
            question=None, recorded_at=clock()))

    finished_at = clock()
    run = DiscoveryRun(
        run_id=run_id,
        topic=" ".join(str(topic).split()),
        policy=resolved_policy,
        provider_name=selected_provider.name,
        provider_live=bool(selected_provider.live),
        provider_note=selected_provider.note,
        started_at=started_at,
        finished_at=finished_at,
        questions=planned,
        sources=sources,
        gaps=gaps,
        limitations=limitations + [LIMITATIONS[0]],
        egress_attempts=EGRESS.attempts - attempts_before,
    )

    # The coverage log is a source of its own: durable, readable, and the only
    # record that survives a run in which nothing was retrieved.
    payload = run.to_payload()
    ingested = ingest_text(
        conn,
        notebook_id=notebook_id,
        source_key=f"discovery-log:{run_id}",
        title=f"Discovery coverage — {run.topic}",
        origin=f"axiom:discovery-run:{run_id}",
        body=render_coverage_log(run),
        rights="permitted_reference",
        synthetic=False,
        chunks=None,
        scope_extra={
            "discovery": {
                "role": "coverage_log",
                **payload,
            }
        },
    )
    return DiscoveryRun(**{**run.__dict__, "log_source_id": ingested.source_id,
                           "log_revision": ingested.revision})


def _jurisdiction_of(provider: SearchProvider, url: str) -> str | None:
    lookup = getattr(provider, "jurisdiction_for", None)
    if lookup is None:
        return None
    return lookup(url)


# --------------------------------------------------------------------------
# Reading a stored log back
# --------------------------------------------------------------------------


def latest_coverage_log(conn: Connection, *, notebook_id: UUID) -> dict[str, Any] | None:
    """The most recent coverage log this notebook holds, read from storage.

    Read back from the stored revision rather than from a cache, so what a client
    shows is the record that was written — including its `captured_at`, which is
    what makes an old log honest about being old.
    """
    row = conn.execute(
        """SELECT v.source_id, v.source_revision, v.scope, v.captured_at, v.title
             FROM source_versions v
             JOIN sources s ON s.notebook_id = v.notebook_id
               AND s.source_id = v.source_id
            WHERE v.notebook_id = %s AND v.deleted_at IS NULL
              AND s.deleted_at IS NULL
              AND v.scope ? 'discovery'
            ORDER BY v.captured_at DESC, v.source_revision DESC
            LIMIT 1""",
        (notebook_id,),
    ).fetchone()
    if row is None:
        return None
    payload = dict((row["scope"] or {}).get("discovery") or {})
    payload["log"] = {
        "source_id": str(row["source_id"]),
        "revision": row["source_revision"],
        "title": row["title"],
        "stored_at": row["captured_at"].isoformat().replace("+00:00", "Z"),
    }
    return payload


__all__ = [
    "DestinationRefused",
    "DiscoveryPolicy",
    "DiscoveryRun",
    "EGRESS",
    "EgressLedger",
    "GAP_REASONS",
    "Gap",
    "HttpTransport",
    "LIMITATIONS",
    "RecordingTransport",
    "RetrievalRefused",
    "SelectedSource",
    "Transport",
    "check_destination",
    "latest_coverage_log",
    "plan_questions",
    "render_coverage_log",
    "run_discovery",
]
