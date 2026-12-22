#!/bin/sh
# Lädt das WireProxy-Binary nach bin/wireproxy (Version unten festgelegt).
set -eu
VERSION="${WIREPROXY_VERSION:-v1.1.3}"
case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "Nicht unterstützte Architektur: $(uname -m)" >&2; exit 1 ;;
esac
DEST="$(cd "$(dirname "$0")/.." && pwd)/bin"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
URL="https://github.com/windtf/wireproxy/releases/download/${VERSION}/wireproxy_linux_${ARCH}.tar.gz"
echo "Lade $URL"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL -o "$TMP/wireproxy.tar.gz" "$URL"
else
  wget -q -O "$TMP/wireproxy.tar.gz" "$URL"
fi
tar -xzf "$TMP/wireproxy.tar.gz" -C "$TMP" wireproxy
mkdir -p "$DEST"
install -m 0755 "$TMP/wireproxy" "$DEST/wireproxy"
"$DEST/wireproxy" --version
