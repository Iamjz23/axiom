# Schema-13 saved project with an ambiguous legacy fee (release fixture 1)

This directory is the first of the three release fixtures the handbook asks for
(ch.8 "Test ladder and acceptance evidence", drift D-74):

> a saved schema-13 project with an ambiguous legacy null variable fee and a
> restricted evidence chain. Require the migration to retain the ambiguity. Add
> new-format variants for explicitly unknown, excluded and known-zero fees and
> round-trip each.

## What is here

| File | What it is |
|---|---|
| `graph.v1.json` | the board the pre-M1.1 client wrote, graph schema 1 |
| `project.sql` | the rest of the saved notebook at schema 13 (blueprint, baseline branch, two source versions, two reviewed dependency links), with the graph embedded verbatim |
| `manifest.json` | schema, derivation, table counts and the sha256 of both inputs |
| `expected.json` | the facts that must still hold after the upgrade; a change here is a release decision |
| `build.py` | regenerates `project.sql` and `manifest.json` from the two inputs |

Nothing binary is committed. A frozen `.db` file would be a file nobody can read
in review, and it would stop exercising the migration chain it is meant to test.
The test builds the schema-13 starting point with the shipped baseline plus
migrations 002-013, loads this seed, and then lets the product upgrade it.

## The ambiguity

`econ-renewal` stores:

~~~json
"variableCentsPerUnit": null
~~~

and **no `variableBasis` key at all**. That is the record the old serializer wrote
when a per-unit cost had never been stated: it is not "excluded", not "unknown"
and not zero. The release requirement is that every migration leaves those bytes
alone, so the record still reads as `legacy_unspecified` and contribution and
break-even stay withheld until someone declares the intent.

## The restricted evidence chain

`src-private-memo` is a private source and `dep-renewal-fee` attaches the
economics field `variableCentsPerUnit` to it with `permission = private`.
`src-shareable-policy` is shareable and `dep-renewal-fixed` is a shareable
link, so the same notebook carries one blocked link and one clear link: the
withholding is caused by the restricted chain, not by "any dependency blocks".
The envelope for this project must report `restricted: true`, withhold every
quantity fact, permit only `ev-policy` and name `ev-margin`'s card as withheld.

## Provenance, licence and geography

* **Synthetic.** Every name, amount, date and sentence was written for this test
  suite. No ledger, supplier, employer or customer was inspected. The private
  source originals are deliberately **not** in this repository.
* **Licence:** the repository's licence; the fixture is test data, not a
  third-party work.
* **Geography:** none. The only locale-shaped field is the currency (CAD) on the
  economics card.

## Rebuild and verify

~~~bash
api/.venv/Scripts/python.exe fixtures/release/schema13-ambiguous/build.py
api/.venv/Scripts/python.exe -m pytest api/tests/test_release_fixtures.py -q
~~~

The builder re-validates `graph.v1.json` with `axiom.graph.load_graph` before it
writes, so the fixture cannot drift into a board the API would refuse.
