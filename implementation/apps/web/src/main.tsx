import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./collection.css";
import "./atelier.css";
try {
  document.documentElement.dataset.theme=localStorage.getItem("atelier-theme")==="dark"?"dark":"light";
} catch { document.documentElement.dataset.theme="light"; }
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
