# EGM loop over W9 — round 3 resolution (Elephant)

Bug axis (`egm-loop-w9-r3-bug.md`): 0 Blocker, 1 Major, 2 Nit. Not clean. All fixed in W9-R3.

| Finding | Decision |
|---|---|
| 1 lower-case currency: preview records exponent 2 while rows scale by the code's exponent | FIX — normalise the currency code to upper case once at mapping time; preview and commit call `default_price_exponent`; a non-ISO code is refused |
| 2 observed_at: basic-format strings → IntegrityError / wrong refusal; not exposed | FIX — parse and normalise to an extended ISO instant, compare as dates, refuse unparseable with 422, expose in the assessment view |
| 3 future observed_at accepted silently | FIX — refuse a future observed_at |
