'use strict';
// TLS-Zertifikat: entweder aus Dateien (TLS_CERT/TLS_KEY) oder automatisch per ACME (Let's Encrypt, HTTP-01).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const dir = path.join(config.dataDir, 'tls');
const certFile = config.tlsCert || path.join(dir, 'cert.pem');
const keyFile = config.tlsKey || path.join(dir, 'key.pem');
const accountFile = path.join(dir, 'account.key');
const managed = !config.tlsCert;
const RENEW_DAYS = 30;

const challenges = new Map();   // Token -> Antwort für /.well-known/acme-challenge/
let status = { source: managed ? 'acme' : 'datei', validTo: null, error: null };

function read() {
  try {
    const cert = fs.readFileSync(certFile);
    const key = fs.readFileSync(keyFile);
    const x509 = new crypto.X509Certificate(cert);
    status.validTo = Date.parse(x509.validTo);
    return { cert, key, validTo: status.validTo, names: x509.subjectAltName || '' };
  } catch (e) {
    if (e.code !== 'ENOENT') status.error = `Zertifikat nicht lesbar: ${e.message}`;
    return null;
  }
}

async function obtain() {
  const acme = require('acme-client');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let accountKey;
  try { accountKey = fs.readFileSync(accountFile); } catch {
    accountKey = await acme.crypto.createPrivateEcdsaKey();
    fs.writeFileSync(accountFile, accountKey, { mode: 0o600 });
  }
  const client = new acme.Client({ directoryUrl: config.acmeDirectory, accountKey });
  const [key, csr] = await acme.crypto.createCsr({ altNames: [config.domain] }, await acme.crypto.createPrivateEcdsaKey());
  const cert = await client.auto({
    csr,
    email: config.acmeEmail || undefined,
    termsOfServiceAgreed: true,
    challengePriority: ['http-01'],
    challengeCreateFn: async (authz, challenge, keyAuthorization) => { challenges.set(challenge.token, keyAuthorization); },
    challengeRemoveFn: async (authz, challenge) => { challenges.delete(challenge.token); },
  });
  fs.writeFileSync(keyFile + '.tmp', key, { mode: 0o600 });
  fs.writeFileSync(certFile + '.tmp', cert, { mode: 0o600 });
  fs.renameSync(keyFile + '.tmp', keyFile);
  fs.renameSync(certFile + '.tmp', certFile);
}

/**
 * Sorgt für ein gültiges Zertifikat und ruft onChange({cert, key}) bei jedem neuen auf.
 * Versucht es bei Fehlern regelmäßig erneut.
 */
function manage(onChange) {
  let loadedValidTo = 0;

  const apply = () => {
    const current = read();
    if (current && current.validTo !== loadedValidTo && current.validTo > Date.now()) {
      loadedValidTo = current.validTo;
      onChange(current);
    }
    return current;
  };

  const check = async () => {
    let delay = 12 * 3600 * 1000;
    const current = apply();
    const fits = current && current.names.split(/,\s*/).includes(`DNS:${config.domain}`);
    const daysLeft = current ? (current.validTo - Date.now()) / 86400000 : 0;
    if (managed && (!fits || daysLeft < RENEW_DAYS)) {
      try {
        console.log(`[tls] Fordere Zertifikat für ${config.domain} an …`);
        await obtain();
        status.error = null;
        apply();
        console.log('[tls] Zertifikat erhalten');
      } catch (e) {
        status.error = `Zertifikat konnte nicht ausgestellt werden: ${e.message}`;
        console.error(`[tls] ${status.error}`);
        delay = current && daysLeft > 0 ? 6 * 3600 * 1000 : 10 * 60 * 1000;
      }
    } else if (!managed && !current) {
      console.error(`[tls] ${status.error || 'Zertifikatsdateien fehlen: ' + certFile}`);
      delay = 60 * 1000;
    }
    setTimeout(check, delay).unref();
  };
  check();
}

module.exports = { manage, challenges, status: () => status };
