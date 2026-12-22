'use strict';
// Verwaltet den WireProxy-Prozess und hält die eduVPN-Verbindung aktuell.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const eduvpn = require('./eduvpn');
const { state, save } = require('./store');
const { socksConnect } = require('./socks');

const confFile = path.join(config.dataDir, 'wireproxy.conf');
const RENEW_BEFORE_MS = 10 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

let child = null;
let socksPort = 0;
let wanted = false;        // Soll WireProxy laufen?
let restartTimer = null;
let busy = null;           // laufender Verbindungsaufbau
let lastAttempt = 0;
let lastError = null;
const logLines = [];

function log(line) {
  const text = `${new Date().toISOString()} ${line}`;
  logLines.push(text);
  if (logLines.length > 60) logLines.shift();
  console.log(`[tunnel] ${line}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Liest das vom Server gelieferte WireGuard-Profil und baut daraus die WireProxy-Konfiguration. */
function buildConfig(wg, port) {
  const sections = { interface: {}, peer: {} };
  let current = null;
  for (const raw of wg.profile.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const head = line.match(/^\[(\w+)\]$/);
    if (head) { current = sections[head[1].toLowerCase()] || null; continue; }
    const kv = line.match(/^(\w+)\s*=\s*(.+)$/);
    if (kv && current) current[kv[1].toLowerCase()] = kv[2].trim();
  }
  const i = sections.interface;
  const p = sections.peer;
  if (!i.address || !p.publickey || !p.endpoint) throw new Error('WireGuard-Profil des Servers ist unvollständig');
  const out = ['[Interface]', `PrivateKey = ${wg.privateKey}`, `Address = ${i.address}`];
  if (i.dns) out.push(`DNS = ${i.dns}`);
  if (i.mtu) out.push(`MTU = ${i.mtu}`);
  out.push('', '[Peer]', `PublicKey = ${p.publickey}`);
  if (p.presharedkey) out.push(`PresharedKey = ${p.presharedkey}`);
  out.push(`AllowedIPs = ${p.allowedips || '0.0.0.0/0, ::/0'}`, `Endpoint = ${p.endpoint}`, 'PersistentKeepalive = 25');
  out.push('', '[Socks5]', `BindAddress = 127.0.0.1:${port}`, `Username = ${state.socks.user}`, `Password = ${state.socks.pass}`, '');
  return { text: out.join('\n'), allowedIPs: p.allowedips || '', dns: i.dns || '', address: i.address };
}

function killChild() {
  clearTimeout(restartTimer);
  if (!child) return;
  const c = child;
  child = null;
  c.removeAllListeners('exit');
  c.kill('SIGTERM');
  setTimeout(() => { if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL'); }, 3000).unref();
}

async function spawnWireproxy() {
  killChild();
  const wg = state.eduvpn.wg;
  if (!wg || !wanted) return;
  socksPort = await freePort();
  const built = buildConfig(wg, socksPort);
  fs.writeFileSync(confFile, built.text, { mode: 0o600 });
  const c = spawn(config.wireproxyBin, ['-c', confFile], { stdio: ['ignore', 'pipe', 'pipe'] });
  child = c;
  const startedAt = Date.now();
  const onOutput = (data) => {
    for (const line of String(data).split('\n')) {
      // Die DEBUG-Meldungen von wireguard-go sind zu geschwätzig für das Protokoll.
      if (line.trim() && !/^DEBUG:/.test(line.trim())) log(`wireproxy: ${line.trim()}`);
    }
  };
  c.stdout.on('data', onOutput);
  c.stderr.on('data', onOutput);
  c.on('error', (e) => { lastError = `WireProxy lässt sich nicht starten: ${e.message}`; log(lastError); });
  c.on('exit', (code, signal) => {
    if (child !== c) return;
    child = null;
    log(`WireProxy beendet (Code ${code}, Signal ${signal})`);
    if (wanted) {
      const delay = Date.now() - startedAt < 10000 ? 15000 : 2000;
      restartTimer = setTimeout(() => spawnWireproxy().catch((e) => log(e.message)), delay);
    }
  });
  log(`WireProxy gestartet (Profil ${wg.profileId}, gültig bis ${new Date(wg.expiresAt).toISOString()})`);
}

/** Holt eine frische WireGuard-Konfiguration vom eduVPN-Server und startet WireProxy damit. */
function establish() {
  if (busy) return busy;
  lastAttempt = Date.now();
  busy = (async () => {
    try {
      const wg = await eduvpn.connect();
      state.eduvpn.wg = wg;
      save();
      wanted = true;
      lastError = null;
      await spawnWireproxy();
    } catch (e) {
      lastError = e.message;
      log(`Verbindungsaufbau fehlgeschlagen: ${e.message}`);
      throw e;
    } finally {
      busy = null;
    }
  })();
  return busy;
}

/** Beim Dienststart: vorhandene Konfiguration weiterverwenden oder neu aufbauen. */
async function start() {
  const wg = state.eduvpn.wg;
  if (wg && wg.expiresAt - Date.now() > 60000) {
    wanted = true;
    await spawnWireproxy();
  } else if (state.eduvpn.token) {
    await establish().catch(() => {});
  }
}

/** Minütliche Kontrolle: rechtzeitig verlängern, abgelaufene Verbindung beenden. */
async function tick() {
  const wg = state.eduvpn.wg;
  const now = Date.now();
  if (wg && now >= wg.expiresAt) {
    log('WireGuard-Konfiguration abgelaufen');
    wanted = false;
    killChild();
    delete state.eduvpn.wg;
    save();
  }
  const current = state.eduvpn.wg;
  const due = !current || (current.expiresAt - now < RENEW_BEFORE_MS && !current.renewFutile);
  if (due && state.eduvpn.token && !busy && now - lastAttempt > RETRY_MS) {
    const before = current?.expiresAt || 0;
    try {
      await establish();
      // Liefert der Server keine längere Laufzeit, endet die FernUni-Sitzung zu diesem
      // Zeitpunkt – weitere Versuche würden den Tunnel nur unnötig unterbrechen.
      if (before && state.eduvpn.wg.expiresAt <= before + 60000) {
        state.eduvpn.wg.renewFutile = true;
        save();
      }
    } catch { /* bereits protokolliert; alter Tunnel läuft bis zum Ablauf weiter */ }
  }
}

async function logout() {
  wanted = false;
  killChild();
  await eduvpn.disconnect();
  eduvpn.forget();
  lastError = null;
  log('Von eduVPN abgemeldet');
}

function running() {
  return !!child && child.exitCode === null;
}

function socksOptions() {
  if (!running()) return null;
  return { port: socksPort, user: state.socks.user, pass: state.socks.pass };
}

/** Öffnet eine Verbindung durch den Tunnel. */
function connect(host, port) {
  const opts = socksOptions();
  if (!opts) return Promise.reject(Object.assign(new Error('VPN-Tunnel ist nicht aktiv'), { tunnelDown: true }));
  return socksConnect(opts, host, port);
}

async function test(host = config.testHost) {
  const started = Date.now();
  const sock = await connect(host, 443);
  sock.destroy();
  return { host, ms: Date.now() - started };
}

function status() {
  const edu = state.eduvpn;
  const wg = edu.wg;
  let details = null;
  if (wg) {
    try {
      const b = buildConfig(wg, 0);
      details = { address: b.address, dns: b.dns, allowedIPs: b.allowedIPs };
    } catch { /* unvollständiges Profil */ }
  }
  return {
    running: running(),
    loggedIn: !!edu.token,
    loginPending: !!edu.pending,
    connecting: !!busy,
    expiresAt: wg?.expiresAt || null,
    connectedSince: wg?.createdAt || null,
    profileId: edu.profileId || null,
    profiles: edu.profiles || [],
    details,
    lastError,
    log: logLines.slice(-25),
  };
}

function shutdown() {
  wanted = false;
  killChild();
}

setInterval(() => tick().catch((e) => log(e.message)), 60000).unref();

module.exports = { start, establish, logout, connect, test, status, shutdown, running };
