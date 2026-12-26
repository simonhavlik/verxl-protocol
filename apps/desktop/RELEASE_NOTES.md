# Personal self-hosted models in Routes
**Use your own local model servers in personal routes.** Enable "Allow self-hosted models" on a device (in the desktop app or with `VERXL_ALLOW_LOCAL=1` on the headless node) to route your own calls to local OpenAI-compatible endpoints (`llama.cpp`, `vLLM`, `LM Studio`, custom Ollama ports) on `127.0.0.1` / `localhost`.

Public model sharing on `/share` stays strictly limited to verified official Ollama builds; self-hosted endpoints are never offered to other users.
