"""Import files and web pages without corrupting text.

The contract this module keeps, stated once so no caller has to infer it:

*   **Offsets address the stored body.** `char_start`/`char_end` index the exact
    string written to `source_versions.body`, never the original bytes and never
    a search copy. For a plain-text or markdown file the body *is* the decoded
    file, so a citation can be diffed against the file. For HTML, CSV, JSON and
    PDF the body is a **derived** rendering, because the original is markup or a
    binary container and no character offset in it could address the words a
    reader sees. The rendering is deterministic in the input bytes, so identity
    (the digest) still means "these bytes", and the derivation is recorded in
    the revision's `scope` under `import`.

*   **Navigation and advertising leave, article text does not change.** HTML is
    parsed with `html.parser`, never with a tag regex: a regex cannot tell
    `<script>` from the literal text `<script>` in an article about XSS. Elements
    are dropped by tag, ARIA role and class/id token, and the remaining text
    nodes are joined with the whitespace HTML itself treats as layout. Every
    non-whitespace character survives, in order; entity references are decoded
    the way HTML defines them. `<pre>` keeps its bytes.

*   **A row citation carries its header.** A CSV or JSON-record passage is
    rendered as `row N: Column=value; Column=value`, so the quote means
    something on its own, while the locator names the sheet, the record number
    and the column list. A cell that contains the separators is quoted
    RFC4180-style, so the rendering round-trips to the same cell values.

*   **A source with no URL is never reachable.** `reachability` is a stored fact
    about how the bytes arrived, not an inference from "we have a body":
    `fetched` (we retrieved them from that http(s) URL), `declared_not_fetched`
    (a URL is known but these bytes did not come from it), `unreachable` (a later
    check failed) or `held_without_origin` (a file with no URL at all). Only the
    first can ever be reported reachable, and `record_origin_unreachable` refuses
    to operate on a source that has no origin to reach.

*   **Refusals are checked on content, not on the file name.** A `.txt` that
    begins with `MZ`, `#!` or `\x7fELF` is executable whatever it is called, and
    the size cap is enforced before any parsing, with the cap named in the error.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable, Iterable
from uuid import UUID

from psycopg import Connection

from ..config import Settings
from ..domain.errors import AxiomError, invalid_operation, not_found
from .sources import IngestedSource, digest_of, ingest_text

# --------------------------------------------------------------------------
# Refusals
# --------------------------------------------------------------------------

REFUSAL_CODES = frozenset({
    "executable_content",     # content sniffing found a program, whatever the name
    "file_too_large",         # over the configured cap; the message names the cap
    "unsupported_content",    # binary or malformed in a way we cannot read honestly
    "extraction_unavailable",  # readable container, but it holds no citable text
    "record_limit",           # more citable rows than one foreground import may take
    "fetch_refused",          # a page we were asked to fetch refused or failed
})


class ImportRefusal(AxiomError):
    """A typed refusal. `code` is one of `REFUSAL_CODES`.

    Retrying the same bytes cannot change the answer for any of these, which is
    why they are refusals and not retryable errors. These codes are deliberately
    *not* in the wire `Error` enum yet: nothing exposes this module on a route,
    so a client cannot receive one. Wiring it to HTTP means adding the codes to
    `packages/contracts/openapi.json` on purpose.
    """


def _refuse(code: str, message: str, **kw: Any) -> ImportRefusal:
    if code not in REFUSAL_CODES:
        raise AssertionError(f"unregistered refusal code {code!r}")
    return ImportRefusal(code=code, message=message, status=422, **kw)


DEFAULT_MAX_IMPORT_BYTES = 8 * 1024 * 1024
MAX_IMPORT_RECORDS = 5_000


def default_max_bytes() -> int:
    """The configured cap; `AXIOM_MAX_IMPORT_BYTES` raises or lowers it."""
    return Settings.from_env().max_import_bytes


# --------------------------------------------------------------------------
# Reachability: the anti-link-clone fact
# --------------------------------------------------------------------------

FETCHED = "fetched"
DECLARED_NOT_FETCHED = "declared_not_fetched"
UNREACHABLE = "unreachable"
HELD_WITHOUT_ORIGIN = "held_without_origin"

_REACHABILITY_STATES = frozenset({FETCHED, DECLARED_NOT_FETCHED, UNREACHABLE,
                                  HELD_WITHOUT_ORIGIN})
_HTTP_URL = re.compile(r"^https?://[^\s/$.?#][^\s]*$", re.IGNORECASE)


def is_http_url(value: str | None) -> bool:
    """A URL we could actually re-fetch. `file:`, `javascript:` and ids are not."""
    return bool(value) and bool(_HTTP_URL.match(str(value).strip()))


def reachability_for(*, url: str | None, fetched: bool) -> str:
    """The only place that decides how the bytes arrived.

    `fetched=True` is a claim by the caller that it retrieved these bytes from
    `url`; without a URL that claim is meaningless, so it degrades to
    `held_without_origin` rather than being taken at face value.
    """
    if not is_http_url(url):
        return HELD_WITHOUT_ORIGIN
    return FETCHED if fetched else DECLARED_NOT_FETCHED


def origin_report(scope: dict[str, Any] | None) -> dict[str, Any]:
    """What we may say about a revision's origin, from the stored facts alone."""
    scope = scope or {}
    origin = scope.get("import") or {}
    state = origin.get("reachability")
    if state not in _REACHABILITY_STATES:
        # A revision written before this module has no provenance record. Saying
        # "unknown" would still be a claim; the honest answer is that we hold
        # bytes and know of no reachable origin.
        state = HELD_WITHOUT_ORIGIN
    url = origin.get("url") if is_http_url(origin.get("url")) else None
    return {
        "reachability": state,
        # The single predicate the rest of the product may branch on. It is not
        # `state != "unreachable"` and not `bool(body)`: a file we hold is not a
        # link we can follow.
        "reachable": state == FETCHED and url is not None,
        "url": url,
        "fetched_at": origin.get("fetched_at"),
        "checked_at": origin.get("checked_at"),
        "last_failure": origin.get("last_failure"),
        "kind": origin.get("kind"),
    }


def record_origin_unreachable(conn: Connection, *, notebook_id: UUID,
                              source_id: UUID, revision: int, reason: str) -> dict[str, Any]:
    """A re-check failed: say so, on the lifecycle *and* on the origin record.

    Refuses when there is no origin URL. A file source cannot become
    "unreachable" — there is nothing to reach — and letting the call through
    would let a caller manufacture a reachability story for bytes that never had
    an origin.
    """
    row = conn.execute(
        """SELECT scope FROM source_versions
           WHERE notebook_id = %s AND source_id = %s AND source_revision = %s
             AND deleted_at IS NULL""",
        (notebook_id, source_id, revision),
    ).fetchone()
    if row is None:
        raise not_found("no readable revision of that source")
    report = origin_report(row["scope"])
    if report["url"] is None:
        raise invalid_operation(
            "this source has no origin URL, so it cannot be reported reachable "
            "or unreachable; it is held without an origin"
        )
    from .sources import mark_unavailable  # local: avoid a cycle at import time

    mark_unavailable(conn, notebook_id=notebook_id, source_id=source_id,
                     revision=revision, reason=reason)
    conn.execute(
        """UPDATE source_versions
              SET scope = jsonb_set(
                    jsonb_set(
                      jsonb_set(coalesce(scope, '{}'::jsonb),
                                '{import,reachability}', to_jsonb(%s::text), true),
                      '{import,last_failure}', to_jsonb(%s::text), true),
                    '{import,checked_at}', to_jsonb(%s::text), true)
            WHERE notebook_id = %s AND source_id = %s AND source_revision = %s""",
        (UNREACHABLE, reason, _now_iso(), notebook_id, source_id, revision),
    )
    return origin_report(conn.execute(
        """SELECT scope FROM source_versions
           WHERE notebook_id = %s AND source_id = %s AND source_revision = %s""",
        (notebook_id, source_id, revision),
    ).fetchone()["scope"])


# --------------------------------------------------------------------------
# Content sniffing
# --------------------------------------------------------------------------

_EXECUTABLE_MAGICS: tuple[tuple[bytes, str], ...] = (
    (b"MZ", "a Windows PE executable"),
    (b"\x7fELF", "an ELF executable"),
    (b"\xca\xfe\xba\xbe", "a Mach-O fat binary or Java class"),
    (b"\xfe\xed\xfa\xce", "a Mach-O binary"),
    (b"\xfe\xed\xfa\xcf", "a Mach-O binary"),
    (b"\xcf\xfa\xed\xfe", "a Mach-O binary"),
    (b"\xce\xfa\xed\xfe", "a Mach-O binary"),
    (b"#!", "a script with a shebang line"),
)
_BINARY_DOCUMENT_BYTES = 8192


def _executable_reason(data: bytes) -> str | None:
    for magic, description in _EXECUTABLE_MAGICS:
        if data.startswith(magic):
            return description
    return None


def _looks_binary(data: bytes) -> bool:
    head = data[:_BINARY_DOCUMENT_BYTES]
    return b"\x00" in head


def _sniff(data: bytes) -> str | None:
    """The format the bytes themselves declare, ignoring any file name."""
    if data.startswith(b"%PDF-"):
        return "pdf"
    head = data[:2048].lstrip()
    if head[:1] in (b"{", b"["):
        try:
            json.loads(data.decode("utf-8-sig"))
        except (UnicodeDecodeError, ValueError):
            pass
        else:
            return "json"
    probe = data[:4096].lower()
    if b"<!doctype html" in probe or b"<html" in probe or b"<body" in probe:
        return "html"
    return None


_EXTENSION_KIND = {
    ".md": "markdown", ".markdown": "markdown", ".mdown": "markdown",
    ".txt": "text", ".text": "text", ".log": "text",
    ".html": "html", ".htm": "html", ".xhtml": "html",
    ".csv": "csv", ".tsv": "csv",
    ".json": "json",
    ".pdf": "pdf",
}


def detect_format(data: bytes, *, filename: str | None = None,
                  declared: str | None = None) -> str:
    """Content first, name second.

    A PDF renamed to `.txt` is still a PDF, and a `.pdf` that begins with `MZ` is
    refused before this runs. The name is a *hint* for formats with no magic
    (markdown and plain text look identical in the first kilobyte), never an
    authority that can overrule the bytes.
    """
    sniffed = _sniff(data)
    hint = (declared or "").strip().lower() or None
    if hint is None and filename:
        hint = _EXTENSION_KIND.get(Path(filename).suffix.lower())
    if sniffed is not None:
        if hint in ("pdf", "json", "html") and hint != sniffed:
            raise _refuse(
                "unsupported_content",
                f"the file is named as {hint} but its bytes are {sniffed}; import "
                "refused rather than parsing it as the wrong format",
            )
        return sniffed
    if hint in ("pdf", "json", "html"):
        raise _refuse(
            "unsupported_content",
            f"the file is named as {hint} but its bytes carry no {hint} signature",
        )
    if hint in ("markdown", "csv", "text"):
        return hint
    # A `.jsonl`/`.ndjson` file is one object per line, not one JSON document, so
    # it is imported as text: every character survives and nothing is claimed
    # about a structure this importer does not parse.
    # No name, no magic: if it decodes as text it is text; otherwise refuse.
    if _looks_binary(data):
        raise _refuse(
            "unsupported_content",
            "the bytes are binary but are not a PDF, HTML, JSON or text document",
        )
    return "text"


# --------------------------------------------------------------------------
# Decoding
# --------------------------------------------------------------------------

def decode_text(data: bytes) -> tuple[str, str]:
    """Bytes to text, with the encoding it was actually read as.

    No silent mojibake: UTF-8 (with BOM) is tried first, then UTF-16 when a BOM
    says so, then windows-1252. Whatever wins is returned and stored in `scope`,
    so a reader can tell a correctly-read file from a repaired one. A byte that
    no declared encoding can represent is a refusal, never a replacement
    character.
    """
    if data.startswith(b"\xef\xbb\xbf"):
        return data.decode("utf-8-sig"), "utf-8-sig"
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return data.decode("utf-16"), "utf-16"
        except UnicodeDecodeError as exc:
            raise _refuse("unsupported_content",
                          f"the file declares UTF-16 but is not valid UTF-16: {exc}") from exc
    try:
        return data.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        pass
    for encoding in ("cp1252", "latin-1"):
        try:
            return data.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    raise _refuse("unsupported_content", "the bytes are not decodable text")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _iso(value: Any) -> str | None:
    """Best-effort ISO-8601 for a metadata date; never a guessed date."""
    if not value:
        return None
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    text = str(value).strip()
    # PDF date: D:YYYYMMDDHHmmSSOHH'mm'
    match = re.match(r"D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?", text)
    if match:
        parts = [int(p) if p else default for p, default in
                 zip(match.groups(), (0, 1, 1, 0, 0, 0))]
        try:
            return datetime(*parts, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")
        except ValueError:
            return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# --------------------------------------------------------------------------
# Text writer: exact offsets, paragraph-aware joining
# --------------------------------------------------------------------------

_HTML_SPACE = re.compile(r"[ \t\r\n\f\v\xa0]+")


class _TextWriter:
    """Accumulates extracted text and reports its length at every moment.

    Length is tracked incrementally so a section mark is exact without joining
    the buffer again; a 1 MB page must not cost quadratic time.
    """

    def __init__(self) -> None:
        self.parts: list[str] = []
        self.length = 0
        self._break = 0
        self._space = False

    def text(self) -> str:
        return "".join(self.parts)

    def block(self, level: int = 2) -> None:
        self._break = max(self._break, level)
        self._space = False

    def space(self) -> None:
        self._space = True

    def _apply_break(self) -> None:
        if self._break:
            # A break at the very start would prepend characters the section marks
            # were computed before; the document simply begins with its first word.
            if self.length:
                self._append("\n\n" if self._break >= 2 else "\n")
            self._break = 0
        elif self._space and self.parts and not self.parts[-1].endswith((" ", "\n")):
            self._append(" ")
        self._space = False

    def write(self, core: str) -> None:
        core = core.strip(" ")
        if not core:
            return
        self._apply_break()
        self._append(core)

    def write_raw(self, raw: str) -> None:
        if not raw:
            return
        self._apply_break()
        self._append(raw)

    def flush(self) -> int:
        """Apply any pending break now, so a mark lands after it."""
        if self._break or self._space:
            self._apply_break()
        return self.length

    def _append(self, piece: str) -> None:
        self.parts.append(piece)
        self.length += len(piece)


_BLOCK_TAGS = {
    "address", "article", "blockquote", "body", "caption", "dd", "details", "dialog",
    "div", "dl", "dt", "fieldset", "figcaption", "figure", "h1", "h2", "h3", "h4",
    "h5", "h6", "hr", "li", "main", "ol", "p", "pre", "section", "summary", "table",
    "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
}
_PARAGRAPH_TAGS = {
    "article", "blockquote", "div", "figcaption", "figure", "h1", "h2", "h3", "h4",
    "h5", "h6", "hr", "li", "main", "p", "pre", "section", "table", "tr",
}
_DROP_TAGS = {
    "script", "style", "noscript", "template", "svg", "iframe", "object", "embed",
    "canvas", "form", "button", "input", "select", "option", "textarea", "nav",
    "aside", "footer", "menu", "dialog", "head", "link", "meta", "base", "title",
}
_VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
    "param", "source", "track", "wbr",
}
_DROP_ROLES = {
    "navigation", "banner", "contentinfo", "complementary", "search", "menu",
    "menubar", "dialog", "alertdialog", "toolbar",
}
# Tokens, not substrings: `commentary` and `headerline` are article text, while
# `ad-slot`, `advertorial` and `newsletter-signup` are not.
_AD_TOKENS = {
    "ad", "ads", "adbox", "adslot", "advert", "adverts", "advertisement",
    "advertising", "advertorial", "sponsor", "sponsored", "promo", "promotion",
    "promoted", "banner", "cookie", "cookies", "consent", "newsletter",
    "subscribe", "subscription", "signup", "social", "share", "sharing", "related",
    "recommended", "recirculation", "sidebar", "breadcrumb", "breadcrumbs",
    "navbar", "masthead", "popup", "modal", "overlay", "paywall", "outbrain",
    "taboola", "dfp", "gpt",
    # Reader discussion is chrome: it is other people's words, not the article's.
    "comment", "comments", "commentlist", "disqus", "replies", "discussion",
}
_HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}


def _tokens(*values: str | None) -> set[str]:
    found: set[str] = set()
    for value in values:
        if not value:
            continue
        for token in re.split(r"[^a-z0-9]+", value.lower()):
            if token:
                found.add(token)
    return found


def _is_advertiser(attrs: dict[str, str]) -> bool:
    if _tokens(attrs.get("class"), attrs.get("id"), attrs.get("data-testid")) & _AD_TOKENS:
        return True
    # An explicit marking is the publisher telling us, and it outranks a token.
    return (attrs.get("data-ad") is not None
            or attrs.get("data-ad-slot") is not None
            or (attrs.get("aria-hidden") or "").lower() == "true")


class _ArticleExtractor(HTMLParser):
    """Extract readable text, keeping article characters and dropping chrome."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.writer = _TextWriter()
        self.sections: list[tuple[int, str]] = []
        self.title: str | None = None
        self.author: str | None = None
        self.published_at: str | None = None
        self.canonical_url: str | None = None
        self.dropped = 0
        self._skip_stack: list[str] = []
        self._structural_depth = 0
        self._pre_depth = 0
        self._in_title = False
        self._title_parts: list[str] = []
        self._in_h1 = False
        self._h1_parts: list[str] = []
        self._heading: str | None = None
        self._heading_parts: list[str] = []
        self._heading_mark = 0

    # -- state ---------------------------------------------------------
    @property
    def _skipping(self) -> bool:
        return bool(self._skip_stack)

    def _should_drop(self, tag: str, attrs: dict[str, str]) -> bool:
        if tag in _DROP_TAGS:
            # `<header>` inside an article carries the headline and byline: that
            # is article text, and dropping it would delete the piece's title.
            return tag != "header" or self._structural_depth == 0
        if tag == "header":
            return self._structural_depth == 0
        if _is_advertiser(attrs):
            return True
        return (attrs.get("role") or "").lower() in _DROP_ROLES

    def _drop(self, tag: str) -> None:
        if tag not in _VOID_TAGS:
            self._skip_stack.append(tag)
            self.dropped += 1

    # -- parser hooks --------------------------------------------------
    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        attribute_map = {k.lower(): (v or "") for k, v in attrs}
        if tag == "title" and not self._in_title:
            self._in_title = True
            self._title_parts = []
            return
        if tag == "meta":
            name = (attribute_map.get("name") or attribute_map.get("property") or "").lower()
            content = attribute_map.get("content") or ""
            if name in ("author", "article:author", "dc.creator") and content:
                self.author = self.author or content.strip()
            elif name in ("article:published_time", "date", "dc.date",
                          "datepublished", "og:published_time") and content:
                self.published_at = self.published_at or _iso(content)
            elif name == "og:title" and content:
                self.title = self.title or content.strip()
            elif name in ("og:url", "twitter:url") and content:
                self.canonical_url = self.canonical_url or content.strip()
            return
        if tag == "link" and (attribute_map.get("rel") or "").lower() == "canonical":
            if attribute_map.get("href"):
                self.canonical_url = self.canonical_url or attribute_map["href"].strip()
            return
        if tag == "time" and attribute_map.get("datetime") and not self.published_at:
            self.published_at = _iso(attribute_map["datetime"])
        if self._skipping:
            if tag not in _VOID_TAGS and (tag in _DROP_TAGS or _is_advertiser(attribute_map)
                                          or tag == "header"):
                self._skip_stack.append(tag)
            return
        if self._should_drop(tag, attribute_map):
            self._drop(tag)
            return
        if tag in ("article", "main"):
            self._structural_depth += 1
        if tag == "pre":
            self._pre_depth += 1
        if tag in _HEADING_TAGS:
            self.writer.block(2)
            self._heading_mark = self.writer.flush()
            self._heading = tag
            self._heading_parts = []
        elif tag in _BLOCK_TAGS:
            self.writer.block(2 if tag in _PARAGRAPH_TAGS else 1)
        if tag == "br":
            self.writer.block(1)
        if tag == "h1":
            self._in_h1 = True
            self._h1_parts = []
        if tag in ("td", "th"):
            self.writer.space()

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "title":
            self._in_title = False
            if self.title is None:
                self.title = " ".join("".join(self._title_parts).split()) or None
            return
        if self._skipping:
            if tag in self._skip_stack:
                while self._skip_stack:
                    if self._skip_stack.pop() == tag:
                        break
            return
        if tag in _HEADING_TAGS and tag == self._heading:
            heading = " ".join("".join(self._heading_parts).split())
            if heading:
                self.sections.append((self._heading_mark, heading))
            self._heading = None
        if tag == "h1":
            self._in_h1 = False
        if tag == "pre" and self._pre_depth:
            self._pre_depth -= 1
        if tag in ("article", "main") and self._structural_depth:
            self._structural_depth -= 1
        if tag in _BLOCK_TAGS or tag == "br":
            self.writer.block(1 if tag in ("td", "th") else 2)

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_parts.append(data)
            return
        if self._skipping:
            return
        if self._heading is not None:
            self._heading_parts.append(data)
        if self._in_h1:
            self._h1_parts.append(data)
        if self._pre_depth:
            self.writer.write_raw(data)
            return
        collapsed = _HTML_SPACE.sub(" ", data)
        if not collapsed:
            return
        if collapsed.startswith(" "):
            self.writer.space()
        self.writer.write(collapsed)
        if collapsed.endswith(" "):
            self.writer.space()

    # -- result --------------------------------------------------------
    def result(self) -> dict[str, Any]:
        # No rewriting here, not even collapsing blank lines: section marks were
        # measured against this exact string, and a cosmetic pass would move every
        # offset by the characters it removed. The writer already emits a single
        # break per boundary, so there is nothing to normalise.
        #
        # One behaviour is worth naming: an *unclosed* skipped element (a `<nav>`
        # with no `</nav>`) swallows the rest of the document, exactly as it nests
        # everything after it in a browser's box tree. That is the same reading a
        # person gets from the page, and guessing where the author "meant" to close
        # it is how a stripper starts inventing article text.
        body = "".join(self.writer.parts).rstrip("\n")
        sections = [(start, heading) for start, heading in self.sections]
        # The visible `<h1>` outranks `<title>`: an article's own headline is the
        # article's title, while `<title>` is the tab label ("… — intake", and
        # whatever the site appends to it). `<title>`/`og:title` only fill in when
        # the page shows no headline at all.
        headline = " ".join("".join(self._h1_parts).split()) or None
        if headline:
            self.title = headline
        return {
            "body": body,
            "sections": sections,
            "title": self.title,
            "author": self.author,
            "published_at": self.published_at,
            "canonical_url": self.canonical_url,
            "dropped": self.dropped,
        }


def extract_html(html: str) -> dict[str, Any]:
    """Parse HTML and return text with its section marks and metadata."""
    parser = _ArticleExtractor()
    parser.feed(html)
    parser.close()
    return parser.result()


# --------------------------------------------------------------------------
# Chunking
# --------------------------------------------------------------------------

def line_chunks(body: str, *, start: int = 0, end: int | None = None,
                target_tokens: int = 600, kind: str = "line_range",
                extra: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Line-aligned chunks with exact offsets into `body`.

    `first`/`last` are absolute line numbers in the stored body, so a chunk from
    the middle of a document is as addressable as one from the start. Line
    numbers are counted forward as the loop advances rather than re-scanned per
    chunk: a 1 MB file must not cost quadratic time just to name its lines.
    """
    end = len(body) if end is None else end
    span = body[start:end]
    chunks: list[dict[str, Any]] = []
    offset = start
    line_no = body.count("\n", 0, start) + 1
    block_start = start
    block_first_line = line_no
    block: list[str] = []
    tokens = 0

    def emit() -> None:
        text = "".join(block).rstrip("\n")
        if text.strip():
            last = block_first_line + text.count("\n")
            locator = {"kind": kind, "first": block_first_line,
                       "last": max(block_first_line, last)}
            if extra:
                locator.update(extra)
            chunks.append({"char_start": block_start,
                           "char_end": block_start + len(text),
                           "quote": text, "locator": locator})

    for line in span.splitlines(keepends=True):
        if not block:
            block_start = offset
            block_first_line = line_no
        block.append(line)
        tokens += max(1, len(line.split()))
        offset += len(line)
        line_no += line.count("\n")
        if tokens >= target_tokens:
            emit()
            block, tokens = [], 0
    if block:
        emit()
    return chunks


# --------------------------------------------------------------------------
# CSV and JSON records
# --------------------------------------------------------------------------

_SEPARATORS = (';', '=', '"', "\n", "\r")


def _cell(value: Any) -> str:
    """Render one cell so the rendering round-trips to the same value.

    Quoted RFC4180-style exactly when it would otherwise be ambiguous: empty,
    padded with spaces, or containing a separator. Nothing is escaped away, so a
    reader sees the cell's real characters.
    """
    if value is None:
        return "null"
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(", ", ": "))
    text = str(value)
    if text == "" or text != text.strip() or any(s in text for s in _SEPARATORS):
        return '"' + text.replace('"', '""') + '"'
    return text


def _columns_of(rows: Iterable[dict[str, Any]]) -> list[str]:
    seen: list[str] = []
    counts: dict[str, int] = {}
    for row in rows:
        for key in row:
            if key not in seen:
                seen.append(key)
                counts[key] = 1
            else:
                counts[key] += 1
    return seen


def _table(
    records: list[dict[str, Any]],
    *,
    sheet: str = "table 1",
) -> tuple[str, list[dict[str, Any]], dict[str, Any]]:
    """Render records as `row N: Column=value; …` and chunk them per row.

    `row` and `sheet` go into the locator so a citation names its position the
    way the container does, not only where its characters happen to fall. A CSV
    has exactly one table; the name is content-derived ("table 1") rather than
    the file name, so identical bytes produce identical anchors under any name.
    """
    if len(records) > MAX_IMPORT_RECORDS:
        raise _refuse(
            "record_limit",
            f"the file holds {len(records)} citable records; one import may hold "
            f"{MAX_IMPORT_RECORDS}. Split the file and import the parts.",
        )
    columns = _columns_of(records)
    if not columns:
        raise _refuse("extraction_unavailable",
                      "the file contains no records with any columns")
    lines: list[str] = []
    lines.append("columns: " + ", ".join(_cell(c) for c in columns))
    for number, record in enumerate(records, start=2):
        pairs = "; ".join(f"{_cell(c)}={_cell(record.get(c))}" for c in columns)
        lines.append(f"row {number}: {pairs}")
    body = "\n".join(lines) + "\n"
    chunks: list[dict[str, Any]] = []
    offset = 0
    line_no = 1
    for line in body.splitlines(keepends=True):
        text = line.rstrip("\n")
        if text.strip():
            is_row = text.startswith("row ")
            locator: dict[str, Any] = {
                "kind": "csv_row" if is_row else "table_header",
                "sheet": sheet,
                "first": line_no,
                "last": line_no + text.count("\n"),
            }
            if is_row:
                locator["row"] = int(text.split(":", 1)[0].split(" ", 1)[1])
                locator["columns"] = columns
            chunks.append({
                "char_start": offset,
                "char_end": offset + len(text),
                "quote": text,
                "locator": locator,
            })
        offset += len(line)
        line_no += line.count("\n")
    return body, chunks, {"record_count": len(records), "columns": columns}


def _csv_records(text: str) -> list[dict[str, Any]]:
    try:
        rows = list(csv.reader(io.StringIO(text)))
    except csv.Error as exc:
        raise _refuse("unsupported_content", f"the CSV cannot be parsed: {exc}") from exc
    rows = [row for row in rows if any(cell.strip() for cell in row)]
    if not rows:
        raise _refuse("extraction_unavailable", "the CSV contains no rows")
    header = [(cell.strip() or f"column_{i + 1}") for i, cell in enumerate(rows[0])]
    names: list[str] = []
    counts: dict[str, int] = {}
    for name in header:
        counts[name] = counts.get(name, 0) + 1
        names.append(name if counts[name] == 1 else f"{name} ({counts[name]})")
    records: list[dict[str, Any]] = []
    for row in rows[1:]:
        padded = list(row) + [""] * (len(names) - len(row))
        records.append({name: padded[i] for i, name in enumerate(names)})
    if not records:
        # A header-only CSV still has meaning: the columns, and no data.
        raise _refuse("extraction_unavailable",
                      "the CSV has a header but no data rows to cite")
    return records


def _json_records(document: Any) -> list[dict[str, Any]] | None:
    if isinstance(document, list) and document and all(
            isinstance(item, dict) for item in document):
        return [dict(item) for item in document]
    return None


# --------------------------------------------------------------------------
# PDF
# --------------------------------------------------------------------------

PDF_PAGE_SEPARATOR = "\f"


def _pdf_pages(data: bytes) -> tuple[list[str], dict[str, Any]]:
    try:
        from pypdf import PdfReader  # lazy: not every import is a PDF
    except ImportError as exc:  # pragma: no cover - pinned in pyproject
        raise _refuse("unsupported_content",
                      "PDF import needs pypdf, which is not installed") from exc
    try:
        reader = PdfReader(io.BytesIO(data))
        pages = [(page.extract_text() or "").rstrip() for page in reader.pages]
        info = reader.metadata or {}
    except Exception as exc:
        raise _refuse("unsupported_content",
                      f"the PDF cannot be read: {type(exc).__name__}: {exc}") from exc
    if not pages:
        raise _refuse("extraction_unavailable", "the PDF has no pages")
    metadata = {
        "title": (str(info.get("/Title")).strip() if info.get("/Title") else None),
        "author": (str(info.get("/Author")).strip() if info.get("/Author") else None),
        "published_at": _iso(info.get("/CreationDate")),
    }
    return pages, metadata


def _pdf_document(data: bytes) -> dict[str, Any]:
    pages, metadata = _pdf_pages(data)
    if not any(page.strip() for page in pages):
        raise _refuse(
            "extraction_unavailable",
            f"the PDF has {len(pages)} page(s) but no text layer — it is a scan, "
            "so there is nothing to cite without OCR",
        )
    pieces: list[str] = []
    page_spans: list[tuple[int, int, int]] = []
    offset = 0
    for number, page in enumerate(pages, start=1):
        if pieces:
            pieces.append(PDF_PAGE_SEPARATOR + "\n")
            offset += len(PDF_PAGE_SEPARATOR) + 1
        start = offset
        pieces.append(page)
        offset += len(page)
        page_spans.append((number, start, offset))
    body = "".join(pieces)
    chunks: list[dict[str, Any]] = []
    for number, start, end in page_spans:
        if not body[start:end].strip():
            continue
        for chunk in line_chunks(body, start=start, end=end, kind="page",
                                 extra={"page": number}):
            # `page` is the anchor a reader reopens; `first`/`last` stay the span's
            # real line numbers inside the stored body, so the two never disagree.
            chunk["locator"]["page"] = number
            chunks.append(chunk)
    metadata["page_count"] = len(pages)
    return {"body": body, "chunks": chunks, "metadata": metadata}


# --------------------------------------------------------------------------
# Markdown
# --------------------------------------------------------------------------

_FRONT_MATTER = re.compile(r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)
_HEADING = re.compile(r"^(#{1,6})[ \t]+(.+?)[ \t]*$", re.M)


def _front_matter(text: str) -> tuple[dict[str, str], int]:
    """Minimal YAML front matter: `key: value` lines, no nesting, no guessing."""
    match = _FRONT_MATTER.match(text)
    if not match:
        return {}, 0
    values: dict[str, str] = {}
    for line in match.group(1).splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition(":")
        if not sep:
            continue
        cleaned = value.strip().strip("'\"")
        if cleaned:
            values[key.strip().lower()] = cleaned
    return values, match.end()


def _markdown_document(text: str) -> dict[str, Any]:
    front, front_end = _front_matter(text)
    metadata = {
        "title": front.get("title"),
        "author": front.get("author"),
        "published_at": _iso(front.get("date") or front.get("published")
                             or front.get("published_at")),
        "canonical_url": front.get("url") or front.get("canonical")
        or front.get("source"),
    }
    marks = [(m.start(), m.group(2).strip()) for m in _HEADING.finditer(text)
             if m.start() >= front_end]
    chunks: list[dict[str, Any]] = []
    if not marks:
        chunks = line_chunks(text, start=front_end, kind="document")
    else:
        # Front matter is metadata, not prose. It stays in the body (offsets must
        # address the decoded file) but is never itself a citable passage: citing
        # `date: 2026-01-09` as the article's words would be a small lie.
        body_open = front_end
        if marks[0][0] > body_open and text[body_open:marks[0][0]].strip():
            chunks.extend(line_chunks(text, start=body_open, end=marks[0][0],
                                      kind="preamble"))
        for index, (start, heading) in enumerate(marks):
            end = marks[index + 1][0] if index + 1 < len(marks) else len(text)
            chunks.extend(line_chunks(text, start=start, end=end, kind="section",
                                      extra={"section": heading}))
    return {"body": text, "chunks": chunks, "metadata": metadata}


# --------------------------------------------------------------------------
# Building one document
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ImportedDocument:
    kind: str
    body: str
    chunks: list[dict[str, Any]]
    title: str
    author: str | None
    published_at: str | None
    canonical_url: str | None
    extraction: dict[str, Any] = field(default_factory=dict)


def _title_from_filename(filename: str | None) -> str | None:
    if not filename:
        return None
    stem = Path(filename).stem.strip()
    return stem.replace("_", " ").replace("-", " ").strip() or None


def _shorten(text: str | None, limit: int = 480) -> str | None:
    if text is None:
        return None
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _finalise(kind: str, body: str, chunks: list[dict[str, Any]],
              metadata: dict[str, Any], *, filename: str | None) -> ImportedDocument:
    """Check every anchor against the body before anything is written.

    This is the invariant the whole product leans on: `body[char_start:char_end]`
    must equal the quote. A chunker that miscomputes an offset fails here, in the
    importer, rather than later as a citation that points at the wrong words.
    """
    if not body.strip():
        raise _refuse("extraction_unavailable", "the document contains no text")
    seen: set[tuple[int, int]] = set()
    for chunk in chunks:
        start, end = chunk["char_start"], chunk["char_end"]
        if not (0 <= start < end <= len(body)):
            raise invalid_operation(
                f"import produced an out-of-range span {start}:{end} for a "
                f"{len(body)}-character body")
        if body[start:end] != chunk["quote"]:
            raise invalid_operation(
                f"import produced an anchor {start}:{end} that does not match its body")
        key = (start, end)
        if key in seen:
            raise invalid_operation(f"import produced a duplicate span {start}:{end}")
        seen.add(key)
    if not chunks:
        raise _refuse("extraction_unavailable", "the document contains no citable text")
    title = (_shorten(metadata.get("title"))
             or _title_from_filename(metadata.get("filename") or filename)
             or _shorten(metadata.get("canonical_url"))
             or "Imported document")
    return ImportedDocument(
        kind=kind,
        body=body,
        chunks=chunks,
        title=title,
        author=_shorten(metadata.get("author")),
        published_at=metadata.get("published_at"),
        canonical_url=metadata.get("canonical_url"),
        extraction=metadata.get("extraction") or {},
    )


def build_document(data: bytes, *, filename: str | None = None,
                   declared: str | None = None,
                   url: str | None = None) -> ImportedDocument:
    """Sniff, decode, extract and verify one document. No database, no I/O."""
    executable = _executable_reason(data)
    if executable is not None:
        raise _refuse(
            "executable_content",
            f"this file is {executable}, not a document; executable content is "
            "never imported",
        )
    kind = detect_format(data, filename=filename, declared=declared)
    if kind == "pdf":
        document = _pdf_document(data)
        metadata = {
            **document["metadata"],
            "canonical_url": url,
            "extraction": {"extractor": "pypdf", "encoding": "pdf",
                           "page_count": document["metadata"]["page_count"]},
        }
        return _finalise("pdf", document["body"], document["chunks"], metadata,
                         filename=filename)
    if kind == "html":
        text, encoding = decode_text(data)
        extracted = extract_html(text)
        body = extracted["body"]
        chunks: list[dict[str, Any]] = []
        sections = extracted["sections"]
        if sections:
            for index, (start, heading) in enumerate(sections):
                end = sections[index + 1][0] if index + 1 < len(sections) else len(body)
                chunks.extend(line_chunks(body, start=start, end=end, kind="section",
                                          extra={"section": heading}))
            # Text before the first heading belongs to the document, not to the
            # first section; it must not be silently dropped by a markdown-ish
            # splitter.
            if sections[0][0] > 0 and body[: sections[0][0]].strip():
                chunks = line_chunks(body, end=sections[0][0], kind="preamble") + chunks
        else:
            chunks = line_chunks(body, kind="document")
        metadata = {
            "title": extracted["title"],
            "author": extracted["author"],
            "published_at": extracted["published_at"],
            "canonical_url": extracted["canonical_url"] or url,
            "extraction": {"extractor": "html.parser", "encoding": encoding,
                           "dropped_blocks": extracted["dropped"]},
        }
        return _finalise("html", body, chunks, metadata, filename=filename)
    text, encoding = decode_text(data)
    if kind == "csv":
        records = _csv_records(text)
        body, chunks, table = _table(records)
        metadata = {
            "canonical_url": url,
            "extraction": {"extractor": "csv", "encoding": encoding,
                           "record_count": table["record_count"],
                           "columns": table["columns"]},
        }
        return _finalise("csv", body, chunks, metadata, filename=filename)
    if kind == "json":
        try:
            document = json.loads(text)
        except ValueError as exc:
            raise _refuse("unsupported_content", f"the JSON cannot be parsed: {exc}") from exc
        records = _json_records(document)
        if records is not None:
            body, chunks, table = _table(records)
            extraction = {"extractor": "json", "encoding": encoding,
                          "record_count": table["record_count"],
                          "columns": table["columns"]}
        else:
            body = json.dumps(document, indent=2, ensure_ascii=False) + "\n"
            chunks = line_chunks(body, kind="document")
            extraction = {"extractor": "json", "encoding": encoding}
        metadata = {"canonical_url": url, "extraction": extraction}
        return _finalise("json", body, chunks, metadata, filename=filename)
    if kind == "markdown":
        document = _markdown_document(text)
        metadata = {
            **document["metadata"],
            "canonical_url": document["metadata"]["canonical_url"] or url,
            "extraction": {"extractor": "markdown", "encoding": encoding},
        }
        return _finalise("markdown", document["body"], document["chunks"], metadata,
                         filename=filename)
    metadata = {
        "canonical_url": url,
        "extraction": {"extractor": "text", "encoding": encoding},
    }
    return _finalise("text", text, line_chunks(text, kind="line_range"), metadata,
                     filename=filename)


# --------------------------------------------------------------------------
# Importing one source
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ImportResult:
    source_id: UUID
    revision: int
    digest: str
    passage_ids: list[UUID]
    created: bool
    kind: str
    title: str
    reachability: str
    page_count: int | None = None

    @property
    def reachable(self) -> bool:
        return self.reachability == FETCHED


def import_document(
    conn: Connection,
    *,
    notebook_id: UUID,
    source_key: str,
    data: bytes,
    filename: str | None = None,
    declared: str | None = None,
    url: str | None = None,
    fetched: bool = False,
    title: str | None = None,
    author: str | None = None,
    published_at: str | None = None,
    rights: str = "permitted_original",
    jurisdiction: str | None = None,
    synthetic: bool = False,
    max_bytes: int | None = None,
    supersede_reason: str | None = None,
) -> ImportResult:
    """Import one file or page as a source revision, or refuse it by name.

    Sizing is checked before parsing, so an oversized file costs a stat and a
    message rather than a decode. `fetched` is only true when the caller really
    retrieved `data` from `url`; without a URL it cannot be true at all, which is
    what stops a locally-held file from ever being reported reachable.
    """
    cap = max_bytes if max_bytes is not None else default_max_bytes()
    if cap <= 0:
        raise invalid_operation("the import size cap must be positive")
    if len(data) > cap:
        raise _refuse(
            "file_too_large",
            f"the file is {len(data)} bytes; the import cap is {cap} bytes "
            "(raise AXIOM_MAX_IMPORT_BYTES to accept larger files)",
            field_errors=[{"path": "bytes", "message": f"{len(data)} > {cap}"}],
        )
    document = build_document(data, filename=filename, declared=declared, url=url)
    reachability = reachability_for(url=url, fetched=fetched)
    origin_url = url if is_http_url(url) else None
    provenance: dict[str, Any] = {
        "kind": document.kind,
        "reachability": reachability,
        "url": origin_url,
        "filename": filename,
        # The digest that decides identity is the hash of the *stored body*. For
        # HTML/CSV/PDF that body is a rendering, so the file's own hash is kept
        # beside it: a reader can tell whether the bytes on disk are still the
        # bytes we imported, which the derived digest alone cannot answer.
        "bytes_sha256": fingerprint(data),
        "fetched_at": _now_iso() if reachability == FETCHED else None,
        "checked_at": _now_iso() if reachability == FETCHED else None,
        "extractor": document.extraction,
    }
    origin_label = (origin_url or (f"file:{filename}" if filename
                                   else f"import:{document.kind}"))
    ingested: IngestedSource = ingest_text(
        conn,
        notebook_id=notebook_id,
        source_key=source_key,
        title=(_shorten(title) or document.title),
        origin=origin_label,
        body=document.body,
        rights=rights,
        synthetic=synthetic,
        jurisdiction=jurisdiction,
        author=_shorten(author) or document.author,
        published_at=published_at or document.published_at,
        chunks=document.chunks,
        scope_extra={"import": provenance},
        supersede_reason=supersede_reason,
    )
    return ImportResult(
        source_id=ingested.source_id,
        revision=ingested.revision,
        digest=ingested.digest,
        passage_ids=ingested.passage_ids,
        created=ingested.created,
        kind=document.kind,
        title=(_shorten(title) or document.title),
        reachability=reachability,
        page_count=document.extraction.get("page_count"),
    )


def import_url(
    conn: Connection,
    *,
    notebook_id: UUID,
    source_key: str,
    url: str,
    fetch: Callable[[str], tuple[int, bytes, str | None]] | None = None,
    max_bytes: int | None = None,
    **kwargs: Any,
) -> ImportResult:
    """Import a web page we actually retrieved, recording that we retrieved it.

    `fetch(url)` returns `(status, body, content_type)`. It is injected so the
    import path is provable without a network and so a caller cannot claim
    `fetched=True` about bytes it never asked for: reachability is set here, from
    the fact that this function made the request, not from a parameter.

    A non-2xx response is a refusal, not an import of the error page. A redirect
    to a non-http scheme is refused before any bytes are read.
    """
    if not is_http_url(url):
        raise invalid_operation(
            "a web import needs an absolute http(s) URL; anything else is a file "
            "or an identifier, and cannot be re-fetched"
        )
    if fetch is None:
        from .fetch import fetch_url  # local: the network is optional at import time
        fetch = fetch_url
    status, body, content_type = fetch(url)
    if status < 200 or status >= 300:
        raise _refuse(
            "fetch_refused",
            f"the origin answered {status} for {url}; an error page is not the "
            "source, so nothing was imported",
        )
    cap = max_bytes if max_bytes is not None else default_max_bytes()
    if len(body) > cap:
        raise _refuse(
            "file_too_large",
            f"the page is {len(body)} bytes; the import cap is {cap} bytes "
            "(raise AXIOM_MAX_IMPORT_BYTES to accept larger pages)",
            field_errors=[{"path": "bytes", "message": f"{len(body)} > {cap}"}],
        )
    declared = None
    if content_type:
        lowered = content_type.split(";", 1)[0].strip().lower()
        declared = {"text/html": "html", "application/xhtml+xml": "html",
                    "text/plain": "text", "text/markdown": "markdown",
                    "text/csv": "csv", "application/json": "json",
                    "application/pdf": "pdf"}.get(lowered)
        if lowered == "application/pdf":
            declared = "pdf"
    kwargs.pop("fetched", None)
    return import_document(conn, notebook_id=notebook_id, source_key=source_key,
                           data=body, filename=kwargs.pop("filename", None),
                           declared=declared, url=url, fetched=True,
                           max_bytes=cap, **kwargs)


def import_file(conn: Connection, *, notebook_id: UUID, source_key: str,
                path: str | Path, **kwargs: Any) -> ImportResult:
    """Import a file from disk. Its bytes are held without an origin URL."""
    target = Path(path)
    cap = kwargs.get("max_bytes")
    if cap is None:
        cap = default_max_bytes()
    size = target.stat().st_size
    if size > cap:
        raise _refuse(
            "file_too_large",
            f"the file is {size} bytes; the import cap is {cap} bytes "
            "(raise AXIOM_MAX_IMPORT_BYTES to accept larger files)",
            field_errors=[{"path": "bytes", "message": f"{size} > {cap}"}],
        )
    data = target.read_bytes()
    kwargs.setdefault("filename", target.name)
    return import_document(conn, notebook_id=notebook_id, source_key=source_key,
                           data=data, **kwargs)


def source_passages(conn: Connection, *, notebook_id: UUID, source_id: UUID,
                    revision: int) -> list[dict[str, Any]]:
    """Read back what was stored — the part a test can compare with the file."""
    rows = conn.execute(
        """SELECT passage_id, char_start, char_end, body, locator
           FROM passages
           WHERE notebook_id = %s AND source_id = %s AND source_revision = %s
             AND deleted_at IS NULL
           ORDER BY char_start""",
        (notebook_id, source_id, revision),
    ).fetchall()
    return [dict(row) for row in rows]


def fingerprint(data: bytes) -> str:
    """The raw file's own sha256, independent of any extraction.

    `digest_of(body)` answers "are these the same citable text"; this answers
    "are these the same bytes on disk". A reader needs both: a PDF re-saved by a
    printer can hold the same text in different bytes, and a page whose ad slot
    rotated holds different bytes with the same article.
    """
    return "sha256:" + hashlib.sha256(data).hexdigest()


__all__ = [
    "DECLARED_NOT_FETCHED", "DEFAULT_MAX_IMPORT_BYTES", "FETCHED",
    "HELD_WITHOUT_ORIGIN", "ImportRefusal", "ImportResult", "ImportedDocument",
    "REFUSAL_CODES", "UNREACHABLE", "build_document", "decode_text",
    "default_max_bytes", "detect_format", "digest_of", "extract_html",
    "fingerprint", "import_document", "import_file", "import_url", "is_http_url",
    "line_chunks", "origin_report", "reachability_for", "record_origin_unreachable",
    "source_passages",
]
