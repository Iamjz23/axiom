import { useEffect } from "react";
import { useBlueprint } from "../state/blueprint";

/**
 * T06: the project list is a read of the blueprints endpoint. Opening one
 * loads its saved branch and remembers it for the next reload; creating a new
 * one still goes through the seed buttons.
 */
export function ProjectsPanel({ onClose }: { onClose: () => void }) {
  const projects = useBlueprint((state) => state.projects);
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const refreshProjects = useBlueprint((state) => state.refreshProjects);
  const openBlueprint = useBlueprint((state) => state.openBlueprint);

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
        <ul className="project-list" id="project-list">
          {projects.map((project) => (
            <li key={project.id} data-project={project.id}>
              <div className="project__head">
                <strong>{project.title}</strong>
                {project.id === blueprintId && <span className="badge badge--pass">current</span>}
              </div>
              <p className="small muted">
                {project.mode} · {project.branches.length} branch
                {project.branches.length === 1 ? "" : "es"}
              </p>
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
            </li>
          ))}
          {projects.length === 0 && <li className="hint">No saved projects yet.</li>}
        </ul>
        <p className="hint">
          Opening a project loads its saved branch. The last opened project is restored after a
          reload; a stale draft is flushed before the switch.
        </p>
      </section>
    </div>
  );
}
