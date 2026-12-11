import { useEffect, useState } from "react";
import { useBlueprint } from "../state/blueprint";

/**
 * T06: the project list reads the blueprints endpoint. Opening one loads its
 * saved branch and remembers it for the next reload; creating a new one still
 * goes through the seed buttons. Rename and delete are explicit local actions.
 */
export function ProjectsPanel({ onClose }: { onClose: () => void }) {
  const projects = useBlueprint((state) => state.projects);
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const refreshProjects = useBlueprint((state) => state.refreshProjects);
  const openBlueprint = useBlueprint((state) => state.openBlueprint);
  const renameProject = useBlueprint((state) => state.renameProject);
  const deleteProject = useBlueprint((state) => state.deleteProject);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Projects" id="projects-panel">
      <header className="drawer__head">
        <h2>Projects</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        <ul className="project-list" id="project-list">
          {projects.map((project) => (
            <li key={project.id} data-project={project.id}>
              <div className="project__head">
                {editing === project.id ? (
                  <input
                    id={`rename-${project.id}`}
                    type="text"
                    value={draft}
                    aria-label={`Rename ${project.title}`}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                ) : (
                  <strong>{project.title}</strong>
                )}
                {project.id === blueprintId && <span className="badge badge--pass">current</span>}
              </div>
              <p className="small muted">
                {project.mode} · {project.branches.length} branch
                {project.branches.length === 1 ? "" : "es"}
              </p>
              <div className="row">
                {editing === project.id ? (
                  <>
                    <button
                      id={`save-rename-${project.id}`}
                      type="button"
                      className="button"
                      onClick={async () => {
                        if (!draft.trim()) return;
                        const ok = await renameProject(project.id, draft);
                        if (ok) {
                          setEditing(null);
                          setError(null);
                        } else {
                          setError("The project could not be renamed.");
                        }
                      }}
                    >
                      Save name
                    </button>
                    <button
                      type="button"
                      className="button button--quiet"
                      onClick={() => setEditing(null)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      id={`open-project-${project.id}`}
                      type="button"
                      className="button button--quiet"
                      disabled={project.id === blueprintId}
                      onClick={async () => {
                        const opened = await openBlueprint(project.id);
                        if (opened) onClose();
                      }}
                    >
                      Open
                    </button>
                    <button
                      id={`rename-project-${project.id}`}
                      type="button"
                      className="button button--quiet"
                      onClick={() => {
                        setEditing(project.id);
                        setDraft(project.title);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      id={`delete-project-${project.id}`}
                      type="button"
                      className="button button--quiet danger"
                      onClick={async () => {
                        if (!window.confirm(`Delete “${project.title}” and all its branches and observations?`)) {
                          return;
                        }
                        const ok = await deleteProject(project.id);
                        if (!ok) setError("The project could not be deleted.");
                      }}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
          {projects.length === 0 && <li className="hint">No saved projects yet.</li>}
        </ul>
        <p className="hint">
          Opening a project loads its saved branch. The last opened project is restored after a
          reload; a stale draft is flushed before the switch. Delete removes the local project and
          its branches; take a backup first if you may need it.
        </p>
      </section>
    </div>
  );
}
