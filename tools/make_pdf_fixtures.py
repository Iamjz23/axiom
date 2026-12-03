"""Generate the PDF import fixtures M4.2 is specified against.

Written by hand rather than with a PDF library on purpose: the repo's API venv has
`pypdf` for *reading* but no generator (no reportlab, no fpdf, no weasyprint), and a
fixture whose bytes are produced by a 40-line generator is auditable in a way that a
binary blob committed with unknown provenance is not.

Two fixtures, because M4.2's VERIFY clause needs both halves of the unhappy path:

  two_page_text.pdf   two pages that both carry a real text layer. Page 2 holds the
                      sentence a citation is expected to resolve, so "reopen a citation
                      on page two" has something exact to point at.
  scan_no_text.pdf    two pages with no text operators at all — what a scanned page looks
                      like to an extractor. Extraction must report "unavailable" rather
                      than returning an empty string and pretending it succeeded.

Run: python tools/make_pdf_fixtures.py
"""

from __future__ import annotations

from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "services" / "api" / "tests" / "fixtures"

# ASCII only: base-14 Helvetica with WinAnsi encoding is exact for ASCII, so the bytes in
# the file are the bytes an extractor returns and offset assertions stay honest.
PAGE_ONE = [
    "Quarterly logistics review - page one",
    "",
    "This page establishes the framing only. The unit economics are",
    "carried on page two, because a citation that resolves to the",
    "wrong page is the failure this fixture exists to catch.",
]

PAGE_TWO = [
    "Quarterly logistics review - page two",
    "",
    "At 50 units the unit cost is 20 and the batch contribution is 250.",
    "Break-even therefore sits at 34 units, not at the 40 the plan assumed.",
]


def _escape(text: str) -> str:
    return text.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")


def _text_stream(lines: list[str], *, start_y: int = 760, leading: int = 22) -> bytes:
    parts = ["BT", "/F1 12 Tf", f"72 {start_y} Td"]
    for index, line in enumerate(lines):
        if index:
            parts.append(f"0 -{leading} Td")
        parts.append(f"({_escape(line)}) Tj")
    parts.append("ET")
    return ("\n".join(parts) + "\n").encode("latin-1")


def _image_only_stream(*, width: int = 612, height: int = 792) -> bytes:
    """A page that draws a grey rectangle and no text: a stand-in for a scan."""
    return (
        "0.85 0.85 0.85 rg\n"
        f"40 40 {width - 80} {height - 80} re f\n"
    ).encode("latin-1")


def build(page_streams: list[bytes]) -> bytes:
    """Assemble a minimal, valid PDF from ready-made content streams."""
    objects: list[bytes] = []

    def add(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    # Objects are numbered as they are added, so dependency order matters: the font must
    # exist before a page references it.
    # 1: catalog, 2: pages tree (both filled in once the page ids are known)
    objects.append(b"")  # 1 placeholder
    objects.append(b"")  # 2 placeholder

    font_id = add(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    )
    assert font_id == 3, f"font object landed at {font_id}, expected 3"

    page_ids: list[int] = []
    content_ids: list[int] = []

    for stream in page_streams:
        compressed = stream  # uncompressed keeps the fixture readable with a text editor
        cid = add(
            b"<< /Length %d >>\nstream\n%s\nendstream" % (len(compressed), compressed)
        )
        content_ids.append(cid)

    pages_ref = b"2 0 R"
    for cid in content_ids:
        pid = add(
            b"<< /Type /Page /Parent " + pages_ref + b" /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 " + str(font_id).encode() + b" 0 R >> >> "
            b"/Contents " + str(cid).encode() + b" 0 R >>"
        )
        page_ids.append(pid)

    objects[0] = b"<< /Type /Catalog /Pages 2 0 R >>"
    kids = b" ".join(str(p).encode() + b" 0 R" for p in page_ids)
    objects[1] = (
        b"<< /Type /Pages /Count " + str(len(page_ids)).encode() + b" /Kids [" + kids + b"] >>"
    )

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += str(number).encode() + b" 0 obj\n" + body + b"\nendobj\n"

    xref_at = len(out)
    out += b"xref\n0 " + str(len(objects) + 1).encode() + b"\n"
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += ("%010d 00000 n \n" % offset).encode()

    out += (
        b"trailer\n<< /Size " + str(len(objects) + 1).encode()
        + b" /Root 1 0 R >>\nstartxref\n" + str(xref_at).encode() + b"\n%%EOF\n"
    )
    return bytes(out)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)

    text_pdf = build([_text_stream(PAGE_ONE), _text_stream(PAGE_TWO)])
    (OUT / "two_page_text.pdf").write_bytes(text_pdf)

    scan_pdf = build([_image_only_stream(), _image_only_stream()])
    (OUT / "scan_no_text.pdf").write_bytes(scan_pdf)

    print(f"wrote {OUT / 'two_page_text.pdf'} ({len(text_pdf)} bytes)")
    print(f"wrote {OUT / 'scan_no_text.pdf'} ({len(scan_pdf)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
