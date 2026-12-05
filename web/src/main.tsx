import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./ui/ui.css";
import { startInstallSupport } from "./install/install";

// app instalável (Windows, Mac, celular); o service worker só roda no build de produção
startInstallSupport(import.meta.env.PROD);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
