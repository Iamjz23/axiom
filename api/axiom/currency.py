"""The one ISO 4217 minor-unit exponent table the server uses (ledger, engagements, imports).

web/src/domain/format.ts carries a copy; tests/ fixture web/src/domain/currencyExponents.json is
exported from this table and asserted in vitest, so the two cannot drift.
"""

_ZERO_DECIMAL = {
    "BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND",
    "VUV", "XAF", "XOF", "XPF",
}
_FOUR_DECIMAL = {"CLF", "UYW"}  # UYW (unidad previsional) is 4 in ISO 4217
_THREE_DECIMAL = {"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"}
_TWO_DECIMAL = set(
    "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD "
    "CAD CDF CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD "
    "GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD "
    "MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP "
    "PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS "
    "TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VES WST XCD YER ZAR ZMW ZWL ZWG XCG".split()
)


def currency_exponent(code: str | None) -> int | None:
    """The decimal places of a currency's major unit, or None for a code that is not ISO 4217."""
    if code in _ZERO_DECIMAL:
        return 0
    if code in _FOUR_DECIMAL:
        return 4
    if code in _THREE_DECIMAL:
        return 3
    if code in _TWO_DECIMAL:
        return 2
    return None


def exponent_table() -> dict[str, int]:
    return {code: int(currency_exponent(code)) for code in sorted(_ZERO_DECIMAL | _FOUR_DECIMAL | _THREE_DECIMAL | _TWO_DECIMAL)}
