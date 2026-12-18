import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

// A page opened during a deploy can ask for a code chunk that was just replaced. Reload once to get the new
// version instead of showing a blank section; the flag stops a reload loop if the chunk is really missing.
window.addEventListener("vite:preloadError", (e) => {
  if (sessionStorage.getItem("vrxl_chunk_reload")) return;
  sessionStorage.setItem("vrxl_chunk_reload", "1");
  e.preventDefault();
  window.location.reload();
});
window.addEventListener("load", () => setTimeout(() => sessionStorage.removeItem("vrxl_chunk_reload"), 10000));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);


if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
