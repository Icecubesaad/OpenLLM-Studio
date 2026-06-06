import React from "react";
import ReactDOM from "react-dom/client";
import "./lib/monaco-setup";
import App from "./App";
import "./index.css";
import "streamdown/styles.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
