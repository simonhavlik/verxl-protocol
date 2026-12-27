#!/usr/bin/env bash
# Installs or updates the headless Verxl server node (no GUI, systemd --user service).
#   curl -fsSL https://verxl.com/install-server.sh | bash
# Optional env:
#   VERXL_API_KEY=vrxl_live_…  (skips interactive prompt)
#   VERXL_NODE_NAME=my-server  (default: hostname)
#   VERXL_ALLOW_LOCAL=1        (default: 1 — allow personal routes to call localhost/127.0.0.1 OpenAI servers)
#   VERXL_CODE=1               (default: 1 — install pi coding agent so this server appears in Verxl Code)
set -euo pipefail

REPO="simonhavlik/verxl-protocol"
RAW="https://raw.githubusercontent.com/$REPO/main/apps/desktop"
DEST="${VERXL_SERVER_DIR:-$HOME/.local/share/verxl-server}"
CONF_DIR="$HOME/.config/verxl"
KEY_FILE="$CONF_DIR/node.key"
BIN_DIR="$HOME/.local/bin"
SVC_DIR="$HOME/.config/systemd/user"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'Verxl server install stopped. %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "Needs $1, which isn't installed."; }
need curl
need node

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || die "Needs Node 22 or newer (found $(node -v))."

mkdir -p "$DEST" "$CONF_DIR" "$BIN_DIR" "$SVC_DIR" "$SVC_DIR/verxl-node.service.d"

say "Downloading headless Verxl server node…"
for f in verxl-node.cjs node-egress.cjs agent-host.cjs provider.cjs package.json; do
  curl -fsSL "$RAW/$f" -o "$DEST/$f" || die "Couldn't download $f."
done
chmod +x "$DEST/verxl-node.cjs"

if [ "${VERXL_CODE:-1}" != "0" ] && command -v npm >/dev/null 2>&1; then
  if [ ! -d "$DEST/node_modules/@mariozechner/pi-coding-agent" ] && ! command -v pi >/dev/null 2>&1; then
    say "Installing Verxl Code agent (pi) for remote coding on this server…"
    (cd "$DEST" && npm install --no-save --omit=dev @mariozechner/pi-coding-agent >/dev/null 2>&1) || echo "Note: couldn't install pi (routes still work; re-run 'verxl-server code on' later)."
  fi
fi

# Configure API key if not already saved
if [ -n "${VERXL_API_KEY:-}" ]; then
  umask 077
  printf '%s\n' "$VERXL_API_KEY" > "$KEY_FILE"
  chmod 600 "$KEY_FILE"
elif [ ! -s "$KEY_FILE" ]; then
  if [ -t 0 ]; then
    printf "Paste your Verxl API key (vrxl_live_…, from https://verxl.com/console): "
    read -r KEY_IN
    [ -n "$KEY_IN" ] || die "An API key is required."
    umask 077
    printf '%s\n' "$KEY_IN" > "$KEY_FILE"
    chmod 600 "$KEY_FILE"
  else
    die "Pass VERXL_API_KEY=vrxl_live_… when running non-interactively (or save it to $KEY_FILE)."
  fi
fi

NODE_NAME="${VERXL_NODE_NAME:-$(hostname -s 2>/dev/null || hostname)}"
ALLOW_LOCAL="${VERXL_ALLOW_LOCAL:-1}"
CODE_ON="${VERXL_CODE:-1}"

cat > "$SVC_DIR/verxl-node.service" <<UNIT
[Unit]
Description=Verxl headless server node (routes, self-hosted models & remote Code)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$DEST
Environment=VERXL_API_KEY_FILE=%h/.config/verxl/node.key
Environment=VERXL_NODE_NAME=$NODE_NAME
ExecStart=$(command -v node) $DEST/verxl-node.cjs
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

cat > "$SVC_DIR/verxl-node.service.d/settings.conf" <<CONF
[Service]
Environment=VERXL_ALLOW_LOCAL=$ALLOW_LOCAL
Environment=VERXL_CODE=$CODE_ON
CONF

cat > "$BIN_DIR/verxl-server" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
SVC="verxl-node.service"
DROP="$HOME/.config/systemd/user/verxl-node.service.d/settings.conf"
mkdir -p "$(dirname "$DROP")"

set_env() {
  local key="$1" val="$2"
  touch "$DROP"
  python3 - "$DROP" "$key" "$val" <<'PY'
import sys
p, k, v = sys.argv[1:4]
lines = [l for l in open(p).read().splitlines() if l.strip() and not l.startswith(f"Environment={k}=")]
if not any(l.strip() == "[Service]" for l in lines):
    lines.insert(0, "[Service]")
lines.append(f"Environment={k}={v}")
open(p, "w").write("\n".join(lines) + "\n")
PY
  systemctl --user daemon-reload
  systemctl --user restart "$SVC"
  echo "Set $key=$val and restarted $SVC."
}

case "${1:-status}" in
  status)   systemctl --user status "$SVC" --no-pager -n 15 ;;
  start)    systemctl --user start "$SVC"; systemctl --user status "$SVC" --no-pager -n 5 ;;
  stop)     systemctl --user stop "$SVC"; echo "Stopped $SVC." ;;
  restart)  systemctl --user restart "$SVC"; systemctl --user status "$SVC" --no-pager -n 5 ;;
  logs)     shift; if [[ "${1:-}" == "-f" ]]; then exec journalctl --user -u "$SVC" -f; else journalctl --user -u "$SVC" -n 40 --no-pager; fi ;;
  local)    case "${2:-}" in on|1|true) set_env VERXL_ALLOW_LOCAL 1 ;; off|0|false) set_env VERXL_ALLOW_LOCAL 0 ;; *) echo "Usage: verxl-server local on|off" >&2; exit 2 ;; esac ;;
  code)     case "${2:-}" in on|1|true) set_env VERXL_CODE 1 ;; off|0|false) set_env VERXL_CODE 0 ;; *) echo "Usage: verxl-server code on|off" >&2; exit 2 ;; esac ;;
  update)   curl -fsSL https://verxl.com/install-server.sh | bash ;;
  *)        cat <<'HELP'
Usage: verxl-server <command>
  status           Show node status and recent log lines
  start|stop|restart
  logs [-f]        Show (or follow) service logs
  local on|off     Allow/disallow personal routes calling localhost/127.0.0.1 models
  code on|off      Enable/disable remote Verxl Code on this server
  update           Download latest Verxl server node and restart
HELP
            ;;
esac
CLI
chmod +x "$BIN_DIR/verxl-server"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable --now verxl-node.service
  sleep 1
  say "Verxl server node ($NODE_NAME) is live!"
  systemctl --user status verxl-node.service --no-pager -n 6 || true
  echo ""
  echo "Manage anytime with: verxl-server status | logs -f | local on|off | code on|off | update"
else
  say "Installed to $DEST. Run manually with: VERXL_API_KEY_FILE=$KEY_FILE node $DEST/verxl-node.cjs"
fi
