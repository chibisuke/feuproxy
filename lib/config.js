'use strict';
// Konfiguration: Umgebungsvariablen, ergänzt durch config.env im Projektordner.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

function loadEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
loadEnvFile(process.env.CONFIG_FILE || path.join(root, 'config.env'));

const env = process.env;
const httpsPort = parseInt(env.HTTPS_PORT || '8443', 10);

module.exports = {
  root,
  domain: (env.DOMAIN || '').trim().toLowerCase(),
  httpsPort,
  httpsBind: env.HTTPS_BIND || '::',
  httpPort: parseInt(env.HTTP_PORT || '8081', 10),
  httpBind: env.HTTP_BIND || '127.0.0.1',
  publicPort: parseInt(env.PUBLIC_PORT || String(httpsPort), 10),
  acmeEmail: env.ACME_EMAIL || '',
  acmeDirectory: env.ACME_DIRECTORY || 'https://acme-v02.api.letsencrypt.org/directory',
  tlsCert: env.TLS_CERT || '',
  tlsKey: env.TLS_KEY || '',
  eduvpnServer: (env.EDUVPN_SERVER || 'https://eduvpn.fernuni-hagen.de').replace(/\/+$/, ''),
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),
  wireproxyBin: path.resolve(root, env.WIREPROXY_BIN || 'bin/wireproxy'),
  testHost: env.TEST_HOST || 'www.fernuni-hagen.de',
};
