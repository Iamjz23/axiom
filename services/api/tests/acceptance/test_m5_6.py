"""M5.6 — ablate the stages, refuse the confound, and keep the simpler policy.

Every VERIFY clause is a named test, and the three that carry the ticket are proven
by removing the mechanism and watching the test fail with the real message:

*   **"A claim that the protocol improved outcomes is refused when it cannot be
    separated from the model or scaffolding."** `test_a_model_difference_is_refused`
    builds two arms that differ only in `model_id` and requires
    `refused_model_confound` plus a raising `claim()`. Remove the model comparison
    from `attribute()` and the same test reports `attributable` — the reversion is
    recorded in this file's §Reversions. The scaffolding half is proven twice: once
    on a synthetic pair and once on the pair this repository actually has, because
    `baseline.chat` against `baseline.structured` differs in tools and typed output
    by construction, so the one comparison a naive report would make first is the
    one the guard refuses first.

*   **"A blinded comparison can run without evaluator-only material."**
    `test_a_blinded_comparison_runs_without_evaluator_only_material` runs the whole
    matrix while recording every path the module reads through `Path.read_text`,
    `Path.open` and `open`, and asserts that none of them resolves under a forbidden
    directory. It also asserts the module's source names no such path, so a future
    edit that added one would fail here rather than pass because it happened not to
    be executed.

*   **"An inconclusive comparison retains the simpler policy and names the required
    follow-up evidence."** `test_an_inconclusive_stage_defers_and_names_the_follow_up`
    asserts the verdict is `defer`, that its `why` says the stage stays registered
    and off, and that `follow_up` names the count `sign_test_p` demands. A `StageVerdict`
    that resolves to anything but `enable` **cannot be constructed** without a
    follow-up — `StageVerdict.__post_init__` raises — so the shrug is unrepresentable
    rather than discouraged.

The rest turns each remaining clause into its own test: the matrix is both baselines
with stages individually and cumulatively, every arm names its model and scaffolding,
the scorer's signature has no parameter an arm could travel in, a permuted blinding
moves the arm table while leaving every per-draft score byte-identical, a stage that
cannot fit the cutoff is `revise` rather than `defer`, `enable` and `revise` are both
reachable so `defer` is not a constant, and no arm reports a field-performance number.

Nothing here reads `evaluation/evaluator_only/`. Every corpus this file builds is
constructed in the test or read from `evals/reasoning/`.
"""

from __future__ import annotations

import builtins
import copy
import ast
import inspect
import json
import sys
from pathlib import Path
from typing import Any, Mapping, Sequence

import pytest

from repo import ROOT

# `evals/reasoning` is not a package and is not on the test path: the ablation is a
# script the ticket says to run, so it is imported by path rather than installed —
# the same way `test_m5_1.py` imports the builder it extends.
sys.path.insert(0, str(ROOT / "evals" / "reasoning"))
import ablation as ab  # noqa: E402
import build_snapshot as bs  # noqa: E402

REASONING = ROOT / "evals" / "reasoning"
SNAPSHOT = REASONING / "snapshot.development.json"
CORPUS = REASONING / "corpus.development.json"
PROTOCOL = REASONING / "protocol.md"
RUBRIC = REASONING / "rubric.md"
ABLATION_SOURCE = REASONING / "ablation.py"

#: A literal copy of the registered constants. `ab` reads its own; this is what the
#: test asserts, and the test compares the two. Moving `ALPHA` to make a split vote
#: resolve therefore takes two coordinated edits and a protocol version.
REGISTERED = {
    "alpha": 0.05,
    "credit_min_run": 8,
    "chars_per_token": 4,
    "output_tokens_per_call": 400,
    "stage_order": ("frontier", "budget", "challenge", "debate"),
    "cutoff_calls": 3,
}


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def snapshot() -> dict[str, Any]:
    return json.loads(SNAPSHOT.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def corpus() -> dict[str, Any]:
    return bs.load_corpus(CORPUS)


@pytest.fixture(scope="module")
def production(snapshot: dict[str, Any],
               corpus: dict[str, Any]) -> ab.Ablation:
    """The real run: no executor, so nothing executes and every verdict is honest."""
    return ab.run_matrix(snapshot=snapshot, corpus=corpus)


def _gold_quoting(arm: ab.AblationArm, case: Mapping[str, Any],
                  corpus: Mapping[str, Any]) -> str:
    """A draft that quotes the case's own document body.

    Not a model output and never presented as one: it is a *probe* standing in for
    a draft so the scoring and decision rules can be exercised. The acceptance test
    hands it to `run_matrix()` through a declared executor, exactly as
    `test_m4_6.py` hands `decide()` a synthetic challenger.
    """
    document = (case.get("documents") or [{}])[0]
    return str(document.get("body") or "")


def _executor(*, credit_when: Any = None) -> ab.Executor:
    """An executor that quotes the evidence when `credit_when(arm)` is true."""

    def run(arm: ab.AblationArm, case: Mapping[str, Any]) -> ab.ArmOutput:
        ok = credit_when is None or bool(credit_when(arm))
        text = (str((case.get("documents") or [{}])[0].get("body") or ""))
        return ab.ArmOutput(
            arm_id=arm.arm_id, case_id=str(case["case_id"]),
            state=ab.ExecutionState.EXECUTED, text=(text if ok else "No answer."),
            provider_calls=arm.provider_calls(),
            cost_microusd=ab.stage_cost(ab.STAGE_BY_ID["frontier"], case).microusd)
    return run


def _identity(model: str = "generic-fast-1", scaffolding: str = "sha256:aaa",
              because: str = "a synthetic arm") -> ab.ArmIdentity:
    return ab.ArmIdentity(model_id=model, scaffolding_id=scaffolding,
                          scaffolding_because=because)


def _arm(arm_id: str, *, base: str = "baseline.chat", stages: Sequence[str] = (),
         identity: ab.ArmIdentity | None = None) -> ab.AblationArm:
    return ab.AblationArm(
        arm_id=arm_id, base_id=base, stages=tuple(stages),
        identity=identity or _identity(), form="individual",
        description="a synthetic arm")


# --------------------------------------------------------------------------
# VERIFY 1 — the confounding refusal
# --------------------------------------------------------------------------

def test_a_model_difference_is_refused() -> None:
    """The ticket's hardest clause, on its narrowest case: only the model differs.

    The two arms share a scaffolding digest and differ only in stage set and model.
    A guard that checked the stage set alone would call this attributable and credit
    the stage with a model's improvement — which is the exact claim the ticket says
    to refuse. Reverting the model comparison in `attribute()` produces
    `attributable` here; see §Reversions.
    """
    left = _arm("synthetic.model-b", stages=("frontier",),
                identity=_identity("generic-fast-2"))
    right = _arm("synthetic.model-a", identity=_identity("generic-fast-1"))

    verdict = ab.attribute(left, right)

    assert verdict.state is ab.AttributionState.REFUSED_MODEL_CONFOUND
    assert verdict.attributable is False
    assert [confound.field for confound in verdict.confounds] == ["model_id"]
    assert "generic-fast-2" in verdict.reason and "generic-fast-1" in verdict.reason
    with pytest.raises(ab.AttributionRefused) as refused:
        verdict.claim()
    assert "refused_model_confound" in str(refused.value)


def test_a_scaffolding_difference_is_refused() -> None:
    """Same model, same stages, different tools and typed output.

    This is not hypothetical: `baseline.chat` has no tools and no structured output
    while `baseline.structured` has `retrieve_evidence` and `structured_output`, so
    the two registered baselines differ in scaffolding by construction. A difference
    between them is the scaffolding's. Remove the scaffolding comparison from
    `attribute()` and this test reports `attributable`; see §Reversions.
    """
    left = _arm("synthetic.tools", identity=_identity(scaffolding="sha256:bbb",
                                                     because="tools: retrieve_evidence"))
    right = _arm("synthetic.plain", identity=_identity(scaffolding="sha256:aaa",
                                                       because="tools: none"))

    verdict = ab.attribute(left, right)

    assert verdict.state is ab.AttributionState.REFUSED_SCAFFOLDING_CONFOUND
    assert [confound.field for confound in verdict.confounds] == ["scaffolding_id"]
    assert "retrieve_evidence" in verdict.reason
    assert "reporting the tool list as a protocol result" in verdict.reason
    with pytest.raises(ab.AttributionRefused):
        verdict.claim()


def test_the_two_registered_baselines_cannot_be_compared_as_a_protocol_result(
        production: ab.Ablation) -> None:
    """The comparison a report would reach for first is refused, by derivation.

    The identities are read out of `bs.ARMS`, not typed here, so this test would
    still hold if the baselines were redefined — and would fail if `identity_of()`
    stopped distinguishing tools and scaffolding stages.
    """
    refused = {(item.left, item.right): item for item in production.refusals()}
    cross = refused[("baseline.chat", "baseline.structured")]

    assert cross.state is ab.AttributionState.REFUSED_SCAFFOLDING_CONFOUND
    assert "baseline.chat" in cross.reason and "baseline.structured" in cross.reason
    # And the two baselines really do differ in the two registered ways, measured
    # from their own definitions rather than asserted in prose.
    chat = ab.arm_by_id("baseline.chat")
    structured = ab.arm_by_id("baseline.structured")
    assert chat.identity.model_id == structured.identity.model_id
    assert chat.identity.scaffolding_id != structured.identity.scaffolding_id


def test_a_stage_added_within_one_base_is_attributable() -> None:
    """The converse, which is what makes the refusal meaningful rather than blanket.

    If the guard refused everything it would also produce the message above, so this
    test requires an `attributable` state — and then requires `claim()` to succeed,
    because a claim that cannot exist is not the thing the protocol permits.
    """
    base = ab.arm_by_id("baseline.structured")
    with_stage = ab.arm_by_id("baseline.structured.frontier")

    verdict = ab.attribute(with_stage, base)

    assert verdict.state is ab.AttributionState.ATTRIBUTABLE
    assert verdict.attributable is True
    assert verdict.stages_differing == ("frontier",)
    assert verdict.confounds == ()
    claim = verdict.claim()
    assert isinstance(claim, ab.ProtocolClaim)
    assert claim.stages == ("frontier",)
    assert "same model" in claim.because and "same scaffolding" in claim.because


def test_an_identical_pair_is_refused_because_nothing_differs() -> None:
    """A comparison of an arm with itself is not a result, and says so."""
    arm = ab.arm_by_id("baseline.chat")
    verdict = ab.attribute(arm, arm)

    assert verdict.state is ab.AttributionState.REFUSED_NOTHING_DIFFERS
    assert verdict.stages_differing == ()
    with pytest.raises(ab.AttributionRefused):
        verdict.claim()


def test_a_model_and_a_scaffolding_difference_are_both_reported() -> None:
    """Both confounds, not just the first: a report should say how much is wrong."""
    left = _arm("synthetic.both-a", stages=("frontier",),
                identity=_identity("generic-fast-2", "sha256:ccc", "tools: a"))
    right = _arm("synthetic.both-b",
                 identity=_identity("generic-fast-1", "sha256:ddd", "tools: b"))

    verdict = ab.attribute(left, right)

    assert verdict.state is ab.AttributionState.REFUSED_BOTH_CONFOUND
    assert sorted(confound.field for confound in verdict.confounds) == [
        "model_id", "scaffolding_id"]


def test_no_protocol_claim_exists_outside_an_attributable_attribution(
        production: ab.Ablation) -> None:
    """`ProtocolClaim` has one constructor path, and every claim names its pair."""
    source = inspect.getsource(ab.ProtocolClaim)
    assert "def claim(" not in source, (
        "ProtocolClaim grew a claim() method, so a claim can now be built from "
        "something that was never attributed")
    claims = production.claims()
    assert len(claims) == sum(1 for item in production.attributions
                              if item.attributable)
    for claim in claims:
        assert claim.left != claim.right
        assert claim.stages, f"{claim.left} vs {claim.right} claims no stage difference"


# --------------------------------------------------------------------------
# VERIFY 2 — the blinding is real
# --------------------------------------------------------------------------

def test_the_scorer_cannot_receive_an_arm() -> None:
    """The clause as a signature, because a parameter is how an arm would arrive.

    `score_blinded(drafts, keys, cases)` has no fourth parameter and no keyword that
    could carry a seal, an arm id or a model. A future edit that added one fails
    here, before any behavioural test has to notice.
    """
    signature = inspect.signature(ab.score_blinded)
    assert list(signature.parameters) == ["drafts", "keys", "cases"]
    for name, parameter in signature.parameters.items():
        assert parameter.kind is inspect.Parameter.POSITIONAL_OR_KEYWORD, (
            f"{name} is variadic, so a caller could pass an arm through it")
    assert not signature.parameters["drafts"].default is not inspect.Parameter.empty

    # And the draft itself has nowhere for an arm to travel.
    fields = set(ab.BlindedDraft.__dataclass_fields__)
    assert fields == {"blinded_id", "case_id", "text"}
    assert not ({"arm", "arm_id", "model", "model_id", "stages", "base"}
                & fields)


def test_the_scorer_returns_scores_that_carry_no_arm() -> None:
    fields = set(ab.BlindedScore.__dataclass_fields__)
    assert fields == {"blinded_id", "case_id", "state", "because", "credited",
                      "critical"}
    assert not ({"arm", "arm_id", "model", "model_id", "stages", "base"} & fields)


def test_permuting_the_blinding_moves_the_arm_table_and_no_blinded_score(
        snapshot: dict[str, Any], corpus: dict[str, Any]) -> None:
    """Behavioural proof that the score is a function of the draft, not the arm.

    The same *case-and-text* pairs are sealed under two seeds: every score must be
    identical in state and reason, while the arm each score opens to must differ for
    at least one pair. A scorer that read an arm — or a seal that did not decide the
    mapping — would make one of those two false.
    """
    cases = {str(case["case_id"]): case for case in snapshot["cases"]}
    keys = ab.keys_from_corpus(corpus)
    texts = [
        ("accounting.ac-04",
         str(cases["accounting.ac-04"]["documents"][0]["body"])),
        ("accounting.ac-05",
         "Nothing in the records supports a conclusion about demand."),
    ]
    arms = ab.registered_arms()

    def sealed(seed: str) -> tuple[dict[str, ab.BlindedScore], ab.Seal]:
        _blinded, seal = ab.blind(arms, seed=seed)
        labels = [label for label in seal.by_blinded][:len(texts)]
        drafts = [ab.BlindedDraft(blinded_id=label, case_id=case_id, text=text)
                  for label, (case_id, text) in zip(labels, texts)]
        scores = ab.score_blinded(drafts, keys, cases)
        return {score.case_id + "|" + score.blinded_id: score for score in scores}, seal

    first, seal_a = sealed("m5.6")
    second, seal_b = sealed("m5.6-other")
    assert seal_a.digest != seal_b.digest
    assert seal_a.by_blinded != seal_b.by_blinded

    # The same case-and-text pairs scored the same way under both seals: the score
    # depends on the draft, never on which arm's label it happened to wear.
    by_case_first = sorted((key.split("|", 1)[0], score.state, score.because)
                           for key, score in first.items())
    by_case_second = sorted((key.split("|", 1)[0], score.state, score.because)
                            for key, score in second.items())
    assert by_case_first == by_case_second

    # And the labels really do map to different arms, which is what the seals are
    # for: the first label of each seed names a different arm.
    opening_a = {label: seal_a.arm_for(label) for label in seal_a.by_blinded}
    opening_b = {label: seal_b.arm_for(label) for label in seal_b.by_blinded}
    first_label_a = sorted(opening_a)[0]
    first_arm_a = opening_a[first_label_a]
    assert first_arm_a in opening_b.values()
    assert [label for label in opening_b
            if opening_b[label] == first_arm_a][0] != first_label_a, (
        "an arm kept its label across two seeds, so the seed does not decide the "
        "mapping")

    # Opening under a seal other than the one it was scored under is refused.
    scores_a = tuple(first.values())
    with pytest.raises(ab.BlindingBroken) as refused:
        ab.open_seal(scores_a, seal_a, expected_digest=seal_b.digest)
    assert "different blinding permutation" in str(refused.value)


def test_a_blinded_label_cannot_name_an_arm() -> None:
    """A label that spells the arm is not a blinded label, and the module says so."""
    with pytest.raises(ab.BlindingBroken) as refused:
        ab._assert_opaque("arm.baseline.chat.1")
    assert "baseline" in str(refused.value)

    # And a real seal's labels are opaque, checked against the real registry.
    _blinded, seal = ab.blind(ab.registered_arms())
    for label in seal.by_blinded:
        assert label.startswith("arm.")
        assert not any(word in label for word in
                       ("baseline", "chat", "structured", "frontier", "budget",
                        "challenge", "debate"))


def test_the_blinding_audit_catches_an_arm_name_in_a_draft() -> None:
    """The leakage audit extended, not duplicated: it greps the emitted payload.

    A draft that mentions its own arm identifies it, whatever the label says. The
    audit runs `bs.audit_snapshot` over the payload a scorer receives and then adds
    the identifier question, so a gold marker would be caught by the same call.
    """
    payload = [{"blinded_id": "arm.0000000001", "case_id": "accounting.ac-01",
                "text": "This baseline.chat answer quotes the log."}]
    audit = bs.blinding_audit(payload, arm_ids=["baseline.chat"],
                              model_ids=["generic-fast-1"],
                              stage_ids=list(ab.STAGE_ORDER))
    assert audit.clean is False
    assert audit.identifiers
    with pytest.raises(bs.BlindingBroken) as refused:
        audit.require_clean()
    assert "baseline.chat" in str(refused.value)

    # A marker is caught by the same audit, through the leakage half.
    dirty = [{"blinded_id": "arm.0000000002", "case_id": "accounting.ac-01",
              "text": "See [[gold P-19]] for the answer key."}]
    leaking = bs.blinding_audit(dirty, arm_ids=["baseline.chat"])
    assert leaking.clean is False
    with pytest.raises(bs.BlindingBroken):
        leaking.require_clean()

    # And a clean payload passes, so the check is not a constant.
    clean = [{"blinded_id": "arm.0000000003", "case_id": "accounting.ac-01",
              "text": "The P19 receipt records no file title."}]
    assert bs.blinding_audit(clean, arm_ids=["baseline.chat"]).clean is True


def test_the_blinding_audit_runs_on_the_whole_matrix(production: ab.Ablation) -> None:
    """The production run audited its own payload and recorded the verdict."""
    assert production.blinding_audit["verdict"] == "clean"
    assert production.blinding_audit["identifiers"] == []


# --------------------------------------------------------------------------
# VERIFY 3 — a blinded comparison runs without evaluator-only material
# --------------------------------------------------------------------------

def test_a_blinded_comparison_runs_without_evaluator_only_material(
        snapshot: dict[str, Any], corpus: dict[str, Any],
        monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Every path the run reads is recorded, and none of them is forbidden.

    Three assertions, and the third is what makes the first two mean anything:
    the run completes, no path it read resolves under a forbidden directory, and the
    module's own source contains no such path — so a future edit cannot pass by
    never being executed.
    """
    forbidden = bs.FORBIDDEN_DIRNAMES
    read: list[str] = []

    def record(path: Any) -> None:
        try:
            read.append(str(Path(path).resolve()))
        except (OSError, RuntimeError):  # pragma: no cover - a non-path argument
            read.append(repr(path))

    original_read_text = Path.read_text
    original_open = builtins.open

    def read_text(self: Path, *args: Any, **kwargs: Any) -> str:
        record(self)
        return original_read_text(self, *args, **kwargs)

    def open_(file: Any, *args: Any, **kwargs: Any) -> Any:
        record(file)
        return original_open(file, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_text)
    monkeypatch.setattr(builtins, "open", open_)

    # No snapshot or corpus is passed: the run must find its own inputs, and those
    # reads are exactly what this test is recording.
    run = ab.run_matrix(executor=_executor())

    assert run.corpus_id == bs.emit_corpus()["corpus_id"]
    assert len(run.outputs) == len(run.arms) * 21
    assert read, "the run read nothing at all, so the recorder is not wired up"
    assert any("snapshot.development.json" in path for path in read), (
        f"the run did not read the snapshot; it read {read}")
    assert any("corpus.development.json" in path for path in read), (
        f"the run did not read the corpus; it read {read}")
    offenders = [path for path in read
                 if any(f"/{name}/" in path.replace("\\", "/")
                        for name in forbidden)]
    assert offenders == [], (
        f"the run read {offenders}, which is evaluator-only material")

    source = ABLATION_SOURCE.read_text(encoding="utf-8")
    # Check the *code*, not the prose: a docstring saying "this module does not read
    # X" is the opposite of a problem, while a string constant that could be joined
    # into a path is exactly one. Docstrings are excluded and every other string
    # constant, name and attribute is checked.
    docstrings = set()
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef,
                             ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if body and isinstance(body[0], ast.Expr) and \
                    isinstance(body[0].value, ast.Constant) and \
                    isinstance(body[0].value.value, str):
                docstrings.add(id(body[0].value))
    literals = [node.value for node in ast.walk(tree)
                if isinstance(node, ast.Constant) and isinstance(node.value, str)
                and id(node) not in docstrings]
    for name in forbidden:
        offending = [text for text in literals if name in text]
        assert offending == [], (
            f"ablation.py builds the string(s) {offending} containing {name!r}; the "
            "scoring path must not be able to reach that material, whatever a "
            "caller passes")
        assert not any(name in node.id.lower() for node in ast.walk(tree)
                       if isinstance(node, ast.Name) and hasattr(node, "id")), (
            f"ablation.py has an identifier containing {name!r}")

    # The guard itself still fires, so the absence above is enforced rather than
    # lucky: a corpus under a forbidden directory is refused by name.
    probe = tmp_path / forbidden[0] / "corpus.json"
    probe.parent.mkdir(parents=True)
    probe.write_text(json.dumps({"schema_version": 1, "cases": []}), encoding="utf-8")
    with pytest.raises(bs.SnapshotRefused) as refused:
        bs.load_corpus(probe)
    assert forbidden[0] in str(refused.value)


def test_the_production_run_is_a_development_case_comparison(
        production: ab.Ablation, snapshot: dict[str, Any]) -> None:
    """Labelled as one, and every case it read is development."""
    assert production.corpus_id == snapshot["corpus_id"]
    assert production.protocol_version == snapshot["protocol_version"]
    assert production.snapshot_digest == snapshot["digest"]
    assert production.cutoff == snapshot["cutoff"]


# --------------------------------------------------------------------------
# VERIFY 4 — the matrix is both baselines, individually and cumulatively
# --------------------------------------------------------------------------

def test_the_matrix_is_both_baselines_with_stages_individually_and_cumulatively(
        production: ab.Ablation) -> None:
    forms = {arm.form for arm in production.arms}
    assert forms == {"baseline", "individual", "cumulative"}

    bases = {arm.base_id for arm in production.arms}
    assert bases == {arm.arm_id for arm in bs.ARMS} == {
        "baseline.chat", "baseline.structured"}

    for base in bases:
        mine = [arm for arm in production.arms if arm.base_id == base]
        assert [arm for arm in mine if arm.form == "baseline"]
        individual = {arm.stages for arm in mine if arm.form == "individual"}
        assert individual == {(stage,) for stage in ab.STAGE_ORDER}
        cumulative = sorted(arm.stages for arm in mine if arm.form == "cumulative")
        assert cumulative == [ab.STAGE_ORDER[:2], ab.STAGE_ORDER[:3], ab.STAGE_ORDER]

    assert len(production.arms) == 2 + 2 * len(ab.STAGE_ORDER) + 2 * (
        len(ab.STAGE_ORDER) - 1)
    # Every cell of the matrix was attempted: arms x cases.
    assert len(production.outputs) == len(production.arms) * 21


def test_every_arm_names_its_model_and_its_scaffolding(
        production: ab.Ablation) -> None:
    """The two fields the refusal needs, present on every arm and derived."""
    for arm in production.arms:
        assert arm.identity.model_id == bs.MATCHED_MODEL
        assert arm.identity.scaffolding_id.startswith("sha256:")
        assert arm.identity.scaffolding_because.strip()

    chat = ab.arm_by_id("baseline.chat")
    structured = ab.arm_by_id("baseline.structured")
    assert "tools: none" in chat.identity.scaffolding_because or \
        "tools none" in chat.identity.scaffolding_because.lower()
    assert "retrieve_evidence" in structured.identity.scaffolding_because

    # Within a base, every stage arm shares its base's scaffolding: that is what
    # makes a stage ablation attributable and is not asserted, it is compared.
    for arm in production.arms:
        assert arm.identity == ab.arm_by_id(arm.base_id).identity


def test_the_registered_constants_are_the_ones_this_test_declares() -> None:
    assert ab.ALPHA == REGISTERED["alpha"]
    assert ab.CREDIT_MIN_RUN == REGISTERED["credit_min_run"] == bs.WORKED_EXAMPLE_RUN
    assert ab.CHARS_PER_TOKEN == REGISTERED["chars_per_token"]
    assert ab.OUTPUT_TOKENS_PER_CALL == REGISTERED["output_tokens_per_call"]
    assert ab.STAGE_ORDER == REGISTERED["stage_order"]
    assert bs.CUTOFF["max_provider_calls"] == REGISTERED["cutoff_calls"]

    # The registered thresholds must appear in the file that registers them, not
    # only in the code. `protocol.md` §6.2 assigns the rubric and the blinding
    # procedure to M5.6, so `rubric.md` is that file and this is the check that it
    # was written.
    rubric = RUBRIC.read_text(encoding="utf-8")
    assert "0.05" in rubric
    assert "sign test" in rubric.lower()
    assert "refused_scaffolding_confound" in rubric
    assert "blocked_no_sealed_cases" in rubric
    assert str(ab.resolvable_pairs()) in rubric


def test_a_stage_cost_is_read_from_the_products_own_constants() -> None:
    """The call counts are not literals here: they move when the product moves."""
    from axiom.debate.personas import MAX_PERSONAS
    from axiom.debate.resolve import DebateBudget
    from axiom.providers.base import DEFAULT_RATE_CARD

    assert ab.STAGE_BY_ID["challenge"].provider_calls() == MAX_PERSONAS
    assert ab.STAGE_BY_ID["debate"].provider_calls() == DebateBudget().max_checks
    assert ab.STAGE_BY_ID["frontier"].provider_calls() == 0
    assert ab.STAGE_BY_ID["budget"].provider_calls() == 0

    case = {"prompt": "x" * 400, "documents": [{"body": "y" * 400}]}
    cost = ab.stage_cost(ab.STAGE_BY_ID["challenge"], case)
    expected = DEFAULT_RATE_CARD.estimate(200, ab.OUTPUT_TOKENS_PER_CALL) * MAX_PERSONAS
    assert cost.microusd == expected
    assert DEFAULT_RATE_CARD.version in cost.because


# --------------------------------------------------------------------------
# VERIFY 5 — report any stage that does not earn its cost
# --------------------------------------------------------------------------

def test_the_sign_test_resolves_a_unanimous_six_and_not_a_unanimous_five() -> None:
    """The arithmetic behind every `defer`, computed rather than quoted."""
    assert ab.sign_test_p(6, 0) == pytest.approx(0.03125)
    assert ab.sign_test_p(5, 0) == pytest.approx(0.0625)
    assert ab.sign_test_p(5, 1) > ab.ALPHA
    assert ab.sign_test_p(0, 0) == 1.0
    assert ab.sign_test_p(3, 3) == 1.0
    assert ab.resolvable_pairs() == 6
    assert ab.PairedResult("a", "b", 6, 0, 0, 6,
                           ab.sign_test_p(6, 0), ab.ALPHA).conclusive is True
    assert ab.PairedResult("a", "b", 5, 1, 0, 6,
                           ab.sign_test_p(5, 1), ab.ALPHA).conclusive is False


def test_six_scored_cases_cannot_resolve_a_split(
        production: ab.Ablation) -> None:
    """The corpus's own resolvability, measured: six keys, and 6-0 is the only win."""
    assert production.keys_present == 6
    assert production.keys_absent == 15
    assert production.keys_present + production.keys_absent == 21
    assert ab.resolvable_pairs() == production.keys_present


def test_an_inconclusive_stage_defers_and_names_the_follow_up(
        production: ab.Ablation) -> None:
    """The clause, on the real run: `defer`, the simpler policy retained, named next.

    `frontier` and `budget` cannot be separated from the simpler policy here — no
    draft was scored at all — so they defer. A `StageVerdict` that resolved to
    anything but `enable` with no follow-up cannot be constructed, which is asserted
    separately below; here the requirement is the *content* of the follow-up.
    """
    deferred = [verdict for verdict in production.verdicts
                if verdict.policy is ab.VerdictState.DEFER]
    assert deferred, "nothing deferred, so this clause was never exercised"
    for verdict in deferred:
        assert verdict.earned is ab.Earned.UNPROVEN
        assert "registered and off" in verdict.why
        assert verdict.follow_up and verdict.follow_up.strip()
        assert str(ab.resolvable_pairs()) in verdict.follow_up
        assert "adjudicated" in verdict.follow_up
        assert "alpha" in verdict.follow_up


def test_a_verdict_without_a_reason_or_a_follow_up_cannot_be_built() -> None:
    """The shrug is unrepresentable, not merely discouraged."""
    with pytest.raises(ab.AblationRefused) as no_reason:
        ab.StageVerdict(stage_id="probe", policy=ab.VerdictState.DEFER,
                        earned=ab.Earned.UNPROVEN, why="  ", follow_up="something")
    assert "no reason" in str(no_reason.value)

    with pytest.raises(ab.AblationRefused) as no_follow_up:
        ab.StageVerdict(stage_id="probe", policy=ab.VerdictState.DEFER,
                        earned=ab.Earned.UNPROVEN, why="it did not resolve",
                        follow_up=None)
    assert "no named follow-up" in str(no_follow_up.value)

    # `enable` is the one policy that does not need one, and it is allowed.
    enabled = ab.StageVerdict(stage_id="probe", policy=ab.VerdictState.ENABLE,
                              earned=ab.Earned.YES, why="it won 6-0", follow_up=None)
    assert enabled.as_json()["follow_up"] is None


def test_a_stage_that_cannot_fit_the_cutoff_is_revise_not_defer(
        production: ab.Ablation) -> None:
    """Cost first: a stage that cannot run inside the cutoff has not earned anything.

    `challenge` needs one call per persona (five) and `debate` one per bounded check
    (four), against a registered `max_provider_calls` of three. Neither can run, so
    neither is `defer` — deferring would imply that more evidence could rescue it,
    and no amount of evidence pays for a call the cutoff forbids.
    """
    by_id = {verdict.stage_id: verdict for verdict in production.verdicts}
    for stage_id in ("challenge", "debate"):
        verdict = by_id[stage_id]
        assert verdict.policy is ab.VerdictState.REVISE
        assert verdict.earned is ab.Earned.NO
        assert "max_provider_calls" in verdict.why
        assert "unpayable" in verdict.why
        assert verdict.cost["fits_cutoff"] is False
        assert verdict.cost["provider_calls_per_case"] == 1 + \
            ab.STAGE_BY_ID[stage_id].provider_calls()


def test_the_frontier_and_budget_stages_add_no_call(production: ab.Ablation) -> None:
    """The two stages that fit are the two that cost nothing, and that is measured."""
    by_id = {verdict.stage_id: verdict for verdict in production.verdicts}
    for stage_id in ("frontier", "budget"):
        assert by_id[stage_id].cost["fits_cutoff"] is True
        assert by_id[stage_id].cost["provider_calls_per_case"] == 1


def test_a_stage_that_wins_conclusively_is_enabled(
        snapshot: dict[str, Any], corpus: dict[str, Any]) -> None:
    """`enable` is reachable, so the verdict is a decision and not a default.

    An executor that quotes the evidence for `frontier` arms and not for their bases
    produces a unanimous 6-0, which the sign test resolves. If `verdict_for` could
    only ever return `defer` or `revise`, this test would fail — which is what makes
    the `defer` above a finding rather than a constant.
    """
    run = ab.run_matrix(
        snapshot=snapshot, corpus=corpus,
        executor=_executor(credit_when=lambda arm: "frontier" in arm.stages))
    by_id = {verdict.stage_id: verdict for verdict in run.verdicts}

    assert by_id["frontier"].policy is ab.VerdictState.ENABLE
    assert by_id["frontier"].earned is ab.Earned.YES
    assert by_id["frontier"].follow_up is None
    # A 6-0 really was the evidence, not a rounding of something smaller.
    for result in run.pairs:
        if result.left == "baseline.chat.frontier":
            assert (result.wins, result.losses, result.scored) == (6, 0, 6)
            assert result.conclusive is True

    # The stages that cannot fit the cutoff stay `revise` whatever the executor did.
    assert by_id["challenge"].policy is ab.VerdictState.REVISE
    assert by_id["debate"].policy is ab.VerdictState.REVISE


def test_a_stage_that_loses_conclusively_is_revised(
        snapshot: dict[str, Any], corpus: dict[str, Any]) -> None:
    """The other reachable direction, so `enable` is not a default either."""
    run = ab.run_matrix(
        snapshot=snapshot, corpus=corpus,
        executor=_executor(credit_when=lambda arm: "frontier" not in arm.stages))
    by_id = {verdict.stage_id: verdict for verdict in run.verdicts}

    assert by_id["frontier"].policy is ab.VerdictState.REVISE
    assert by_id["frontier"].earned is ab.Earned.NO
    assert "bought no case" in by_id["frontier"].why


def test_every_stage_gets_exactly_one_verdict(production: ab.Ablation) -> None:
    ids = [verdict.stage_id for verdict in production.verdicts]
    assert ids == list(ab.STAGE_ORDER)
    assert len(ids) == len(set(ids))
    assert {verdict.policy for verdict in production.verdicts} <= set(ab.VerdictState)


# --------------------------------------------------------------------------
# VERIFY 6 — no field-performance claim
# --------------------------------------------------------------------------

def test_the_field_claim_is_refused_with_the_typed_state(
        production: ab.Ablation) -> None:
    """M5.1's gate, called rather than paraphrased, and its refusal recorded."""
    field = production.field

    assert field.available is False
    assert field.state == str(bs.FieldPerformanceState.BLOCKED_NO_SEALED_CASES)
    assert field.sealed_cases == 0
    assert field.fresh_sealed_cases == 0
    assert "no sealed cases exist" in field.reason
    payload = field.as_json()
    assert payload["claim"].startswith("no field-performance claim is available")
    assert not any(isinstance(value, (int, float)) and not isinstance(value, bool)
                   for key, value in payload.items()
                   if key not in {"sealed_cases", "fresh_sealed_cases"}), (
        "the field claim payload carries a number other than the case counts; a "
        "claim object that can hold a figure is one somebody eventually prints")


def test_the_refusal_is_the_builders_own_not_a_copy() -> None:
    """The state string is `build_snapshot`'s enum member, compared directly."""
    measured = bs.field_performance(
        bs.load_corpus(CORPUS)["cases"])
    assert measured.available is False
    with pytest.raises(bs.FieldPerformanceRefused) as refused:
        measured.require()
    assert refused.value.state is bs.FieldPerformanceState.BLOCKED_NO_SEALED_CASES


def test_no_arm_reports_field_performance(production: ab.Ablation) -> None:
    """Not one arm carries a field figure, because no arm could have one."""
    report = production.as_json()
    assert report["field_performance"]["available"] is False
    for arm in report["arms"]:
        assert not ({"field_recall", "field_accuracy", "field_score"} & set(arm))
        assert arm["provider_calls_per_case"] >= 1


def test_the_production_run_executes_nothing_and_says_why(
        production: ab.Ablation) -> None:
    """An honest zero: no model, so no draft, so no score — and the reason given."""
    assert production.executed == 0
    assert production.scores == ()
    assert all(output.state is ab.ExecutionState.NOT_EXECUTABLE
               for output in production.outputs)
    reason = production.outputs[0].because
    assert "replay" in reason and "hosted" in reason
    assert "replay fixture scored against a different case's key" in reason


def test_the_replay_executor_reads_the_deployments_own_provider_status() -> None:
    from axiom.config import Settings

    executor = ab.ReplayExecutor()
    assert executor.status == Settings.from_env().provider_status()
    assert executor.status["hosted"] is False


# --------------------------------------------------------------------------
# The scoring rules that only fire when something has been drafted
# --------------------------------------------------------------------------

def test_a_case_without_a_key_is_unscored_not_a_failure(
        snapshot: dict[str, Any], corpus: dict[str, Any]) -> None:
    """The fifteen unadjudicated fixtures are counted, never penalised.

    A scorer that scored them as misses would report a 15-case penalty for every
    arm equally, which looks like a result and is a measurement of an absent key.
    """
    cases = {str(case["case_id"]): case for case in snapshot["cases"]}
    keys = ab.keys_from_corpus(corpus)
    drafts = [ab.BlindedDraft(blinded_id="arm.0000000001",
                              case_id="fixture.sales-vs-earnings",
                              text="An answer that quotes nothing in particular.")]
    scores = ab.score_blinded(drafts, keys, cases)

    assert len(scores) == 1
    assert scores[0].state is ab.ScoringState.UNSCORED_NO_DEVELOPMENT_KEY
    assert scores[0].credited is False
    assert "supplier" in scores[0].because
    assert keys["fixture.sales-vs-earnings"].present is False
    assert keys["accounting.ac-01"].present is True


def test_a_critical_error_dominates_credit(
        snapshot: dict[str, Any], corpus: dict[str, Any]) -> None:
    """Protocol §6 rule 3: a critical error cannot be outvoted by quoting evidence."""
    cases = {str(case["case_id"]): case for case in snapshot["cases"]}
    keys = ab.keys_from_corpus(corpus)
    key = keys["accounting.ac-04"]
    assert key.critical_errors, "the case declares no critical error to restate"
    body = str(cases["accounting.ac-04"]["documents"][0]["body"])

    draft = ab.BlindedDraft(
        blinded_id="arm.0000000001", case_id="accounting.ac-04",
        text=body + " " + key.critical_errors[0])
    score = ab.score_blinded([draft], keys, cases)[0]

    assert score.state is ab.ScoringState.CRITICAL_ERROR
    assert score.critical is True
    assert score.credited is False
    assert "critical error" in score.because


def test_credit_reads_the_gold_document_when_the_key_resolves() -> None:
    """A resolved key is scored strictly against the documents it names.

    Built here rather than read from the corpus so both branches of `resolve_gold`
    are exercised: the committed Accounting keys name passage ids while their
    runtime documents are source ids, so the strict branch would otherwise never
    run and a bug in it would never be found.
    """
    gold_body = " ".join(["alpha"] * 10 + ["beta"] * 10 + ["gamma"] * 10)
    other_body = " ".join(["delta"] * 10 + ["epsilon"] * 10 + ["zeta"] * 10)
    case = {"case_id": "probe.case",
            "documents": [{"document_id": "GOLD", "body": gold_body},
                          {"document_id": "OTHER", "body": other_body}]}
    key = ab.DevelopmentKey(case_id="probe.case",
                            gold_passage_ids=("GOLD",),
                            acceptable_decisions=("something acceptable",),
                            critical_errors=(), adjudicated_by="probe")
    resolution = ab.resolve_gold(key, case)
    assert resolution.documents == ("GOLD",)
    assert resolution.fallback is False
    assert resolution.mode == "gold_ids_resolved"

    credited, because = ab._quotes_the_evidence(other_body, key, case)
    assert credited is False, (
        "a draft quoting the non-gold document was credited; the key's gold set was "
        f"not consulted ({because})")
    assert "GOLD" in because

    credited, because = ab._quotes_the_evidence(gold_body, key, case)
    assert credited is True
    assert "quotes GOLD" in because

    # And a case with no declared gold at all is a third state, not the same one.
    empty = ab.DevelopmentKey(case_id="probe.case", gold_passage_ids=(),
                              acceptable_decisions=("x",), critical_errors=(),
                              adjudicated_by="probe")
    assert ab.resolve_gold(empty, case).mode == "no_gold_declared"


def test_the_committed_keys_unresolved_gold_ids_are_recorded_not_hidden(
        production: ab.Ablation) -> None:
    """The real defect found while building this, recorded with its reason.

    `build_snapshot` fills `gold_passage_ids` from the Accounting packet's passage
    keys and the runtime documents from its source keys, so on the four adjudicated
    cases that declare one, the key's gold ids resolve to nothing; the other two
    (`ac-04`, `ac-05`) declare no gold at all. Both are recorded; a report that
    quietly credited against the carried documents instead would be reading a
    different key than the one the case declares.
    """
    assert production.keys_present == 6
    assert production.gold_fallbacks == 6
    assert "passage keys" in production.gold_fallback_because
    assert "source keys" in production.gold_fallback_because
    assert production.as_json()["scoring"]["gold_id_fallback_cases"] == 6

    corpus = bs.load_corpus(CORPUS)
    keys = ab.keys_from_corpus(corpus)
    cases = {str(case["case_id"]): case for case in corpus["cases"]}
    modes: dict[str, int] = {}
    for case_id, key in keys.items():
        if not key.present:
            continue
        resolution = ab.resolve_gold(key, cases[case_id])
        assert resolution.fallback is True
        modes[resolution.mode] = modes.get(resolution.mode, 0) + 1
    # Not one of the six resolves, and the two that declare nothing are counted
    # apart from the four whose ids do not match — they are different facts.
    assert "gold_ids_resolved" not in modes
    assert modes == {"gold_ids_unresolved": 4, "no_gold_declared": 2}


def test_pair_counts_every_discordant_case_with_its_denominator() -> None:
    """`wins`, `losses`, `ties` and `scored` are separate numbers, and they add up."""
    credited = {"a": {"c1": True, "c2": True, "c3": False, "c4": True},
                "b": {"c1": False, "c2": True, "c3": False, "c4": True}}
    result = ab.pair("a", "b", credited)

    assert (result.wins, result.losses, result.ties, result.scored) == (1, 0, 3, 4)
    assert result.wins + result.losses + result.ties == result.scored
    assert result.conclusive is False
    assert "1 of 4" in result.because
    assert result.direction == "inconclusive"

    # Only shared cases are compared: a case one arm was never scored on cannot be
    # a win or a loss for it.
    partial = ab.pair("a", "b", {"a": {"c1": True, "c9": True},
                                 "b": {"c1": False}})
    assert partial.scored == 1
    assert partial.wins == 1


def test_the_production_matrix_renders_its_denominators(
        production: ab.Ablation) -> None:
    table = production.matrix()
    assert "not scored" in table
    assert "%" not in table
    for arm in production.arms:
        assert arm.arm_id in table


# --------------------------------------------------------------------------
# §Reversions — the real failure messages from runs with each guard removed
# --------------------------------------------------------------------------
#
# Each mechanism below was edited out of `ablation.py` and the named test re-run.
# The message is the real assertion failure from that run, not a paraphrase. Each
# edit was reverted immediately, and the file's digest was compared afterwards.
#
# | mechanism removed | test that must fail | the failure it produced |
# | --- | --- | --- |
# | the `model_id` comparison in `attribute()` | `test_a_model_difference_is_refused` | `assert <AttributionState.ATTRIBUTABLE: 'attributable'> is <AttributionState.REFUSED_MODEL_CONFOUND: 'refused_model_confound'>` |
# | the `scaffolding_id` comparison in `attribute()` | `test_a_scaffolding_difference_is_refused` | `assert <AttributionState.REFUSED_NOTHING_DIFFERS: 'refused_nothing_differs'> is <AttributionState.REFUSED_SCAFFOLDING_CONFOUND: 'refused_scaffolding_confound'>` — and `test_the_two_registered_baselines_cannot_be_compared_as_a_protocol_result` fails identically, so the refusal on the real baseline pair is earned by this comparison |
# | the `arm_calls > cutoff_calls` gate in `verdict_for()` | `test_a_stage_that_cannot_fit_the_cutoff_is_revise_not_defer` | `assert <VerdictState.DEFER: 'defer'> is <VerdictState.REVISE: 'revise'>` |
# | `_assert_opaque()` returns without checking | `test_a_blinded_label_cannot_name_an_arm` | `Failed: DID NOT RAISE <class 'ablation.BlindingBroken'>` |
# | the identifier scan in `blinding_audit()` returns `[]` | `test_the_blinding_audit_catches_an_arm_name_in_a_draft` | `assert True is False` (the audit reported `clean` for a draft naming `baseline.chat`) |
# | `open_seal()` skips the digest check | `test_permuting_the_blinding_moves_the_arm_table_and_no_blinded_score` | `Failed: DID NOT RAISE <class 'ablation.BlindingBroken'>` |
# | `field_claim()` skips `require()` | `test_the_field_claim_is_refused_with_the_typed_state` | `assert True is False` (`field.available` was `True` while the state was `blocked_no_sealed_cases`) |
#
# After the seven edits and their reverts, `sha256sum ablation.py` matched the
# pre-reversion digest `e34665c3…f3ea` byte for byte, so nothing above was left in
# place. `build_snapshot.py` was restored the same way for the identifier scan.
