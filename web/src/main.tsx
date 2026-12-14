import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/strip.css";
import "./styles/edge.css";
import "./styles/route-gestures.css";
import "./styles/outline.css";
import "./styles/a11y.css";
import "./styles/protocol.css";
import "./styles/counterfactual.css";
import "./styles/print.css";
import "./styles/atelier.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
