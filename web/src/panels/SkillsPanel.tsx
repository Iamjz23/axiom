import { useEffect, useState } from "react";
import { api, type SkillRegistry } from "../api/client";

/**
 * AI-1: the skill registry, as served.
 *
 * One card per contract, and each card publishes the whole contract rather than
 * a prompt: the id, version and owner; the argument schema; the provider scope
 * (what may leave and what never does); the outcomes the response may report;
 * the rubric the response is measured by; and the named tests that hold it.
 *
 * This panel makes one read: GET /api/skills. It calls no model and starts no
 * action, so opening it cannot spend the provider budget.
 */
export function SkillsPanel({ onClose }: { onClose: () => void }) {
  const [registry, setRegistry] = useState<SkillRegistry | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listSkills()
      .then((answer) => {
        if (!cancelled) setRegistry(answer);
      })
      .catch((problem: unknown) => {
        if (!cancelled) {
          setError(
            problem instanceof Error ? problem.message : "The registry could not be read.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div
      className="drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Skill contracts"
      id="skills-panel"
    >
      <header className="drawer__head">
        <h2>Skill contracts</h2>
        {registry && <span className="chip chip--fixture">{registry.skills.length} skills</span>}
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <p className="hint">
          Every skill publishes what it accepts, the permission scope it runs under, the
          outcomes it may return, the rubric it is measured by, its version and owner, and
          the tests that hold it. This is a read of the registry: no model is called.
        </p>
        {error && (
          <p id="skills-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {!registry && !error && <p id="skills-loading">Reading the registry…</p>}
        {registry && (
          <>
            <p id="skills-registry" className="small muted">
              Registry {registry.registry_version} · digest {registry.registry_digest}
            </p>
            <div id="skills-list">
              {registry.skills.map((contract) => (
                <article
                  key={contract.skill_id}
                  className="skill-contract"
                  id={`skill-${contract.skill_id}`}
                  data-skill-id={contract.skill_id}
                >
                  <h3>
                    <span className="skill-id">{contract.skill_id}</span> — {contract.title}
                  </h3>
                  <p>{contract.summary}</p>
                  <p className="small muted" id={`skill-${contract.skill_id}-identity`}>
                    Version {contract.version} · Owner {contract.owner} · Envelope{" "}
                    {contract.permission_scope.envelope}
                  </p>

                  <h4>Input schema</h4>
                  <pre id={`skill-${contract.skill_id}-input`} className="template-preview">
                    {JSON.stringify(contract.input_schema, null, 2)}
                  </pre>

                  <h4>Permission scope</h4>
                  <dl
                    id={`skill-${contract.skill_id}-scope`}
                    className="small"
                    data-mutates-branch={contract.permission_scope.mutates_branch ? "true" : "false"}
                  >
                    <div>
                      <dt>Sends</dt>
                      <dd>{contract.permission_scope.sends.join(", ")}</dd>
                    </div>
                    <div>
                      <dt>Withholds</dt>
                      <dd>{contract.permission_scope.withholds.join(", ")}</dd>
                    </div>
                    <div>
                      <dt>Mutates branch</dt>
                      <dd>{contract.permission_scope.mutates_branch ? "yes" : "no"}</dd>
                    </div>
                    <div>
                      <dt>Excerpt limits</dt>
                      <dd>
                        {contract.permission_scope.max_excerpts} excerpt(s),{" "}
                        {contract.permission_scope.max_excerpt_chars} characters each
                      </dd>
                    </div>
                    <div>
                      <dt>Budget</dt>
                      <dd>{contract.permission_scope.budget}</dd>
                    </div>
                  </dl>

                  <p id={`skill-${contract.skill_id}-outcomes`}>
                    <strong>Allowed outcomes:</strong>{" "}
                    {contract.allowed_outcomes.length > 0
                      ? contract.allowed_outcomes.join(", ")
                      : "none"}
                  </p>
                  <div id={`skill-${contract.skill_id}-rubric`}>
                    <strong>Rubric criteria:</strong>
                    <ul>
                      {contract.rubric.map((criterion) => (
                        <li key={criterion}>{criterion}</li>
                      ))}
                    </ul>
                  </div>

                  <h4>Named test cases</h4>
                  <ul
                    id={`skill-${contract.skill_id}-test-cases`}
                    className="small"
                  >
                    {contract.test_cases.map((testCase) => (
                      <li key={testCase.id} data-case-id={testCase.id}>
                        <span className="skill-case-id">{testCase.id}</span> ·{" "}
                        <code>{testCase.module}</code> · <code>{testCase.test}</code>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
