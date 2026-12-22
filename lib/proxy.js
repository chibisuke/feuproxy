'use strict';
// HTTP-Proxy (CONNECT und einfache http://-Anfragen) mit Basic-Auth; ausgehend durch den Tunnel.
const http = require('http');
const crypto = require('crypto');
const tunnel = require('./tunnel');
const { state, verifyPassword } = require('./store');
const { RateLimiter } = require('./ratelimit');

const authCache = new Set();          // Hashes bereits geprüfter Authorization-Header
const failures = new RateLimiter(30, 10 * 60 * 1000);
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function resetAuthCache() {
  authCache.clear();
}

/** 'ok' | 'denied' | 'blocked' */
function checkAuth(req) {
  const ip = req.socket.remoteAddress || '';
  if (failures.blocked(ip)) return 'blocked';
  const header = req.headers['proxy-authorization'] || '';
  const m = header.match(/^Basic\s+(\S+)$/i);
  if (!m || !state.proxy) return 'denied';
  const digest = crypto.createHash('sha256').update(m[1]).digest('hex');
  if (authCache.has(digest)) return 'ok';
  const decoded = Buffer.from(m[1], 'base64').toString();
  const sep = decoded.indexOf(':');
  const user = decoded.slice(0, sep);
  const pass = decoded.slice(sep + 1);
  if (sep > 0 && user === state.proxy.user && verifyPassword(pass, state.proxy)) {
    authCache.add(digest);
    return 'ok';
  }
  failures.hit(ip);
  return 'denied';
}

function hostAllowed(host) {
  if (!state.enforceDomains) return true;
  const h = host.toLowerCase().replace(/\.$/, '');
  return state.domains.some((d) => h === d || h.endsWith('.' + d));
}

const STATUS = {
  denied: ['407 Proxy Authentication Required', 'Proxy-Authenticate: Basic realm="FEUProxy"\r\n'],
  blocked: ['429 Too Many Requests', ''],
  forbidden: ['403 Forbidden', ''],
  down: ['503 Service Unavailable', ''],
  gateway: ['502 Bad Gateway', ''],
};

function rawReply(socket, kind, message) {
  const [line, extra] = STATUS[kind];
  const body = message + '\n';
  socket.end(`HTTP/1.1 ${line}\r\n${extra}Content-Type: text/plain; charset=utf-8\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
}

function reply(res, kind, message) {
  const [line, extra] = STATUS[kind];
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' };
  if (extra) headers['Proxy-Authenticate'] = 'Basic realm="FEUProxy"';
  res.writeHead(parseInt(line, 10), headers);
  res.end(message + '\n');
}

function splitHostPort(target, defaultPort) {
  const m = target.match(/^\[([^\]]+)\](?::(\d+))?$/) || target.match(/^([^:]+)(?::(\d+))?$/);
  if (!m) return null;
  const port = m[2] ? parseInt(m[2], 10) : defaultPort;
  if (!(port > 0 && port < 65536)) return null;
  return { host: m[1], port };
}

/** CONNECT host:port – für alle https://-Ziele. */
async function handleConnect(req, client, head) {
  client.on('error', () => {});
  const auth = checkAuth(req);
  if (auth === 'denied') return rawReply(client, 'denied', 'Proxy-Anmeldung erforderlich');
  if (auth === 'blocked') return rawReply(client, 'blocked', 'Zu viele Fehlversuche');
  const target = splitHostPort(req.url, 443);
  if (!target) return rawReply(client, 'forbidden', 'Ungültiges Ziel');
  if (!hostAllowed(target.host)) return rawReply(client, 'forbidden', `${target.host} ist nicht für den Proxy freigegeben`);
  let upstream;
  try {
    upstream = await tunnel.connect(target.host, target.port);
  } catch (e) {
    return rawReply(client, e.tunnelDown ? 'down' : 'gateway', e.message);
  }
  if (client.destroyed) return upstream.destroy();
  upstream.on('error', () => client.destroy());
  client.on('error', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.on('close', () => upstream.destroy());
  client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (head && head.length) upstream.write(head);
  upstream.pipe(client);
  client.pipe(upstream);
}

/** Anfrage mit absoluter http://-Adresse. */
async function handleRequest(req, res) {
  const auth = checkAuth(req);
  if (auth === 'denied') return reply(res, 'denied', 'Proxy-Anmeldung erforderlich');
  if (auth === 'blocked') return reply(res, 'blocked', 'Zu viele Fehlversuche');
  let url;
  try { url = new URL(req.url); } catch { return reply(res, 'forbidden', 'Ungültige Adresse'); }
  if (url.protocol !== 'http:') return reply(res, 'forbidden', 'Nur http:// und CONNECT werden unterstützt');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!hostAllowed(host)) return reply(res, 'forbidden', `${host} ist nicht für den Proxy freigegeben`);
  let upstream;
  try {
    upstream = await tunnel.connect(host, parseInt(url.port || '80', 10));
  } catch (e) {
    return reply(res, e.tunnelDown ? 'down' : 'gateway', e.message);
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP_HEADERS.has(k)) headers[k] = v;
  headers.connection = 'close';
  const out = http.request({
    method: req.method,
    host,
    path: url.pathname + url.search,
    headers,
    setHost: false,
    createConnection: () => upstream,
  });
  out.on('response', (upRes) => {
    const resHeaders = {};
    for (const [k, v] of Object.entries(upRes.headers)) if (!HOP_HEADERS.has(k)) resHeaders[k] = v;
    res.writeHead(upRes.statusCode, upRes.statusMessage, resHeaders);
    upRes.pipe(res);
  });
  out.on('error', (e) => {
    upstream.destroy();
    if (!res.headersSent) reply(res, 'gateway', e.message);
    else res.destroy();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(out);
}

module.exports = { handleConnect, handleRequest, resetAuthCache };
