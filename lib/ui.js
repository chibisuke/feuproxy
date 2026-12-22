'use strict';
// Web-Oberfläche: statische Dateien, PAC-Datei und die JSON-API.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const eduvpn = require('./eduvpn');
const tunnel = require('./tunnel');
const tls = require('./tls');
const proxy = require('./proxy');
const { state, save, hashPassword, verifyPassword, token } = require('./store');
const { RateLimiter } = require('./ratelimit');

const publicDir = path.join(config.root, 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
};
const SESSION_MS = 7 * 24 * 3600 * 1000;
const sessions = new Map();
const loginFailures = new RateLimiter(8, 15 * 60 * 1000);
const origin = `https://${config.domain}${config.publicPort === 443 ? '' : ':' + config.publicPort}`;

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
};

function send(res, code, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(data);
}

class HttpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) {
      return reject(new HttpError(415, 'JSON erwartet'));
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 65536) { reject(new HttpError(413, 'Anfrage zu groß')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new HttpError(400, 'Ungültiges JSON')); }
    });
    req.on('error', reject);
  });
}

function sessionId(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)feu_sid=([\w-]+)/);
  if (!m) return null;
  const expires = sessions.get(m[1]);
  if (!expires || expires < Date.now()) { sessions.delete(m[1]); return null; }
  return m[1];
}

function cookie(value, maxAgeSeconds) {
  return `feu_sid=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

function pacFile() {
  const body = `// FEUProxy – automatische Proxy-Konfiguration
var DOMAINS = ${JSON.stringify(state.domains)};
var PROXY = "HTTPS ${config.domain}:${config.publicPort}";

function FindProxyForURL(url, host) {
  host = host.toLowerCase();
  for (var i = 0; i < DOMAINS.length; i++) {
    if (host === DOMAINS[i] || dnsDomainIs(host, "." + DOMAINS[i])) return PROXY;
  }
  return "DIRECT";
}
`;
  return body;
}

function normalizeDomains(input) {
  if (!Array.isArray(input)) throw new HttpError(400, 'Domainliste fehlt');
  const out = [];
  for (const raw of input) {
    const d = String(raw).trim().toLowerCase().replace(/^\*?\.+/, '').replace(/\.$/, '');
    if (!d) continue;
    if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(d)) {
      throw new HttpError(400, `„${raw}“ ist kein gültiger Domainname`);
    }
    if (!out.includes(d)) out.push(d);
  }
  if (out.length > 500) throw new HttpError(400, 'Zu viele Domains');
  return out;
}

function statusPayload() {
  return {
    tunnel: tunnel.status(),
    proxy: { configured: !!state.proxy, user: state.proxy?.user || '', address: `${config.domain}:${config.publicPort}` },
    domains: state.domains,
    enforceDomains: state.enforceDomains,
    pacUrl: `${origin}/pac/${state.pacToken}.pac`,
    tls: tls.status(),
    eduvpnServer: config.eduvpnServer,
    now: Date.now(),
  };
}

const routes = {
  'GET /api/status': async () => statusPayload(),

  'POST /api/eduvpn/begin': async () => ({ url: await eduvpn.beginLogin() }),

  'POST /api/eduvpn/finish': async (body) => {
    await eduvpn.finishLogin(body.callbackUrl);
    await tunnel.establish();
    return statusPayload();
  },

  'POST /api/eduvpn/profile': async (body) => {
    const known = (state.eduvpn.profiles || []).find((p) => p.id === body.profileId && p.wireguard);
    if (!known) throw new HttpError(400, 'Unbekanntes Profil');
    state.eduvpn.profileId = known.id;
    save();
    await tunnel.establish();
    return statusPayload();
  },

  'POST /api/eduvpn/logout': async () => { await tunnel.logout(); return statusPayload(); },

  'POST /api/tunnel/reconnect': async () => { await tunnel.establish(); return statusPayload(); },

  'POST /api/tunnel/test': async () => tunnel.test(),

  'POST /api/proxy/credentials': async (body) => {
    const user = String(body.user || '').trim();
    const pass = String(body.pass || '');
    if (!/^[^\s:]{1,64}$/.test(user)) throw new HttpError(400, 'Benutzername: 1–64 Zeichen, ohne Leerzeichen und Doppelpunkt');
    if (!pass || pass.length > 128) throw new HttpError(400, 'Bitte ein Passwort angeben (höchstens 128 Zeichen)');
    state.proxy = { user, ...hashPassword(pass) };
    save();
    proxy.resetAuthCache();
    return statusPayload();
  },

  'POST /api/domains': async (body) => {
    state.domains = normalizeDomains(body.domains);
    state.enforceDomains = !!body.enforce;
    save();
    return statusPayload();
  },

  'POST /api/pac/rotate': async () => { state.pacToken = token(); save(); return statusPayload(); },

  'POST /api/admin/password': async (body) => {
    if (!verifyPassword(body.current, state.admin)) throw new HttpError(403, 'Das aktuelle Passwort stimmt nicht');
    if (!body.next || typeof body.next !== 'string') throw new HttpError(400, 'Bitte ein neues Passwort angeben');
    state.admin = hashPassword(String(body.next));
    save();
    fs.rmSync(path.join(config.dataDir, 'initial-admin-password.txt'), { force: true });
    return { ok: true };
  },
};

async function handle(req, res) {
  const pathname = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && STATIC[pathname]) {
      const [file, type] = STATIC[pathname];
      return send(res, 200, fs.readFileSync(path.join(publicDir, file)), { 'Content-Type': type });
    }
    if (req.method === 'GET' && pathname.startsWith('/pac/')) {
      const given = Buffer.from(pathname.slice(5).replace(/\.pac$/, ''));
      const expected = Buffer.from(state.pacToken);
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return send(res, 404, { error: 'Nicht gefunden' });
      return send(res, 200, pacFile(), { 'Content-Type': 'application/x-ns-proxy-autoconfig' });
    }
    if (req.method === 'POST' && pathname === '/api/login') {
      const ip = req.socket.remoteAddress || '';
      if (loginFailures.blocked(ip)) throw new HttpError(429, 'Zu viele Fehlversuche – bitte später erneut versuchen');
      const body = await readJson(req);
      if (!verifyPassword(body.password, state.admin)) {
        loginFailures.hit(ip);
        throw new HttpError(403, 'Falsches Passwort');
      }
      const sid = token(32);
      sessions.set(sid, Date.now() + SESSION_MS);
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookie(sid, SESSION_MS / 1000) });
    }
    if (req.method === 'POST' && pathname === '/api/logout') {
      sessions.delete(sessionId(req));
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
    }
    const route = routes[`${req.method} ${pathname}`];
    if (!route) return send(res, 404, { error: 'Nicht gefunden' });
    if (!sessionId(req)) return send(res, 401, { error: 'Nicht angemeldet' });
    const body = req.method === 'POST' ? await readJson(req) : {};
    return send(res, 200, await route(body));
  } catch (e) {
    if (res.headersSent) return res.destroy();
    const code = e instanceof HttpError ? e.code : 400;
    return send(res, code, { error: e.message });
  }
}

module.exports = { handle, origin };
