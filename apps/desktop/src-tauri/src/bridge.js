(() => {
  if (typeof window === "undefined" || window.location.origin !== "https://verxl.com") return;
  if (window.verxlNative) return;
  const invoke = (cmd, args) => {
    const t = window.__TAURI__;
    if (!t || !t.core || !t.core.invoke) return Promise.reject(new Error("Verxl bridge unavailable"));
    return t.core.invoke(cmd, args || {});
  };
  const listen = (eventName, fn) => {
    let off = null;
    let cancelled = false;
    const t = window.__TAURI__;
    if (t && t.event && t.event.listen) {
      t.event.listen(eventName, (ev) => {
        try { fn(ev.payload); } catch {}
      }).then((unlisten) => {
        if (cancelled) { try { unlisten(); } catch {} }
        else off = unlisten;
      }).catch(() => {});
    }
    return () => { cancelled = true; if (off) { try { off(); } catch {} } };
  };

  window.verxlNative = {
    platform: "__VERXL_PLATFORM__",
    update: {
      info: () => invoke("verxl_update_info"),
      check: () => invoke("verxl_update_check"),
      onState: (fn) => listen("verxl:update-state", fn),
    },
    request: (req) => invoke("verxl_provider_request", { req }),
    node: {
      signin: (token) => invoke("verxl_node_signin", { token: String(token || "") }),
      signout: () => invoke("verxl_node_signout"),
      savedToken: () => invoke("verxl_node_saved_token"),
      saveChatSig: (keyId, sig) => invoke("verxl_chat_sig_save", { keyId: String(keyId || ""), sig: String(sig || "") }),
      loadChatSig: (keyId) => invoke("verxl_chat_sig_load", { keyId: String(keyId || "") }),
      clearChatSigs: () => invoke("verxl_chat_sig_clear"),
      info: () => invoke("verxl_node_info"),
    },
    provider: {
      info: () => invoke("verxl_provider_info"),
      start: () => invoke("verxl_provider_start"),
      install: () => invoke("verxl_provider_install"),
      pull: (tag) => invoke("verxl_provider_pull", { tag: String(tag) }),
      cancel: (tag) => invoke("verxl_provider_cancel", { tag: String(tag) }),
      remove: (tag) => invoke("verxl_provider_remove", { tag: String(tag) }),
      share: (patch) => invoke("verxl_provider_share", { patch: patch || {} }),
      recheck: () => invoke("verxl_provider_recheck"),
      onProgress: (fn) => listen("verxl:provider-progress", fn),
    },
    agent: {
      pickFolder: () => invoke("verxl_agent_pick_folder"),
      start: (opts) => invoke("verxl_agent_start", { opts: opts || {} }),
      send: (line) => { void invoke("verxl_agent_send", { line: String(line) }).catch(() => {}); },
      stop: () => invoke("verxl_agent_stop"),
      info: () => invoke("verxl_agent_info"),
      settings: (patch) => invoke("verxl_agent_settings", { patch: patch || {} }),
      sessions: (cwd) => invoke("verxl_agent_sessions", { cwd: String(cwd || "") }),
      onRecord: (fn) => listen("verxl:agent-record", fn),
    },
  };
})();
