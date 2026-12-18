# Shared models are checked before anyone gets them
**Only the official Ollama can share.** Before a model goes out, the app checks the program answering on Ollama's port. On macOS it must be Ollama.app signed by Ollama; on Windows, Ollama signed by Ollama Inc. On Linux, the official install from ollama.com at a released version. Homebrew and self-built Ollama can't share. A KV cache squeezed below 8 bits doesn't pass either.

**Only the published model can share.** Each shared model is compared with what ollama.com publishes for its tag: same weights, same default settings, same template. Weight files are hashed once and their size is checked every 20 seconds. Copies made on this computer, renamed models, Ollama Cloud models and outdated downloads aren't offered, and the Share page says why, with the fix.

**Everyone serving a model serves the same files.** Verxl sends a request only to computers whose model passed, and only when their files match what most people sharing that model run. Older versions of the app no longer share; update to keep earning.

Desktop builds are unsigned. macOS: open once, then System Settings → Privacy & Security → Open Anyway. Windows: SmartScreen may warn.
