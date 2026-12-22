'use strict';
// FEUProxy – eduVPN der FernUni Hagen als HTTPS-Proxy mit Web-Oberfläche.
const fs = require('fs');
const http = require('http');
const https = require('https');
const config = require('./lib/config');

if (!config.domain) {
  console.error('DOMAIN ist nicht gesetzt. Bitte config.env anlegen (siehe config.env.example).');
  process.exit(1);
}
if (!fs.existsSync(config.wireproxyBin)) {
  console.error(`WireProxy fehlt unter ${config.wireproxyBin} – bitte scripts/fetch-wireproxy.sh ausführen.`);
  process.exit(1);
}

const store = require('./lib/store');
const tls = require('./lib/tls');
const tunnel = require('./lib/tunnel');
const proxy = require('./lib/proxy');
const ui = require('./lib/ui');

if (store.initialAdminPassword) {
  console.log('==============================================================');
  console.log(` Erstes Admin-Passwort für die Oberfläche: ${store.initialAdminPassword}`);
  console.log(` (auch in ${config.dataDir}/initial-admin-password.txt)`);
  console.log('==============================================================');
}

// Port für ACME-Prüfungen; alles andere wird auf die HTTPS-Oberfläche umgeleitet.
const PREFIX = '/.well-known/acme-challenge/';
http.createServer((req, res) => {
  const answer = req.url.startsWith(PREFIX) && tls.challenges.get(req.url.slice(PREFIX.length));
  if (answer) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end(answer);
  }
  res.writeHead(301, { Location: `${ui.origin}/` });
  res.end();
}).listen(config.httpPort, config.httpBind, () => {
  console.log(`[http] ACME/Umleitung auf ${config.httpBind}:${config.httpPort}`);
});

// Ein TLS-Port für beides: Proxy-Anfragen (CONNECT bzw. absolute Adresse) und Oberfläche.
let server = null;
tls.manage(({ cert, key }) => {
  if (server) {
    server.setSecureContext({ cert, key });
    console.log('[https] Zertifikat erneuert');
    return;
  }
  server = https.createServer({ cert, key, minVersion: 'TLSv1.2' }, (req, res) => {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(req.url)) {
      proxy.handleRequest(req, res).catch(() => res.destroy());
    } else {
      ui.handle(req, res);
    }
  });
  server.on('connect', (req, socket, head) => {
    proxy.handleConnect(req, socket, head).catch(() => socket.destroy());
  });
  server.on('clientError', (err, socket) => socket.destroy());
  server.listen(config.httpsPort, config.httpsBind, () => {
    console.log(`[https] Oberfläche und Proxy auf ${ui.origin}`);
  });
});

tunnel.start().catch((e) => console.error(`[tunnel] ${e.message}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    tunnel.shutdown();
    process.exit(0);
  });
}
process.on('unhandledRejection', (e) => console.error('[fehler]', e));
