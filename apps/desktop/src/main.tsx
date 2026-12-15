import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App";
import "@xyflow/react/dist/style.css";
import "./styles.css";
import { isDesktop, usesNativeMacTitlebar } from "./platform/desktop";

document.documentElement.classList.toggle("native-app", isDesktop());
document.documentElement.classList.toggle("native-mac", usesNativeMacTitlebar());
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
