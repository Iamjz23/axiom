"""Retrieve a web page's bytes, with the rules an evidence notebook needs.

Three rules, and each one exists because the alternative corrupts provenance:

*   **Follow redirects, but only to http(s).** A redirect to `file:` would let a
    URL import read the host's disk; the fetcher refuses rather than following.
*   **Bound the response while reading it.** `AXIOM_MAX_IMPORT_BYTES` is enforced
    against the *streamed* body, not against `Content-Length` (which a server may
    omit or understate), so an endless response cannot exhaust memory.
*   **Report the status honestly.** A 404 is returned as `(404, b"", ...)` and the
    caller refuses it. This module never substitutes a cached or empty page.

The result is `(status, body, content_type)`, which is exactly what
`importer.import_url` takes, so tests can inject a fake fetch and prove the import
path without a network.
"""

from __future__ import annotations

import httpx

USER_AGENT = "AXIOM-import/1.0 (+evidence capture; contact the workspace owner)"
REDIRECT_LIMIT = 5


def fetch_url(url: str, *, max_bytes: int | None = None,
              timeout: float = 20.0) -> tuple[int, bytes, str | None]:
    """GET one page and return its status, bytes and declared content type."""
    from .importer import default_max_bytes  # local: importer imports nothing here

    cap = max_bytes if max_bytes is not None else default_max_bytes()
    with httpx.Client(timeout=timeout, follow_redirects=False,
                      headers={"User-Agent": USER_AGENT}) as client:
        current = url
        for _ in range(REDIRECT_LIMIT + 1):
            with client.stream("GET", current) as response:
                if response.is_redirect:
                    location = response.headers.get("location") or ""
                    target = str(httpx.URL(current).join(location))
                    if not target.lower().startswith(("http://", "https://")):
                        raise ValueError(
                            f"{url} redirects to {target!r}, which is not http(s); "
                            "a page import never follows a link off the web"
                        )
                    current = target
                    continue
                if response.status_code < 200 or response.status_code >= 300:
                    # The body of an error page is not the source.
                    return response.status_code, b"", response.headers.get("content-type")
                chunks: list[bytes] = []
                total = 0
                for block in response.iter_bytes():
                    total += len(block)
                    if total > cap:
                        raise ValueError(
                            f"{url} is larger than the {cap}-byte import cap"
                        )
                    chunks.append(block)
                return (response.status_code, b"".join(chunks),
                        response.headers.get("content-type"))
        raise ValueError(f"{url} exceeded {REDIRECT_LIMIT} redirects")
