import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
// Dohko UI: kit oficial primeiro, depois o CSS da Dohko IA, e o Next por último (ordem do guia do kit)
import "./dohko/dohko-ui.css";
import "./styles.css";
import "./ui/ui.css";
import "./dohko/dohko-next.css";
import { startInstallSupport } from "./install/install";

// app instalável (Windows, Mac, celular); o service worker só roda no build de produção
startInstallSupport(import.meta.env.PROD);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
