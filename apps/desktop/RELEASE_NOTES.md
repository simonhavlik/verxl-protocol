# Native Rust desktop shell (Tauri v2)

- Rebuilt the Verxl desktop app with **Tauri v2 (Rust + native OS WebView)** instead of Electron/Chromium.
- Over 20× smaller install size and significantly lower memory usage when open and in the tray.
- Keeps full feature parity: device node relay, local Ollama provider sharing + compliance verification, Verxl Code (`pi`) host, self-updater with SHA256SUMS verification, close-to-tray background mode, and auto-start at login.
