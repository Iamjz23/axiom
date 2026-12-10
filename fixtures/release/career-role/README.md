# Career role fixture (release fixture 3)

The handbook asks for "a career role with a real dated posting and consented or
public source, plus a separate synthetic fallback for CI".

| File | What it is |
|---|---|
| `source.json` | the role, the source record (URL, publication date, licence, permission, geography) and how the excerpt is used |
| `excerpt.md` | a short verbatim, attributed excerpt under the Open Government Licence v3.0 |
| `synthetic-fallback.json` | a role written for the test suite with the same shape; CI reads this one |

## Why this posting

Marine Management Organisation, "Shaping Our Seas: Public Appointments to Inshore
Fisheries and Conservation Authorities", GOV.UK, **published 1 July 2026**,
retrieved 10 December 2026. It is a real, dated, public posting for a role with
named decisions, a stated commitment and a bounded geography
(England, inshore waters to six nautical miles). It is a voluntary public
appointment, so the fixture makes no salary claim.

## Licence and permission

GOV.UK content is available under the **Open Government Licence v3.0** except
where otherwise stated, and the page carries **© Crown copyright**. The OGL
permits copying, publishing, adapting and commercial use with attribution. The
repository commits an attributed excerpt (74 words) and no copy of the full page.
Attribution and licence text sit at the top of `excerpt.md`.

## Geography

England. The fixture records it because an appointment is district-bound: a person
outside the district cannot sit on that committee, so a role claim that ignores
geography is not transferable.

## Why a synthetic fallback

The suite must not depend on the network or on a page that may change. The
fallback carries the same fields (title, organisation, unit, commitment,
decisions, evidence expected, geography) and is marked `synthetic`. A test
asserts that it contains none of the real posting's text.

Nothing here is private: no unpublished source, candidate or employer record is
used, and no personal data is present.
