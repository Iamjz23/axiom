# Source recipes (W7a / D-71)

Pinned, attributed public extracts with a reproducible transform. Every script
reads a **local** copy, writes a provenance JSON (publisher, dataset id, licence,
retrieval date, source SHA-256, transform version, row counts, synthetic flag) and
never touches the network. CI runs them against the labelled synthetic fixtures in
`fixtures/recipes/`; the real datasets are not in this checkout, so the
public-data gate stays open.

For each command below, append `--fixture` for synthetic inputs. For an
attributed public extract, append `--retrieval-date YYYY-MM-DD --sha256 <digest>`
using the independently pinned hash of that exact local extract. A checksum
mismatch or over-limit input stops before output is written. A hash verifies
bytes against the supplied pin, not the publisher or collection rights.

The bounded-input policy streams UTF-8 CSV (128 MiB, 1,000,000 data records,
64 KiB per logical record including quoted newlines). BPI retains only the
requested item, at most 10,000 events. UCI requires an invoice identifier,
whole quantities, and finite prices at up to four decimal places; absolute
quantity and price are capped at one billion each. An O*NET profile is limited
to 2 MiB and 2,000 tasks. Supply an explicitly derived, attributed subset
instead of silently truncating a larger source.

| Script | Source | Command |
|---|---|---|
| `uci_online_retail.py` | UCI Online Retail, dataset 352 | `python scripts/recipes/uci_online_retail.py --csv <copy.csv> --out out/uci.json` |
| `bpi2019.py` | BPI Challenge 2019 (TU/e) | `python scripts/recipes/bpi2019.py --csv <copy.csv> --purchase-item PO-1 --out out/bpi.json` |
| `onet_role.py` | O*NET database | `python scripts/recipes/onet_role.py --json <record.json> --out out/onet.json` |

Recipes preserve the source currency (UCI is GBP) and suppress monetary
comparison until a tested policy or sourced conversion exists. A subset is
selected by a stable id and keeps all related events; a public occupational
profile never supplies an employer-specific cycle time.
