# FEUProxy

FEUProxy macht das eduVPN der FernUniversität in Hagen als HTTPS-Proxy nutzbar. Der Dienst
läuft dauerhaft auf einem eigenen Server, hält die VPN-Verbindung und stellt davor einen
passwortgeschützten Proxy bereit. Im Browser wird nur eine Konfigurations-Adresse
eingetragen; über eine Domainliste legst du fest, welche Seiten durch das VPN laufen und
welche direkt ins Internet gehen.

Auf dem eigenen Rechner oder Handy muss dafür kein VPN-Client installiert sein.

```
Browser ──TLS──> FEUProxy :8443 ──SOCKS5 (lokal)──> WireProxy ──WireGuard──> FernUni
```

> FEUProxy ist ein privates Projekt und steht in keiner Verbindung zur FernUniversität in
> Hagen oder zum eduVPN-Projekt. Du nutzt damit deinen eigenen FernUni-Zugang; es gelten
> die Nutzungsbedingungen der Hochschule.

## Funktionen

- Anmeldung bei der FernUni über die Web-Oberfläche, mit dem normalen Hochschul-Login
- WireGuard-Tunnel ohne root-Rechte über [WireProxy](https://github.com/windtf/wireproxy)
- HTTPS-Proxy mit Benutzername und Passwort; die Verbindung zum Proxy ist TLS-verschlüsselt
- Konfigurations-Adresse (PAC) für Firefox, erzeugt aus einer Domainliste
- TLS-Zertifikat automatisch von Let's Encrypt, einschließlich Verlängerung
- Selbstständige Verlängerung der VPN-Verbindung, solange der Server es zulässt
- Betrieb als systemd-Benutzerdienst oder als Docker-Container

## Voraussetzungen

- Linux-Server (x86_64 oder arm64) mit öffentlicher Adresse
- Ein Hostname, der per DNS auf den Server zeigt
- Node.js 18 oder neuer (für den Betrieb ohne Docker)
- Port 80 für die Zertifikatsprüfung von Let's Encrypt, direkt oder über einen
  vorhandenen Webserver weitergereicht
- Ein von außen erreichbarer Port für Oberfläche und Proxy (Standard: 8443)
- Ein FernUni-Konto, für das eduVPN mit WireGuard freigeschaltet ist

## Installation als systemd-Benutzerdienst

```sh
git clone https://github.com/chibisuke/feuproxy.git
cd feuproxy
cp config.env.example config.env
```

In `config.env` den Hostnamen bei `DOMAIN` eintragen. Dann:

```sh
sh scripts/install-service.sh
```

Das Skript lädt WireProxy nach `bin/`, installiert die Node-Abhängigkeit, legt die Unit
`~/.config/systemd/user/feuproxy.service` an und startet den Dienst. Damit er auch ohne
angemeldeten Benutzer läuft, einmalig:

```sh
sudo loginctl enable-linger "$USER"
```

### Port 80 weiterreichen

Let's Encrypt prüft den Hostnamen über Port 80. Der Dienst beantwortet diese Prüfung auf
`127.0.0.1:8081`. Läuft auf dem Server bereits Caddy, genügt dieser Block in der
`Caddyfile`:

```
http://feu.example.org {
    reverse_proxy 127.0.0.1:8081
}
```

Das `http://` ist wichtig: Caddy holt für den Namen dann kein eigenes Zertifikat, sondern
reicht nur die Anfragen durch. Mit nginx entspricht das einem `server`-Block für Port 80
mit `proxy_pass http://127.0.0.1:8081;`.

Ohne vorhandenen Webserver kann der Dienst Port 80 nicht selbst öffnen, solange er ohne
root läuft. Dann entweder Docker verwenden oder ein eigenes Zertifikat über `TLS_CERT`
und `TLS_KEY` angeben.

Mit dem Abruf des Zertifikats werden die Nutzungsbedingungen von Let's Encrypt akzeptiert.

### Warum Port 8443?

Ein gewöhnlicher Webserver kann Proxy-Verkehr (`CONNECT`) nicht durchreichen, deshalb
nimmt FEUProxy die TLS-Verbindungen selbst an. Ist Port 443 schon belegt, braucht der
Dienst einen eigenen Port. Für den Browser spielt das keine Rolle, er entnimmt den Port
der Konfigurations-Adresse. Einschränkend ist es nur in Netzen, die ausgehend
ausschließlich 80 und 443 erlauben.

## Installation mit Docker

```sh
echo "DOMAIN=feu.example.org" > .env
docker compose up -d --build
docker compose logs feuproxy
```

Der Container belegt Port 80 (Zertifikatsprüfung) und 8443 (Oberfläche und Proxy). Alle
Daten liegen im Volume `feuproxy-data`. Das erste Admin-Passwort steht im Protokoll.

Die Docker-Variante ist bisher nicht im Betrieb erprobt.

## Erste Schritte

1. `https://DOMAIN:8443/` öffnen und mit dem ersten Admin-Passwort anmelden. Es steht in
   `data/initial-admin-password.txt` und im Protokoll des Dienstes.
2. **FernUni-Anmeldung:** „Anmeldeseite öffnen“ anklicken, bei der FernUni einloggen und
   den Zugriff für „eduVPN for Linux“ erlauben. Danach zeigt der Browser eine Fehlerseite
   für `127.0.0.1`. Das ist richtig so: die komplette Adresse aus der Adresszeile kopieren
   und in der Oberfläche einfügen.
3. **Proxy-Zugangsdaten** setzen. Solange keine gesetzt sind, lehnt der Proxy alles ab.
4. **Domainliste** prüfen und bei Bedarf ergänzen, zum Beispiel um Verlage, deren Inhalte
   nur aus dem Hochschulnetz erreichbar sind.
5. Die angezeigte Konfigurations-Adresse im Browser eintragen.

Das Admin-Passwort lässt sich in der Oberfläche ändern; die Datei mit dem ersten Passwort
wird dabei gelöscht.

### Warum der Umweg über 127.0.0.1?

Der eduVPN-Server lässt nur registrierte Programme zu. FEUProxy meldet sich mit der
öffentlichen Kennung des offiziellen Linux-Clients (`org.eduvpn.app.linux`) an, und für
diese erlaubt der Server ausschließlich Weiterleitungen auf `http://127.0.0.1:…/callback`.
Da der Dienst nicht auf deinem Rechner läuft, kommt die Weiterleitung dort nicht an; die
Adresse enthält aber den Anmeldecode, den der Dienst braucht.

## Browser einrichten

### Firefox (Desktop)

Einstellungen → Allgemein → Verbindungs-Einstellungen → „Automatische
Proxy-Konfigurations-Adresse“ wählen und die Adresse aus der Oberfläche eintragen. Beim
ersten Aufruf einer Seite aus der Domainliste fragt Firefox nach den Proxy-Zugangsdaten.

Nach Änderungen an der Domainliste in demselben Dialog „Neu laden“ anklicken.

### Firefox für Android

Die normale Version hat keine Proxy-Einstellungen. In **Firefox Beta** (oder Nightly) geht
es über `about:config`:

| Einstellung | Wert |
| --- | --- |
| `network.proxy.type` | `2` |
| `network.proxy.autoconfig_url` | Konfigurations-Adresse aus der Oberfläche |

Das funktioniert unabhängig vom Netz, also auch im Mobilfunk.

Als Alternative für die normale Version kommt die Erweiterung FoxyProxy in Frage (Typ
HTTPS, Hostname, Port und Zugangsdaten von Hand eintragen). Das ist nicht erprobt.

### Chrome, Edge, Safari, Samsung Internet

Diese Browser verwenden die Proxy-Einstellungen des Betriebssystems. Am Desktop lässt
sich die Konfigurations-Adresse dort eintragen; das gilt dann für das ganze System und
ist nicht erprobt. Auf Android funktioniert es nicht: Das System kennt dort nur
unverschlüsselte Proxys und nur je WLAN.

## Konfiguration

Alle Einstellungen stehen in `config.env` (oder als Umgebungsvariablen, die Vorrang
haben).

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `DOMAIN` | – | Öffentlicher Hostname. Pflicht. |
| `HTTPS_PORT` | `8443` | TLS-Port für Oberfläche und Proxy |
| `HTTPS_BIND` | `::` | Adresse, an die der TLS-Port gebunden wird |
| `HTTP_PORT` | `8081` | Port für die Zertifikatsprüfung |
| `HTTP_BIND` | `127.0.0.1` | Adresse für den Port der Zertifikatsprüfung |
| `PUBLIC_PORT` | wie `HTTPS_PORT` | Von außen sichtbarer Port, falls er abweicht |
| `ACME_EMAIL` | – | Kontaktadresse für Let's Encrypt |
| `ACME_DIRECTORY` | Let's Encrypt | Anderes ACME-Verzeichnis, etwa die Testumgebung |
| `TLS_CERT`, `TLS_KEY` | – | Eigenes Zertifikat statt Let's Encrypt |
| `EDUVPN_SERVER` | `https://eduvpn.fernuni-hagen.de` | Adresse des eduVPN-Servers |
| `DATA_DIR` | `data` | Ablage für Zustand und Zertifikat |
| `WIREPROXY_BIN` | `bin/wireproxy` | Pfad zum WireProxy-Binary |
| `TEST_HOST` | `www.fernuni-hagen.de` | Ziel für „Verbindung testen“ |

`EDUVPN_SERVER` kann auf einen anderen eduVPN-Server mit API v3 zeigen. Erprobt ist nur
der Server der FernUni Hagen.

## Betrieb

```sh
systemctl --user status feuproxy
journalctl --user -u feuproxy -f
systemctl --user restart feuproxy
```

- **Sitzungsdauer:** Die Hochschule legt fest, wie lange eine Anmeldung gilt. Die
  Oberfläche zeigt den Ablaufzeitpunkt. Der Dienst holt rechtzeitig eine neue
  WireGuard-Konfiguration; ist die Sitzung selbst abgelaufen, ist eine neue Anmeldung in
  der Oberfläche nötig.
- **Neustart:** Nach einem Neustart verwendet der Dienst die gespeicherte Konfiguration
  weiter, solange sie gültig ist.
- **Aktualisieren:** `git pull`, danach `sh scripts/install-service.sh`. Das Skript
  schreibt auch den Pfad zu Node neu in die Unit, falls er sich geändert hat.
- **Sichern:** Der Ordner `data/` enthält alles, was den Dienst ausmacht.
- **Admin-Passwort vergessen:** Dienst stoppen, in `data/state.json` den Eintrag `admin`
  löschen, Dienst starten. Er erzeugt dann ein neues erstes Passwort.

## Sicherheit

- Der Proxy ist aus dem Internet erreichbar und nur durch Benutzername und Passwort
  geschützt. Ein langes, zufälliges Passwort ist sinnvoll; die Oberfläche kann eines
  erzeugen.
- Wiederholte Fehlversuche führen zu einer zeitweisen Sperre der Absenderadresse, sowohl
  am Proxy als auch an der Oberfläche.
- Ist „Proxy lehnt Ziele außerhalb dieser Liste ab“ aktiv (Standard), erreicht auch
  jemand mit gültigen Zugangsdaten nur die Domains aus der Liste.
- Passwörter werden als scrypt-Hash gespeichert. `data/state.json` enthält die
  Zugangstoken für eduVPN und den WireGuard-Schlüssel und ist nur für den Dienstbenutzer
  lesbar.
- Die Konfigurations-Adresse enthält einen geheimen Schlüssel, damit die Domainliste
  nicht öffentlich abrufbar ist. Sie lässt sich in der Oberfläche neu erzeugen.
- Wer die Zugangsdaten des Proxys kennt, surft mit deiner FernUni-Kennung. Gib sie nicht
  weiter.

## Fehlersuche

| Beobachtung | Ursache und Abhilfe |
| --- | --- |
| Oberfläche nicht erreichbar, im Protokoll steht „Zertifikat konnte nicht ausgestellt werden“ | Port 80 kommt nicht beim Dienst an oder der DNS-Eintrag fehlt. Der Dienst versucht es alle 10 Minuten erneut. |
| „Der Server bietet für dieses Konto nur OpenVPN an“ | Für das Konto ist kein WireGuard-Profil freigeschaltet. WireProxy kann kein OpenVPN. |
| Browser fragt immer wieder nach Zugangsdaten | Benutzername oder Passwort stimmen nicht, oder die Adresse ist nach zu vielen Fehlversuchen gesperrt (10 Minuten). |
| „… ist nicht für den Proxy freigegeben“ | Die Domain fehlt in der Liste. |
| Seiten aus der Liste laden nicht, „Verbindung testen“ klappt | Das VPN-Profil leitet nur bestimmte Netze durch den Tunnel (siehe „Geroutete Netze“ in der Oberfläche); das Ziel gehört nicht dazu. |
| „eduVPN-Server antwortet nicht“ | Der FernUni-Server ist nicht erreichbar. Er beantwortet nur TLS-Verbindungen mit ALPN-Angabe; FEUProxy schickt sie mit, eigene Tests mit `openssl s_client` brauchen dafür `-alpn http/1.1`. |

## Aufbau

| Datei | Aufgabe |
| --- | --- |
| `server.js` | Start, TLS-Port, Port für die Zertifikatsprüfung |
| `lib/eduvpn.js` | eduVPN-API v3: Anmeldung (OAuth mit PKCE), Profile, WireGuard-Konfiguration |
| `lib/tunnel.js` | Startet und überwacht WireProxy, verlängert die Verbindung |
| `lib/proxy.js` | HTTP-Proxy mit Anmeldung und Domainprüfung |
| `lib/socks.js` | SOCKS5-Client für die Strecke zu WireProxy |
| `lib/tls.js` | Zertifikat per ACME oder aus Dateien |
| `lib/ui.js`, `public/` | Web-Oberfläche, API und Konfigurations-Adresse |
| `lib/store.js` | Zustand in `data/state.json` |

Einzige Laufzeit-Abhängigkeit neben Node.js ist
[acme-client](https://github.com/publishlab/node-acme-client) für den Zertifikatsabruf.
WireProxy wird als fertiges Binary geladen; die Version ist in
`scripts/fetch-wireproxy.sh` festgelegt.

## Grenzen

- Nur WireGuard, kein OpenVPN.
- Ein Konto, ein Satz Proxy-Zugangsdaten: gedacht für eine Person.
- Der Proxy leitet `CONNECT` (alle `https://`-Seiten) und einfache `http://`-Anfragen
  weiter, aber keine WebSockets über unverschlüsseltes `http://`.
- Die Domainliste kennt nur Domainnamen mit ihren Subdomains, keine IP-Adressen oder
  Pfade.

## Lizenz

[MIT](LICENSE)
