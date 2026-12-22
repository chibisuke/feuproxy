#!/bin/sh
# Richtet FEUProxy als systemd-Benutzerdienst ein und startet ihn.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)" || { echo "node nicht gefunden" >&2; exit 1; }
[ -f "$ROOT/config.env" ] || { echo "config.env fehlt – bitte aus config.env.example anlegen." >&2; exit 1; }
[ -x "$ROOT/bin/wireproxy" ] || sh "$ROOT/scripts/fetch-wireproxy.sh"
[ -d "$ROOT/node_modules" ] || (cd "$ROOT" && npm install --omit=dev --no-audit --no-fund)

UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/feuproxy.service" <<EOF
[Unit]
Description=FEUProxy – eduVPN der FernUni Hagen als HTTPS-Proxy
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$ROOT
ExecStart=$NODE $ROOT/server.js
Restart=always
RestartSec=5
NoNewPrivileges=yes
UMask=0077

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable feuproxy.service
systemctl --user restart feuproxy.service
if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != "yes" ]; then
  echo "Hinweis: Damit der Dienst ohne Anmeldung läuft: sudo loginctl enable-linger $(id -un)"
fi
echo "Dienst gestartet. Protokoll: journalctl --user -u feuproxy -f"
