import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App.jsx";
import { FeedbackProvider } from "./ui/Feedback.jsx";
import "./index.css";
import "./pdfImport/PaperImport.css";
import "katex/dist/katex.min.css";

// Announce service-worker events to the app; it shows them as toasts instead of blocking dialogs.
const updateSW = registerSW({
  onNeedRefresh() {
    window.dispatchEvent(new CustomEvent("pypa:update", { detail: { apply: () => updateSW(true) } }));
  },
  onOfflineReady() {
    window.dispatchEvent(new CustomEvent("pypa:offline-ready"));
  },
});

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <FeedbackProvider>
      <App />
    </FeedbackProvider>
  </StrictMode>,
);
