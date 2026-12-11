"""One parsed-row representation for every import consumer (handbook DATA-1).

The review found the defects this file exists to prevent: a declared whole
quantity of 1.9 became 1; event extraction re-parsed the same rows
independently, so a row the preview had quarantined still produced a keyed
event with no sign that its amount was unusable; a record index stood in for a
physical line number; and nothing distinguished a duplicate observation from a
late one, or a cancellation that reverses an earlier item from one that does
not.

Every physical record now has exactly one primary disposition:

* excluded      - no case key, so it belongs to no case;
* quarantined   - a financial or chronological value cannot be normalized;
* eligible      - positive units with a usable amount;
* late          - usable, but recorded after the case's terminal event;
* duplicate     - the same record again, or the same shared-grain event;
* ambiguous     - the same item at the same time carrying a different amount;
* cancellation  - negative units, kept apart from a second sale;
* unknown       - a key with nothing observable beside it.

Independently, each row carries per-use flags: whether its amounts may enter
the financial sum, whether its instant may be trusted for chronology, and
whether a named actor is present. Those flags are never added to the
disposition counts, and the disposition counts always add up to the records
read.

Cancellations link to the original item when the file supports the match:
a reversal is netted against that original, a second sale is a later positive
row the negative line cannot be netted against, and an unresolved cancellation
is left out of the netting. A repeated activity on a duplicate row is one
observation; on an ordinary row it stays a repeated observation.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation, Underflow, localcontext

from .mapping import Mapping, MappingProblem, _parse_time, check_mapping

ELIGIBLE = "eligible"
LATE = "late"
DUPLICATE = "duplicate"
AMBIGUOUS = "ambiguous"
CANCELLATION = "cancellation"
UNKNOWN = "unknown"
QUARANTINED = "quarantined"
EXCLUDED = "excluded"
DISPOSITIONS = (
    ELIGIBLE,
    LATE,
    DUPLICATE,
    AMBIGUOUS,
    CANCELLATION,
    UNKNOWN,
    QUARANTINED,
    EXCLUDED,
)

#: case_events.disposition is constrained to four stored values by the shipped
#: schema (migration 015). The richer parsed disposition is projected onto that
#: stored vocabulary here, and the receipt's reconciliation proves the
#: projection is faithful. No migration is needed for the richer vocabulary.
STORED_DISPOSITION = {
    ELIGIBLE: "eligible",
    LATE: "eligible",
    DUPLICATE: "quarantined",
    AMBIGUOUS: "quarantined",
    UNKNOWN: "quarantined",
    CANCELLATION: "cancellation",
    QUARANTINED: "quarantined",
    EXCLUDED: "excluded",
}

#: Reasons that make a row financially unusable (they quarantine it).
QUARANTINE_REASONS = {
    "bad_quantity",
    "fractional_quantity",
    "non_finite_quantity",
    "quantity_out_of_range",
    "bad_price",
    "fractional_price",
    "non_finite_price",
    "price_out_of_range",
    "negative_price",
    "value_out_of_range",
    "bad_timestamp",
    # R5-6: a record whose width differs from the header's cannot be trusted to
    # have its cells under the right names (an unquoted delimiter shifts them).
    "extra_columns",
    "missing_columns",
}

#: The two terminal lifecycles a case can record.
TERMINAL = {"complete", "cancel"}

# Declared bounds (handbook DATA-1: "validate finite decimals, bounds, sign
# policy, precision"). They are far above any real extract and far below the
# 64-bit integers the receipt is stored in: 50,000 rows at the value cap sum to
# 5e17, under SQLite's 9.2e18.
#: Largest absolute whole quantity on one row.
MAX_QUANTITY = 10**9
#: Largest absolute unit price, and largest absolute line value (quantity x
#: price), in minor units (10^13 minor units = 10^11 major units).
MAX_MINOR_UNITS = 10**13
#: Longest numeric cell read at all; longer text cannot be a quantity or price.
MAX_NUMBER_CHARS = 64
#: Price precision: exactly the currency's own decimal places, never rounded (W9-R2: JPY has none,
#: KWD three). An import made before schema 38 was scaled by two places whatever its currency;
#: `imports.price_exponent` records which scale a stored import uses.
LEGACY_PRICE_EXPONENT = 2


def default_price_exponent(currency: str | None) -> int:
    """The decimal places a new import of this currency is scaled by (two for an unknown code)."""
    from ..currency import currency_exponent

    exponent = currency_exponent((currency or "").strip().upper())
    return LEGACY_PRICE_EXPONENT if exponent is None else exponent

_NUMBER = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$", re.ASCII)
_NON_FINITE = {"inf", "infinity", "nan", "snan"}
#: A decimal whose adjusted exponent exceeds this is out of range for either
#: bound, so it is rejected before any arithmetic or int() on a giant value.
_MAX_ADJUSTED = 20


@dataclass(frozen=True)
class ParsedRow:
    #: R5-1: the record's 1-based ordinal among the file's data records. NOT a line
    #: number: a quoted field can span lines, so line..end_line is the physical
    #: range the record occupies.
    ordinal: int
    #: The physical line the record starts on.
    line: int
    key: str | None
    raw: dict[str, str]
    quantity: int | None
    price_minor: int | None
    timestamp: datetime | None
    activity: str | None
    role: str | None
    parent_key: str | None
    disposition: str
    reasons: tuple[str, ...] = ()
    #: The physical line the record ends on (equal to line for a one-line record).
    end_line: int = 0
    #: Independent eligibility flags, never summed into the disposition counts.
    finances: bool = False
    chronology: bool = False
    role_named: bool = False
    # DATA-1: the immutable source identity and the mapping version this row was
    # parsed under. A preview states the version a commit would freeze; a stored
    # receipt re-parses its immutable source under the recorded mapping version.
    source_version: int = 1
    source_digest: str | None = None
    mapping_version: str | None = None
    currency: str | None = None
    locale: str = "en-CA"
    time_zone: str | None = None
    # DATA-1/DATA-3: the stable item identity, the declared object links, and the
    # shared-event grain.
    item_key: str | None = None
    objects: tuple[tuple[str, str], ...] = ()
    grain_key: str | None = None
    #: Object links the row adds to the event, including the objects named by a
    #: shared-grain duplicate whose cost is counted once at the first row.
    event_objects: tuple[tuple[str, str], ...] = ()
    #: DATA-1: links and statuses a reader can act on.
    duplicate_of: int | None = None
    cancellation_status: str | None = None
    cancellation_of: int | None = None
    cancellation_of_case: str | None = None
    #: Units this row REVERSED when the row is the cancellation (0 otherwise).
    cancellation_units: int = 0
    #: Units reversed AGAINST this row when it is the original sale (0 otherwise).
    reversal_units: int = 0
    second_sale: bool = False
    #: "zoned", "wall_clock" (parsed but no zone was declared) or "missing".
    zone_basis: str = "missing"
    #: "named", "blank" (the column is mapped but the cell is empty) or "not_mapped".
    role_basis: str = "not_mapped"
    lifecycle: str = "observed"

    @property
    def amounts_usable(self) -> bool:
        return self.finances

    @property
    def purpose(self) -> str:
        return "trace" if self.disposition in {ELIGIBLE, LATE, CANCELLATION} else "trace_only"

    @property
    def stored_disposition(self) -> str:
        """The four-value projection case_events can store (schema 015)."""
        return STORED_DISPOSITION[self.disposition]

    @property
    def row_locator(self) -> str:
        return (
            f"line {self.line}"
            if (self.end_line or self.line) <= self.line
            else f"lines {self.line}-{self.end_line}"
        )

    def normalised(self) -> dict[str, object]:
        return {
            "quantity": self.quantity,
            "unit_price_minor": self.price_minor,
            "recorded_at": self.timestamp.isoformat() if self.timestamp else None,
            "activity": self.activity,
            "role": self.role,
            "parent_key": self.parent_key,
            "item_key": self.item_key,
            "grain_key": self.grain_key,
            "objects": [{"object_type": kind, "object_key": key} for kind, key in self.event_objects],
        }


def _decimal(value: str, kind: str) -> tuple[Decimal | None, str | None]:
    """A finite, in-bounds-to-compute decimal, or a named reason. Never raises.

    ASCII digits only (Python's Decimal also accepts 1_0 and non-ASCII digits),
    no Infinity/NaN/sNaN, and a magnitude check before any arithmetic so 1e400
    or 1e999999999 is a reason rather than a giant integer or an overflow.
    """
    if value.lstrip("+-").lower() in _NON_FINITE:
        return None, f"non_finite_{kind}"
    if len(value) > MAX_NUMBER_CHARS or not _NUMBER.match(value):
        return None, f"bad_{kind}"
    try:
        amount = Decimal(value)
    except (InvalidOperation, ValueError):  # pragma: no cover - the pattern guards this
        return None, f"bad_{kind}"
    if not amount.is_finite():  # pragma: no cover - the pattern guards this
        return None, f"non_finite_{kind}"
    if amount != 0 and amount.adjusted() > _MAX_ADJUSTED:
        return None, f"{kind}_out_of_range"
    return amount, None


def _whole(value: str) -> tuple[int | None, str | None]:
    """An exact whole number within +/-MAX_QUANTITY, or a named reason. Never truncates."""
    amount, reason = _decimal(value, "quantity")
    if reason:
        return None, reason
    try:
        with localcontext() as context:
            context.prec = 100
            if amount != amount.to_integral_value():
                return None, "fractional_quantity"
            whole = int(amount)
    except ArithmeticError:  # pragma: no cover - bounded above
        return None, "bad_quantity"
    if abs(whole) > MAX_QUANTITY:
        return None, "quantity_out_of_range"
    return whole, None


def _minor_units(value: str, exponent: int = LEGACY_PRICE_EXPONENT) -> tuple[int | None, str | None]:
    """An exact amount in the currency's minor units within +/-MAX_MINOR_UNITS, or a named reason. Never rounds."""
    amount, reason = _decimal(value, "price")
    if reason:
        return None, reason
    # Decimal("1e-2000000") is a valid decimal whose product underflows to 0
    # under the context's exponent floor, which would read as an exact 0.00.
    # Any nonzero amount whose last significant digit is below the cent is
    # fractional, however far below (trailing zeros such as "10.0000" are not).
    if amount != 0:
        sign, digits, exp = amount.as_tuple()
        trailing = len(digits) - len(("".join(map(str, digits))).rstrip("0"))
        if isinstance(exp, int) and exp + trailing < -exponent:
            return None, "fractional_price"
    try:
        # The ambient context rounds at 28 digits, which would let
        # 10.00000000000000000000000000001 pass as exactly 10.00.
        with localcontext() as context:
            context.prec = 100
            context.traps[Underflow] = True
            scaled = amount * 10**exponent
            if scaled != scaled.to_integral_value():
                return None, "fractional_price"
            minor = int(scaled)
    except ArithmeticError:  # pragma: no cover - bounded above
        return None, "bad_price"
    if abs(minor) > MAX_MINOR_UNITS:
        return None, "price_out_of_range"
    return minor, None


def lifecycle_of(activity: str) -> str:
    """The lifecycle word a row's activity names, or "observed"."""
    lowered = (activity or "").strip().lower()
    if lowered in {"start", "started", "open", "opened", "created"}:
        return "start"
    if lowered in {"complete", "completed", "close", "closed", "done", "delivered", "release", "released"}:
        return "complete"
    if lowered in {"cancel", "cancelled", "canceled", "return", "returned", "refund", "refunded"}:
        return "cancel"
    return "observed"


def _objects_of(row: dict[str, str], mapping: Mapping) -> tuple[tuple[str, str], ...]:
    """The declared object links one row names, in mapping order."""
    found: list[tuple[str, str]] = []
    for column, kind in mapping.object_keys:
        value = (row.get(column) or "").strip()
        if value:
            found.append((kind, value))
    return tuple(found)


def parse_rows(
    header: list[str],
    rows: list,
    mapping: Mapping,
    *,
    file_digest: str | None = None,
    source_version: int = 1,
    capacity=None,
    price_exponent: int | None = None,
) -> list[ParsedRow]:
    """Parse once; every consumer reads this list rather than re-reading the file."""
    check_mapping(header, mapping, iso=price_exponent is None)
    from . import capacity as capacity_module

    tracker = capacity or capacity_module.CapacityTracker(len(header), file_digest=file_digest)
    if tracker.file_digest is None:
        tracker.file_digest = file_digest
    if price_exponent is None:
        price_exponent = default_price_exponent(mapping.currency)
    mapping_version = mapping.version()
    observation_columns = [
        column
        for column in (mapping.quantity, mapping.unit_price, mapping.activity, mapping.timestamp)
        if column
    ]
    provisionals: list[dict] = []
    for record in rows:
        line, row, end_line, ordinal = record.line, record.row, record.end_line, record.record
        reasons: list[str] = []
        if record.width > len(header):
            reasons.append("extra_columns")
        elif record.width < len(header):
            reasons.append("missing_columns")
        key = (row.get(mapping.case_key) or "").strip() or None

        quantity: int | None = None
        if mapping.quantity:
            quantity, reason = _whole((row.get(mapping.quantity) or "").strip())
            if reason:
                reasons.append(reason)

        price: int | None = None
        if mapping.unit_price:
            price, reason = _minor_units((row.get(mapping.unit_price) or "").strip(), price_exponent)
            if reason:
                reasons.append(reason)
            elif price is not None and price < 0:
                # R5-5 (sign policy): a negative QUANTITY is a cancellation, which is
                # a stated event. A negative PRICE has no such meaning here and, with
                # a negative quantity, would turn a cancellation into a positive
                # amount; it is quarantined by name rather than summed.
                reasons.append("negative_price")

        timestamp: datetime | None = None
        if mapping.timestamp:
            raw_time = (row.get(mapping.timestamp) or "").strip()
            if raw_time:
                try:
                    timestamp = _parse_time(raw_time, mapping)
                except (MappingProblem, ValueError):
                    reasons.append("bad_timestamp")
            else:
                # A missing timestamp is unknown ordering, not a bad row: the
                # handbook asks the trace to state the uncertainty.
                reasons.append("missing_timestamp")

        activity = (row.get(mapping.activity) or "").strip() if mapping.activity else ""
        role = (row.get(mapping.role) or "").strip() if mapping.role else ""
        parent_key = (row.get(mapping.parent_key) or "").strip() if mapping.parent_key else ""
        item = (row.get(mapping.item_key) or "").strip() if mapping.item_key else ""
        grain = (row.get(mapping.effective_grain) or "").strip() if mapping.effective_grain else ""
        objects = _objects_of(row, mapping)
        if not item and objects:
            item = objects[0][1]

        if (
            quantity is not None
            and price is not None
            and abs(quantity * price) > MAX_MINOR_UNITS
        ):
            reasons.append("value_out_of_range")

        problems = [reason for reason in reasons if reason in QUARANTINE_REASONS]
        ragged = "extra_columns" in problems or "missing_columns" in problems
        supplied = any((row.get(column) or "").strip() for column in observation_columns)
        if ragged:
            # A ragged record may have lost or shifted its key, so it is
            # quarantined for that before it is called "no case key".
            disposition = QUARANTINED
        elif not key:
            disposition = EXCLUDED
        elif observation_columns and not supplied:
            # A key with nothing observable beside it is UNKNOWN, not "bad":
            # an empty quantity cell is not a malformed quantity, and guessing a
            # zero would invent an observation the file never recorded. The row
            # is kept for the trace reader and makes no event (DATA-1).
            disposition = UNKNOWN
        elif problems:
            disposition = QUARANTINED
        elif quantity is not None and quantity < 0:
            disposition = CANCELLATION
        else:
            disposition = ELIGIBLE
        zone_basis = (
            "missing"
            if timestamp is None
            else ("zoned" if timestamp.tzinfo is not None else "wall_clock")
        )
        provisionals.append(
            {
                "ordinal": ordinal,
                "line": line,
                "end_line": end_line,
                "key": key,
                "raw": row,
                "quantity": quantity,
                "price_minor": price,
                "timestamp": timestamp,
                "activity": activity or None,
                "role": role or None,
                "parent_key": parent_key or None,
                "item_key": item or None,
                "grain_key": grain or None,
                "objects": objects,
                "event_objects": objects,
                "reasons": reasons,
                "problems": problems,
                "disposition": disposition,
                "duplicate_of": None,
                "cancellation_status": None,
                "cancellation_of": None,
                "cancellation_of_case": None,
                "cancellation_units": 0,
                "reversal_units": 0,
                "second_sale": False,
                "zone_basis": zone_basis,
                "role_basis": (
                    "not_mapped" if mapping.role is None else ("named" if role else "blank")
                ),
                "lifecycle": lifecycle_of(activity),
            }
        )
        tracker.add(provisionals[-1])

    # ---------------------------------------------------------------- duplicates
    # An exact repetition of every cell is the same observation. At a declared
    # shared-event grain, rows that repeat the grain, activity, timestamp and
    # amounts are also one event: the repeated row's object identifiers are
    # merged into the first event, so one shipment names two orders and its
    # handling cost is counted once.
    seen_exact: dict[tuple, int] = {}
    seen_grain: dict[tuple, int] = {}
    by_ordinal = {item["ordinal"]: item for item in provisionals}
    for item in provisionals:
        if item["disposition"] not in {ELIGIBLE, CANCELLATION}:
            continue
        signature = tuple((item["raw"].get(column) or "") for column in header)
        if signature in seen_exact:
            first = by_ordinal[seen_exact[signature]]
            item["disposition"] = DUPLICATE
            item["duplicate_of"] = first["ordinal"]
            item["reasons"] = [*item["reasons"], "duplicate"]
            continue
        seen_exact[signature] = item["ordinal"]
        if mapping.grain and item["grain_key"]:
            grain_signature = (
                item["grain_key"],
                item["activity"],
                (item["raw"].get(mapping.timestamp) or "").strip() if mapping.timestamp else "",
                item["quantity"],
                item["price_minor"],
                item["role"],
            )
            if grain_signature in seen_grain:
                first = by_ordinal[seen_grain[grain_signature]]
                item["disposition"] = DUPLICATE
                item["duplicate_of"] = first["ordinal"]
                item["reasons"] = [*item["reasons"], "grain_duplicate"]
                merged = list(first["event_objects"])
                for link in item["objects"]:
                    if link not in merged:
                        merged.append(link)
                first["event_objects"] = tuple(merged)
                continue
            seen_grain[grain_signature] = item["ordinal"]

    # ----------------------------------------------------------------- ambiguity
    # The same item, at the same recorded instant, with two different amounts is
    # a contradiction: neither amount can be chosen silently.
    if mapping.activity:
        groups: dict[tuple, list[dict]] = {}
        for item in provisionals:
            if item["disposition"] != ELIGIBLE or item["timestamp"] is None:
                continue
            if not item["item_key"]:
                continue
            groups.setdefault(
                (
                    item["key"],
                    item["activity"],
                    item["timestamp"],
                    item["item_key"],
                    item["role"],
                ),
                [],
            ).append(item)
        for entries in groups.values():
            if len(entries) < 2:
                continue
            amounts = {(entry["quantity"], entry["price_minor"]) for entry in entries}
            if len(amounts) < 2:
                # Same amounts: repeated observations, not a contradiction.
                continue
            for entry in entries:
                entry["disposition"] = AMBIGUOUS
                entry["reasons"] = [*entry["reasons"], "contradictory_amounts"]

    # --------------------------------------------------------------- cancellations
    # A negative quantity is a cancellation; it links to the original item when
    # the same stable item, the same unit price and enough positive units were
    # recorded earlier in the file. A later positive row is a SECOND SALE the
    # cancellation cannot be netted against; nothing found is unresolved.
    reversed_units: dict[int, int] = {}
    marked_second_sale: set[int] = set()
    positives = [
        item
        for item in provisionals
        if item["disposition"] in {ELIGIBLE}
        and item["quantity"] is not None
        and item["quantity"] > 0
        and item["item_key"]
        and item["price_minor"] is not None
    ]

    def available_units(candidate) -> int:
        """Units of this sale no earlier cancellation has netted out yet.

        A sale's original quantity is not its available quantity: two
        cancellations can reverse the same sale, and a fully reversed sale cannot
        absorb a third. Choosing by quantity alone selected an already-exhausted
        sale and marked a resolvable cancellation unresolved, excluding it from
        the cohort's money.
        """
        return candidate["quantity"] - reversed_units.get(candidate["ordinal"], 0)

    for item in provisionals:
        if item["disposition"] != CANCELLATION:
            continue
        units = abs(item["quantity"] or 0)
        if not item["item_key"] or item["price_minor"] is None or units == 0:
            item["cancellation_status"] = "unresolved"
            continue
        candidates = [
            candidate
            for candidate in positives
            if candidate["item_key"] == item["item_key"]
            and candidate["price_minor"] == item["price_minor"]
            and available_units(candidate) >= units
        ]
        # Prefer a sale whose remaining units are exactly this cancellation; the
        # lists keep file/time order, so allocation is first-in-first-served.
        exact = [candidate for candidate in candidates if available_units(candidate) == units]
        pool = exact or candidates
        if not pool:
            item["cancellation_status"] = "unresolved"
            continue
        earlier = [
            candidate
            for candidate in pool
            if item["timestamp"] is not None
            and candidate["timestamp"] is not None
            and candidate["timestamp"] <= item["timestamp"]
        ]
        if earlier:
            original = earlier[0]
            already_reversed = reversed_units.get(original["ordinal"], 0)
            available = max(0, original["quantity"] - already_reversed)
            if available == 0:
                # Every unit of the earlier sale is already reversed; this row
                # reverses nothing, so it is unresolved rather than netted twice.
                item["cancellation_status"] = "unresolved"
                item["reasons"] = [*item["reasons"], "original_fully_reversed"]
                continue
            item["cancellation_status"] = "reversal"
            item["cancellation_of"] = original["ordinal"]
            item["cancellation_of_case"] = original["key"]
            # DATA-1: the units THIS row reverses (netted from the cohort), kept
            # apart from the units other rows reversed against the same sale. The
            # sale keeps whatever remains; only a fully reversed sale nets to zero.
            item["cancellation_units"] = min(units, available)
            reversed_units[original["ordinal"]] = already_reversed + item["cancellation_units"]
            continue
        later = [
            candidate
            for candidate in pool
            if item["timestamp"] is not None
            and candidate["timestamp"] is not None
            and candidate["timestamp"] > item["timestamp"]
        ]
        if later:
            # The sale this cancellation would reverse came after it: the later
            # positive row is a second sale, and the cancellation stays gross.
            item["cancellation_status"] = "second_sale"
            item["cancellation_of"] = later[0]["ordinal"]
            item["cancellation_of_case"] = later[0]["key"]
            marked_second_sale.add(later[0]["ordinal"])
            continue
        # A candidate exists but the file cannot order the two rows.
        item["cancellation_status"] = "unresolved"
        item["reasons"] = [*item["reasons"], "order_unknown"]

    # ---------------------------------------------------------------------- late
    terminal: dict[str, datetime] = {}
    for item in provisionals:
        if (
            item["key"]
            and item["timestamp"] is not None
            and item["lifecycle"] in TERMINAL
            and item["disposition"] in {ELIGIBLE, LATE}
        ):
            current = terminal.get(item["key"])
            if current is None or item["timestamp"] < current:
                terminal[item["key"]] = item["timestamp"]
    for item in provisionals:
        if item["disposition"] != ELIGIBLE or item["timestamp"] is None:
            continue
        closed = terminal.get(item["key"])
        if closed is not None and item["timestamp"] > closed:
            item["disposition"] = LATE
            item["reasons"] = [*item["reasons"], "after_terminal"]

    parsed: list[ParsedRow] = []
    for item in provisionals:
        disposition = item["disposition"]
        parsed.append(
            ParsedRow(
                ordinal=item["ordinal"],
                line=item["line"],
                key=item["key"],
                raw=item["raw"],
                quantity=item["quantity"],
                price_minor=item["price_minor"],
                timestamp=item["timestamp"],
                activity=item["activity"],
                role=item["role"],
                parent_key=item["parent_key"],
                disposition=disposition,
                reasons=tuple(item["reasons"]),
                end_line=item["end_line"],
                finances=disposition in {ELIGIBLE, LATE},
                chronology=item["zone_basis"] == "zoned",
                role_named=bool(item["role"]),
                source_version=source_version,
                source_digest=file_digest,
                mapping_version=mapping_version,
                currency=mapping.currency,
                locale=mapping.locale,
                time_zone=mapping.time_zone,
                item_key=item["item_key"],
                objects=tuple(item["objects"]),
                grain_key=item["grain_key"],
                event_objects=tuple(item["event_objects"]),
                duplicate_of=item["duplicate_of"],
                cancellation_status=item["cancellation_status"],
                cancellation_of=item["cancellation_of"],
                cancellation_of_case=item["cancellation_of_case"],
                cancellation_units=item["cancellation_units"],
                reversal_units=reversed_units.get(item["ordinal"], 0),
                second_sale=item["ordinal"] in marked_second_sale,
                zone_basis=item["zone_basis"],
                role_basis=item["role_basis"],
                lifecycle=item["lifecycle"],
            )
        )
    return parsed


def dispositions(parsed: list[ParsedRow]) -> dict[str, int]:
    """Exactly one disposition per record, and the counts must add up."""
    counts = {name: 0 for name in DISPOSITIONS}
    for item in parsed:
        counts[item.disposition] += 1
    counts["records"] = len(parsed)
    return counts


def row_fact(item: ParsedRow) -> dict:
    """The one row representation a preview, row reader and receipt all return."""
    return {
        "ordinal": item.ordinal,
        "line_start": item.line,
        "line_end": item.end_line or item.line,
        "locator": item.row_locator,
        "case_key": item.key,
        "raw": dict(item.raw),
        "normalized": item.normalised(),
        "disposition": item.disposition,
        "stored_disposition": item.stored_disposition,
        "purpose": item.purpose,
        "reasons": list(item.reasons),
        "uses": {
            "finances": item.finances,
            "chronology": item.chronology,
            "role": item.role_named,
        },
        "bases": {
            "zone": item.zone_basis,
            "role": item.role_basis,
        },
        "duplicate_of": item.duplicate_of,
        "cancellation": (
            {
                "status": item.cancellation_status,
                "of_ordinal": item.cancellation_of,
                "of_case": item.cancellation_of_case,
                # The units this cancellation removed from the cohort.
                "units": item.cancellation_units,
            }
            if item.disposition == CANCELLATION
            else None
        ),
        # Units an earlier cancellation reversed against this row (0 otherwise),
        # so a partly refunded sale is visible in the row reader too.
        "reversed_units": item.reversal_units,
        "second_sale": item.second_sale,
        "source": {
            "version": item.source_version,
            "digest": item.source_digest,
            "mapping_version": item.mapping_version,
            "currency": item.currency,
            "locale": item.locale,
            "time_zone": item.time_zone,
        },
    }


__all__ = [
    "AMBIGUOUS",
    "CANCELLATION",
    "DISPOSITIONS",
    "DUPLICATE",
    "ELIGIBLE",
    "EXCLUDED",
    "LATE",
    "ParsedRow",
    "QUARANTINED",
    "STORED_DISPOSITION",
    "UNKNOWN",
    "dispositions",
    "lifecycle_of",
    "parse_rows",
    "row_fact",
]
