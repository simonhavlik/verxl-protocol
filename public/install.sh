#!/usr/bin/env bash
# Installs or updates the Verxl app on macOS (Apple silicon) or Linux (x86_64).
#   curl -fsSL https://verxl.com/install.sh | bash
# It downloads the latest release from GitHub, checks it against the release's SHA256SUMS and installs it.
# After this the app keeps itself up to date.
set -euo pipefail

REPO="simonhavlik/verxl-protocol"
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'Verxl install stopped. %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "It needs $1, which isn't installed."; }
need curl

OS="$(uname -s)"; ARCH="$(uname -m)"
case "$OS/$ARCH" in
  Darwin/arm64) KIND=mac ;;
  Darwin/*) die "Verxl for Mac is built for Apple silicon (M1 and newer). This Mac has an Intel chip." ;;
  Linux/x86_64) KIND=linux ;;
  Linux/*) die "Verxl for Linux is built for x86_64. This computer is $ARCH." ;;
  *) die "Use https://verxl.com/install.ps1 on Windows, or download the app at https://verxl.com/products#downloads." ;;
esac

say "Finding the latest Verxl release…"
REL="$(curl -fsSL -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$REPO/releases/latest")" || die "Couldn't reach GitHub."
VERSION="$(printf '%s' "$REL" | grep -m1 '"tag_name"' | sed -E 's/.*"v?([^"]+)".*/\1/')"
[ -n "$VERSION" ] || die "Couldn't read the latest version."
if [ "$KIND" = mac ]; then FILE="Verxl-$VERSION-mac-arm64.dmg"; else FILE="Verxl-$VERSION-linux-x86_64.AppImage"; fi
BASE="https://github.com/$REPO/releases/download/v$VERSION"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
say "Downloading Verxl $VERSION…"
curl -fL --progress-bar -o "$TMP/$FILE" "$BASE/$FILE" || die "The download failed."
curl -fsSL -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS" || die "Couldn't download the checksums."
WANT="$(grep " $FILE\$" "$TMP/SHA256SUMS" | awk '{print $1}')"
[ -n "$WANT" ] || die "The release has no checksum for $FILE."
if command -v sha256sum >/dev/null 2>&1; then GOT="$(sha256sum "$TMP/$FILE" | awk '{print $1}')"; else GOT="$(shasum -a 256 "$TMP/$FILE" | awk '{print $1}')"; fi
[ "$GOT" = "$WANT" ] || die "The download doesn't match the published checksum, so nothing was installed."
say "Checksum verified."

if [ "$KIND" = mac ]; then
  DEST="/Applications"; [ -w "$DEST" ] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
  osascript -e 'quit app "Verxl"' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6; do pgrep -f "Verxl.app/Contents/MacOS/Verxl" >/dev/null || break; sleep 1; done
  pkill -f "Verxl.app/Contents/MacOS/Verxl" >/dev/null 2>&1 || true; sleep 1
  MNT="$TMP/mnt"; mkdir -p "$MNT"
  hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$TMP/$FILE" >/dev/null 2>&1
  rm -rf "$DEST/Verxl.app.new"
  ditto "$MNT/Verxl.app" "$DEST/Verxl.app.new"
  hdiutil detach "$MNT" -quiet || true
  rm -rf "$DEST/Verxl.app"; mv "$DEST/Verxl.app.new" "$DEST/Verxl.app"
  xattr -dr com.apple.quarantine "$DEST/Verxl.app" 2>/dev/null || true
  say "Verxl $VERSION is installed in $DEST. Opening it…"
  open "$DEST/Verxl.app"
else
  DEST="$HOME/.local/share/verxl"; BIN="$HOME/.local/bin"; mkdir -p "$DEST" "$BIN" "$HOME/.local/share/applications"
  pkill -f "$DEST/Verxl.AppImage" >/dev/null 2>&1 || true
  install -m 755 "$TMP/$FILE" "$DEST/Verxl.AppImage"
  ln -sf "$DEST/Verxl.AppImage" "$BIN/verxl"
  cat > "$HOME/.local/share/applications/verxl.desktop" <<DESK
[Desktop Entry]
Name=Verxl
Comment=Chat, code, routes and model sharing
Exec=$DEST/Verxl.AppImage %U
Terminal=false
Type=Application
Categories=Development;
DESK
  say "Verxl $VERSION is installed. Start it from your app menu or with: verxl"
  case ":$PATH:" in *":$BIN:"*) ;; *) echo "(Add $BIN to your PATH to use the verxl command.)" ;; esac
  if ! ldconfig -p 2>/dev/null | grep -q libfuse.so.2; then echo "If it doesn't start, install FUSE 2 (for example: sudo apt install libfuse2)."; fi
  nohup "$DEST/Verxl.AppImage" >/dev/null 2>&1 &
fi
