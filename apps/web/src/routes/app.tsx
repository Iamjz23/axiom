/**
 * Route shell: Home, Notebook, Library, Settings.
 *
 * The URL is the state that survives reload: `/n/<notebook_id>?branch=<id>&node=<id>`.
 * A phone reader and a desktop canvas read the same parameters, so switching
 * views or devices reselects the same semantic object.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AxiomClient, ApiError, uuid } from "../api/client";
import type { Session } from "../api/client";
import { Home } from "./home";
import { Notebook } from "../notebook/workspace";
import { Library } from "./library";
import { SettingsRoute } from "./settings";
import { DiscoveryResults } from "../sources/DiscoveryResults";
import { ExportRoute } from "./export";
import { FrontierRoute } from "./frontier";
import { DebateRoute } from "./debate";
import { ScenarioRoute } from "./scenario";
import { ExperimentsRoute } from "./experiments";
import { DecisionsRoute } from "./decisions";

type Route =
  | { name: "home" }
  | { name: "notebook"; notebookId: string }
  | { name: "library" }
  | { name: "settings" }
  | { name: "discovery" }
  | { name: "export" }
  | { name: "frontier" }
  | { name: "debate" }
  | { name: "scenario" }
  | { name: "experiments" }
  | { name: "decisions" };

function parseRoute(pathname: string): Route {
  const notebook = pathname.match(/^\/n\/([0-9a-fA-F-]{36})/);
  if (notebook) return { name: "notebook", notebookId: notebook[1]! };
  if (pathname.startsWith("/library")) return { name: "library" };
  if (pathname.startsWith("/settings")) return { name: "settings" };
  if (pathname.startsWith("/discovery")) return { name: "discovery" };
  if (pathname.startsWith("/export")) return { name: "export" };
  if (pathname.startsWith("/frontier")) return { name: "frontier" };
  if (pathname.startsWith("/debate")) return { name: "debate" };
  if (pathname.startsWith("/scenario")) return { name: "scenario" };
  if (pathname.startsWith("/experiments")) return { name: "experiments" };
  if (pathname.startsWith("/decisions")) return { name: "decisions" };
  return { name: "home" };
}

export type AppState = {
  client: AxiomClient;
  session: Session["user"] | null;
  /** True until the first /v1/me resolves; a route must not treat "unknown" as "signed out". */
  sessionChecked: boolean;
  signIn: (handle: string) => Promise<void>;
  navigate: (path: string) => void;
  announce: (message: string) => void;
};

export function App() {
  const client = useMemo(() => new AxiomClient(), []);
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [session, setSession] = useState<Session["user"] | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const announceTimer = useRef<number | null>(null);

  const announce = useCallback((message: string) => {
    setAnnouncement(message);
    if (announceTimer.current) window.clearTimeout(announceTimer.current);
    announceTimer.current = window.setTimeout(() => setAnnouncement(""), 4000);
  }, []);

  const navigate = useCallback((path: string) => {
    if (path !== window.location.pathname + window.location.search) {
      window.history.pushState({}, "", path);
    }
    setRoute(parseRoute(window.location.pathname));
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const signIn = useCallback(
    async (handle: string) => {
      try {
        const result = await client.signIn(handle);
        setSession(result.user);
        setAuthError(null);
      } catch (error) {
        setAuthError(error instanceof Error ? error.message : "sign-in failed");
      }
    },
    [client],
  );

  useEffect(() => {
    let cancelled = false;
    client
      .me()
      .then((user) => {
        if (!cancelled) setSession(user);
      })
      .catch(() => {
        if (!cancelled) setSession(null);
      })
      .finally(() => {
        if (!cancelled) setSessionChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const state: AppState = { client, session, sessionChecked, signIn, navigate, announce };

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            navigate("/");
          }}
        >
          Axiom
        </a>
        <nav aria-label="Primary">
          <a
            href="/"
            aria-current={route.name === "home" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/");
            }}
          >
            Home
          </a>
          <a
            href="/library"
            aria-current={route.name === "library" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/library");
            }}
          >
            Library
          </a>
          <a
            href="/discovery"
            aria-current={route.name === "discovery" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/discovery");
            }}
          >
            Discovery
          </a>
          <a
            href="/frontier"
            aria-current={route.name === "frontier" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/frontier");
            }}
          >
            Frontier
          </a>
          <a
            href="/debate"
            aria-current={route.name === "debate" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/debate");
            }}
          >
            Debate
          </a>
          <a
            href="/scenario"
            aria-current={route.name === "scenario" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/scenario");
            }}
          >
            Scenario
          </a>
          <a
            href="/experiments"
            aria-current={route.name === "experiments" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/experiments");
            }}
          >
            Experiments
          </a>
          <a
            href="/decisions"
            aria-current={route.name === "decisions" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/decisions");
            }}
          >
            Decisions
          </a>
          <a
            href="/export"
            aria-current={route.name === "export" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/export");
            }}
          >
            Export
          </a>
          <a
            href="/settings"
            aria-current={route.name === "settings" ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate("/settings");
            }}
          >
            Settings
          </a>
        </nav>
      </header>
      <main id="main">
        {route.name === "home" && <Home state={state} authError={authError} />}
        {route.name === "notebook" && (
          <Notebook state={state} notebookId={route.notebookId} />
        )}
        {route.name === "library" && <Library state={state} />}
        {route.name === "discovery" && <DiscoveryResults state={state} />}
        {route.name === "settings" && <SettingsRoute state={state} />}
        {route.name === "export" && <ExportRoute state={state} />}
        {route.name === "frontier" && <FrontierRoute state={state} />}
        {route.name === "debate" && <DebateRoute state={state} />}
        {route.name === "scenario" && <ScenarioRoute state={state} />}
        {route.name === "experiments" && <ExperimentsRoute state={state} />}
        {route.name === "decisions" && <DecisionsRoute state={state} />}
      </main>
      <div aria-live="polite" role="status" className="visually-hidden" data-testid="announcer">
        {announcement}
      </div>
    </div>
  );
}

export function newNotebookId(): string {
  return uuid();
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "unauthenticated") return "Session expired — sign in again.";
    if (error.code === "not_found") return "This notebook is not available.";
    return error.message;
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}
