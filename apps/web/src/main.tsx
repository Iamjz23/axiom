import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./routes/app";
import "./styles/tokens.css";
import "./styles/workspace.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
