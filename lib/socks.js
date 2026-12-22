'use strict';
// Minimaler SOCKS5-Client (Benutzer/Passwort) für die Verbindung zum lokalen WireProxy.
const net = require('net');

const REPLY = {
  1: 'allgemeiner Fehler', 2: 'nicht erlaubt', 3: 'Netz nicht erreichbar', 4: 'Host nicht erreichbar',
  5: 'Verbindung abgelehnt', 6: 'TTL abgelaufen', 7: 'Befehl nicht unterstützt', 8: 'Adresstyp nicht unterstützt',
};

function encodeAddress(host) {
  const kind = net.isIP(host);
  if (kind === 4) return Buffer.from([1, ...host.split('.').map(Number)]);
  if (kind === 6) {
    // Über eine BlockList-freie Umwandlung: IPv6 ausschreiben.
    const [head, tail = ''] = host.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = host.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
    const buf = Buffer.alloc(17);
    buf[0] = 4;
    groups.forEach((g, i) => buf.writeUInt16BE(parseInt(g, 16), 1 + i * 2));
    return buf;
  }
  const name = Buffer.from(host);
  if (name.length > 255) throw new Error('Hostname zu lang');
  return Buffer.concat([Buffer.from([3, name.length]), name]);
}

/** Baut über den SOCKS5-Server auf 127.0.0.1 eine Verbindung zu host:port auf. */
function socksConnect({ port, user, pass }, host, destPort, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let address;
    try { address = encodeAddress(host); } catch (e) { return reject(e); }
    const sock = net.connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let stage = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('Zeitüberschreitung beim Verbindungsaufbau')), timeoutMs);
    const onClose = () => fail(new Error('Tunnel hat die Verbindung geschlossen'));

    sock.on('error', fail);
    sock.on('close', onClose);
    sock.on('connect', () => sock.write(Buffer.from([5, 1, 2])));
    sock.on('data', onData);

    function onData(chunk) {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 2) return fail(new Error('SOCKS: Anmeldeverfahren abgelehnt'));
        buf = buf.subarray(2);
        stage = 1;
        const u = Buffer.from(user);
        const p = Buffer.from(pass);
        sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return fail(new Error('SOCKS: Anmeldung fehlgeschlagen'));
        buf = buf.subarray(2);
        stage = 2;
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(destPort);
        sock.write(Buffer.concat([Buffer.from([5, 1, 0]), address, portBuf]));
      }
      if (stage === 2) {
        if (buf.length < 5) return;
        if (buf[1] !== 0) return fail(new Error(`Ziel nicht erreichbar (${REPLY[buf[1]] || 'Code ' + buf[1]})`));
        const len = buf[3] === 1 ? 10 : buf[3] === 4 ? 22 : 7 + buf[4];
        if (buf.length < len) return;
        const rest = buf.subarray(len);
        settled = true;
        clearTimeout(timer);
        sock.removeListener('data', onData);
        sock.removeListener('error', fail);
        sock.removeListener('close', onClose);
        if (rest.length) sock.unshift(rest);
        resolve(sock);
      }
    }
  });
}

module.exports = { socksConnect };
