import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/inter/300.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/eb-garamond/400.css";
import "@fontsource/eb-garamond/500.css";
import "@fontsource/eb-garamond/400-italic.css";
import "./lib/monaco-setup";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";
import "streamdown/styles.css";
import { installTauriBrowserShim } from "./lib/tauriBrowserShim";

if (import.meta.env.DEV) installTauriBrowserShim();

// APP-04: Capture unhandled errors / rejections so silent Tauri invoke
// failures surface instead of becoming "it just stopped working".
function surfaceGlobalError(source: string, detail: string) {
  console.error(`[${source}]`, detail);
  try {
    // Lazy-import store so this module stays side-effect light for tests.
    void import("./store/appStore").then(({ useAppStore }) => {
      useAppStore.getState().addToast(
        source === "unhandledrejection"
          ? `Background error: ${detail.slice(0, 160)}`
          : `Unexpected error: ${detail.slice(0, 160)}`,
        "error",
      );
    });
  } catch {
    /* toast is best-effort */
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("error", (event) => {
    const detail =
      event.error instanceof Error
        ? event.error.message
        : event.message || "Unknown error";
    surfaceGlobalError("window.error", detail);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const detail =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : JSON.stringify(reason);
    surfaceGlobalError("unhandledrejection", detail || "Promise rejected");
  });
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
