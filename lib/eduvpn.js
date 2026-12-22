'use strict';
// eduVPN-API v3: OAuth-Anmeldung (PKCE), Profilliste, WireGuard-Konfiguration abrufen.
// Protokoll: https://docs.eduvpn.org/server/v3/api.html
const crypto = require('crypto');
const https = require('https');
const config = require('./config');
const { state, save } = require('./store');

// Öffentliche Client-Kennung des offiziellen eduVPN-Linux-Clients. Der Server lässt dafür
// nur Weiterleitungen auf http://127.0.0.1:PORT/callback zu.
const CLIENT_ID = 'org.eduvpn.app.linux';
const edu = state.eduvpn;

class LoginRequired extends Error {
  constructor(message = 'Anmeldung bei der FernUni erforderlich') {
    super(message);
    this.loginRequired = true;
  }
}

// Eigener HTTPS-Aufruf statt fetch: Der FernUni-Server beantwortet nur TLS-Verbindungen,
// die eine ALPN-Angabe mitschicken – Nodes fetch tut das nicht in jeder Version.
function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: options.method || 'GET',
      headers: options.headers || {},
      ALPNProtocols: ['http/1.1'],
      agent: false,
      timeout: 20000,
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 1048576) req.destroy(new Error('Antwort des eduVPN-Servers ist zu groß'));
        else chunks.push(c);
      });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: { get: (name) => res.headers[name.toLowerCase()] || null },
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error('eduVPN-Server antwortet nicht (Zeitüberschreitung)')));
    req.on('error', (e) => reject(new Error(`eduVPN-Server nicht erreichbar: ${e.message}`)));
    req.end(options.body);
  });
}

async function endpoints() {
  if (edu.endpoints && edu.server === config.eduvpnServer) return edu.endpoints;
  const res = await request(`${config.eduvpnServer}/.well-known/vpn-user-portal`);
  if (!res.ok) throw new Error(`eduVPN-Server antwortet mit HTTP ${res.status}`);
  const api = (await res.json()).api?.['http://eduvpn.org/api#3'];
  if (!api) throw new Error('eduVPN-Server bietet keine API v3 an');
  for (const key of ['api_endpoint', 'authorization_endpoint', 'token_endpoint']) {
    if (!String(api[key]).startsWith('https://')) throw new Error('Ungültige Server-Auskunft');
  }
  edu.server = config.eduvpnServer;
  edu.endpoints = api;
  save();
  return api;
}

/** Startet die Anmeldung und liefert die Adresse, die im Browser geöffnet werden muss. */
async function beginLogin() {
  const api = await endpoints();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const pending = {
    state: crypto.randomBytes(32).toString('base64url'),
    verifier,
    redirectUri: `http://127.0.0.1:${49152 + crypto.randomInt(16000)}/callback`,
    created: Date.now(),
  };
  edu.pending = pending;
  save();
  const url = new URL(api.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: pending.redirectUri,
    response_type: 'code',
    scope: 'config',
    state: pending.state,
    code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  }).toString();
  return url.toString();
}

async function tokenRequest(params) {
  const api = await endpoints();
  const res = await request(api.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const err = new Error(`Token-Anfrage abgelehnt: ${body.error_description || body.error || 'HTTP ' + res.status}`);
    err.rejected = res.status >= 400 && res.status < 500;
    throw err;
  }
  edu.token = {
    access: body.access_token,
    refresh: body.refresh_token || params.refresh_token,
    expiresAt: Date.now() + (body.expires_in || 3600) * 1000,
  };
  save();
}

/** Schließt die Anmeldung mit der aus der Adresszeile kopierten Callback-Adresse ab. */
async function finishLogin(callbackUrl) {
  const pending = edu.pending;
  if (!pending) throw new Error('Keine Anmeldung offen – bitte zuerst „Anmeldung starten“.');
  let url;
  try { url = new URL(String(callbackUrl).trim()); } catch { throw new Error('Das ist keine gültige Adresse.'); }
  const q = url.searchParams;
  if (q.get('error')) throw new Error(`Anmeldung abgelehnt: ${q.get('error_description') || q.get('error')}`);
  if (!q.get('code')) throw new Error('In der Adresse fehlt der Parameter „code“.');
  if (q.get('state') !== pending.state) throw new Error('Die Adresse gehört nicht zur zuletzt gestarteten Anmeldung.');
  await tokenRequest({
    grant_type: 'authorization_code',
    code: q.get('code'),
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  });
  delete edu.pending;
  save();
}

async function accessToken() {
  if (!edu.token) throw new LoginRequired();
  if (edu.token.expiresAt - Date.now() > 60000) return edu.token.access;
  if (!edu.token.refresh) { delete edu.token; save(); throw new LoginRequired(); }
  try {
    await tokenRequest({ grant_type: 'refresh_token', refresh_token: edu.token.refresh, scope: 'config' });
  } catch (e) {
    if (e.rejected) {
      delete edu.token;
      save();
      throw new LoginRequired('Die FernUni-Sitzung ist abgelaufen – bitte neu anmelden.');
    }
    throw e;
  }
  return edu.token.access;
}

async function api(pathname, options = {}) {
  const base = (await endpoints()).api_endpoint;
  const res = await request(`${base}${pathname}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${await accessToken()}` },
  });
  if (res.status === 401) {
    delete edu.token;
    save();
    throw new LoginRequired('Die FernUni-Sitzung ist nicht mehr gültig – bitte neu anmelden.');
  }
  return res;
}

/** Liste der VPN-Profile, die das Konto nutzen darf. */
async function profiles() {
  const res = await api('/info');
  if (!res.ok) throw new Error(`Profilliste nicht abrufbar (HTTP ${res.status})`);
  const list = (await res.json()).info?.profile_list || [];
  edu.profiles = list.map((p) => ({
    id: p.profile_id,
    name: typeof p.display_name === 'string' ? p.display_name : Object.values(p.display_name || {})[0] || p.profile_id,
    wireguard: !p.vpn_proto_list || p.vpn_proto_list.includes('wireguard'),
    defaultGateway: !!p.default_gateway,
  }));
  save();
  return edu.profiles;
}

function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const b64 = (v) => Buffer.from(v, 'base64url').toString('base64');
  return { privateKey: b64(privateKey.export({ format: 'jwk' }).d), publicKey: b64(publicKey.export({ format: 'jwk' }).x) };
}

/** Meldet eine WireGuard-Verbindung an und liefert Konfiguration samt Ablaufzeit. */
async function connect() {
  const list = await profiles();
  const usable = list.filter((p) => p.wireguard);
  if (!list.length) throw new Error('Für dieses Konto ist kein VPN-Profil freigeschaltet.');
  if (!usable.length) throw new Error('Der Server bietet für dieses Konto nur OpenVPN an – WireProxy braucht WireGuard.');
  const profile = usable.find((p) => p.id === edu.profileId) || usable[0];
  edu.profileId = profile.id;

  const keys = generateKeyPair();
  const res = await api('/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/x-wireguard-profile' },
    body: new URLSearchParams({ profile_id: profile.id, public_key: keys.publicKey, prefer_tcp: 'no' }).toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 200);
    try { detail = JSON.parse(text).error || detail; } catch { /* kein JSON */ }
    throw new Error(`Verbindungsaufbau abgelehnt: ${detail}`);
  }
  if (!(res.headers.get('content-type') || '').startsWith('application/x-wireguard-profile')) {
    throw new Error('Der Server hat kein WireGuard-Profil geliefert (vermutlich nur OpenVPN verfügbar).');
  }
  const expires = Date.parse(res.headers.get('expires') || '');
  const wg = {
    privateKey: keys.privateKey,
    profile: text,
    profileId: profile.id,
    createdAt: Date.now(),
    expiresAt: Number.isFinite(expires) ? expires : Date.now() + 12 * 3600 * 1000,
  };
  return wg;
}

async function disconnect() {
  if (!edu.token) return;
  try { await api('/disconnect', { method: 'POST' }); } catch { /* beim Abmelden unkritisch */ }
}

function forget() {
  delete edu.token;
  delete edu.pending;
  delete edu.wg;
  save();
}

module.exports = { beginLogin, finishLogin, profiles, connect, disconnect, forget, LoginRequired };
