import { Component, type ReactNode } from "react";
import { BlueprintScreen } from "./screens/Blueprint";

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <main className="fatal" role="alert">
          <h1>AXIOM hit an unexpected error</h1>
          <p>
            The saved branch is still in the local database. Reload the page to reopen it; if the
            error persists, make a backup of <code>data/axiom.db</code> before editing further.
          </p>
          <button type="button" className="button" onClick={() => window.location.reload()}>
            Reload AXIOM
          </button>
          <pre>{this.state.error.message}</pre>
        </main>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <BlueprintScreen />
    </ErrorBoundary>
  );
}
