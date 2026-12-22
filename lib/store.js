'use strict';
// Persistenter Zustand in DATA_DIR/state.json (nur für den Dienstbenutzer lesbar).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const file = path.join(config.dataDir, 'state.json');
fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });

let state;
try {
  state = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw new Error(`state.json ist nicht lesbar: ${e.message}`);
  state = {};
}

function save() {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string') return false;
  const a = Buffer.from(hashPassword(password, stored.salt).hash, 'hex');
  const b = Buffer.from(stored.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const token = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

// Grundausstattung beim ersten Start.
let initialAdminPassword = null;
if (!state.admin) {
  initialAdminPassword = token(15);
  state.admin = hashPassword(initialAdminPassword);
  const pwFile = path.join(config.dataDir, 'initial-admin-password.txt');
  fs.writeFileSync(pwFile, initialAdminPassword + '\n', { mode: 0o600 });
}
if (!state.pacToken) state.pacToken = token();
if (!state.domains) state.domains = ['fernuni-hagen.de', 'fernuni.de'];
if (state.enforceDomains === undefined) state.enforceDomains = true;
if (!state.socks) state.socks = { user: 'feuproxy', pass: token() };
if (!state.eduvpn) state.eduvpn = {};
save();

module.exports = { state, save, hashPassword, verifyPassword, token, initialAdminPassword };
