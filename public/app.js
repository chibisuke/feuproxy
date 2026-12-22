'use strict';
const $ = (id) => document.getElementById(id);
let formsFilled = false;

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { showLogin(); throw new Error('Bitte anmelden'); }
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}

function msg(id, text, kind) {
  const el = $(id);
  el.textContent = text || '';
  el.className = 'msg' + (kind ? ' ' + kind : '');
}

/** Führt eine Aktion aus, sperrt solange den Knopf und zeigt Erfolg oder Fehler an. */
async function run(button, msgId, action, okText) {
  button.disabled = true;
  msg(msgId, 'Bitte warten …');
  try {
    const result = await action();
    msg(msgId, typeof okText === 'function' ? okText(result) : okText, 'ok');
    return result;
  } catch (e) {
    msg(msgId, e.message, 'bad');
    return null;
  } finally {
    button.disabled = false;
  }
}

function showLogin() {
  $('app').hidden = true;
  $('logout').hidden = true;
  $('login').hidden = false;
}

function fmtDate(ms) {
  return new Date(ms).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
}

function fmtRemaining(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 90) return `${min} Minuten`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} Stunden`;
  return `${Math.round(h / 24)} Tagen`;
}

function render(s) {
  $('login').hidden = true;
  $('app').hidden = false;
  $('logout').hidden = false;

  const t = s.tunnel;
  let dot = 'bad';
  let title = 'Nicht mit eduVPN verbunden';
  let sub = 'Bitte unten bei der FernUni anmelden.';
  if (t.running) {
    dot = 'ok';
    title = 'VPN-Tunnel aktiv';
    sub = `Gültig bis ${fmtDate(t.expiresAt)} (noch ${fmtRemaining(t.expiresAt - s.now)}).`;
    if (!t.loggedIn) sub += ' Danach ist eine neue FernUni-Anmeldung nötig.';
  } else if (t.connecting) {
    dot = 'wait';
    title = 'Verbindung wird aufgebaut …';
    sub = '';
  } else if (t.loggedIn) {
    title = 'Angemeldet, aber Tunnel nicht aktiv';
    sub = t.lastError || 'Der Tunnel wird in Kürze erneut gestartet.';
  } else if (t.lastError) {
    sub = t.lastError;
  }
  $('tunnel-dot').className = 'dot ' + dot;
  $('tunnel-title').textContent = title;
  $('tunnel-sub').textContent = sub;

  const dl = $('tunnel-details');
  dl.replaceChildren();
  const rows = [];
  const profile = t.profiles.find((p) => p.id === t.profileId);
  if (t.running && profile) rows.push(['Profil', profile.name]);
  if (t.running && t.details) {
    rows.push(['Tunnel-Adresse', t.details.address]);
    if (t.details.dns) rows.push(['DNS', t.details.dns]);
    rows.push(['Geroutete Netze', t.details.allowedIPs || 'alle']);
  }
  rows.push(['eduVPN-Server', s.eduvpnServer]);
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }

  $('test').disabled = !t.running;
  $('reconnect').hidden = !t.loggedIn;
  $('edu-logout').hidden = !t.loggedIn && !t.running;
  $('edu-card').hidden = t.loggedIn;

  const usable = t.profiles.filter((p) => p.wireguard);
  $('profile-card').hidden = !(t.loggedIn && usable.length > 1);
  const select = $('profile-select');
  if (document.activeElement !== select) {
    select.replaceChildren(...usable.map((p) => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      o.selected = p.id === t.profileId;
      return o;
    }));
  }

  const tlsWarn = $('tls-warn');
  tlsWarn.hidden = !s.tls.error;
  tlsWarn.textContent = s.tls.error || '';

  $('proxy-state').textContent = s.proxy.configured
    ? `Eingerichtet für Benutzer „${s.proxy.user}“. Neu speichern ersetzt die bisherigen Zugangsdaten.`
    : 'Noch keine Zugangsdaten gesetzt – der Proxy lehnt bis dahin alle Anfragen ab.';
  $('proxy-address').textContent = s.proxy.address;
  $('pac-url').value = s.pacUrl;
  $('log').textContent = t.log.join('\n') || 'Noch keine Einträge.';

  if (!formsFilled) {
    formsFilled = true;
    $('proxy-user').value = s.proxy.user;
    $('domains').value = s.domains.join('\n');
    $('enforce').checked = s.enforceDomains;
  }
}

async function refresh() {
  try { render(await api('GET', '/api/status')); } catch { /* Anmeldeseite wird bereits gezeigt */ }
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ok = await run(e.submitter, 'login-msg', () => api('POST', '/api/login', { password: $('login-password').value }), '');
  if (ok) { $('login-password').value = ''; refresh(); }
});

$('logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  formsFilled = false;
  showLogin();
});

$('edu-begin').addEventListener('click', async (e) => {
  const tab = window.open('', '_blank');
  const result = await run(e.currentTarget, 'edu-msg', () => api('POST', '/api/eduvpn/begin', {}), 'Anmeldeseite geöffnet. Danach weiter mit Schritt 2.');
  if (!result) { if (tab) tab.close(); return; }
  $('edu-link').href = result.url;
  $('edu-link-wrap').hidden = false;
  if (tab) tab.location = result.url;
});

$('edu-finish').addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = await run(e.submitter, 'edu-msg', () => api('POST', '/api/eduvpn/finish', { callbackUrl: $('edu-callback').value }), 'Angemeldet – der Tunnel läuft.');
  if (s) { $('edu-callback').value = ''; $('edu-link-wrap').hidden = true; render(s); } else refresh();
});

$('profile-save').addEventListener('click', async (e) => {
  const s = await run(e.currentTarget, 'profile-msg', () => api('POST', '/api/eduvpn/profile', { profileId: $('profile-select').value }), 'Profil gewechselt.');
  if (s) render(s);
});

$('test').addEventListener('click', (e) => run(e.currentTarget, 'status-msg', () => api('POST', '/api/tunnel/test', {}),
  (r) => `${r.host} ist durch den Tunnel erreichbar (${r.ms} ms).`));

$('reconnect').addEventListener('click', async (e) => {
  const s = await run(e.currentTarget, 'status-msg', () => api('POST', '/api/tunnel/reconnect', {}), 'Neu verbunden.');
  if (s) render(s); else refresh();
});

$('edu-logout').addEventListener('click', async (e) => {
  if (!confirm('Von eduVPN abmelden? Der Proxy funktioniert dann erst nach einer neuen Anmeldung wieder.')) return;
  const s = await run(e.currentTarget, 'status-msg', () => api('POST', '/api/eduvpn/logout', {}), 'Abgemeldet.');
  if (s) render(s);
});

$('proxy-generate').addEventListener('click', () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  $('proxy-pass').value = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
  msg('proxy-msg', 'Passwort erzeugt – jetzt notieren und speichern.');
});

$('proxy-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = await run(e.submitter, 'proxy-msg', () => api('POST', '/api/proxy/credentials', { user: $('proxy-user').value, pass: $('proxy-pass').value }),
    'Gespeichert. Das Passwort wird hier nicht noch einmal angezeigt.');
  if (s) render(s);
});

$('domains-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const domains = $('domains').value.split('\n').map((d) => d.trim()).filter(Boolean);
  const s = await run(e.submitter, 'domains-msg', () => api('POST', '/api/domains', { domains, enforce: $('enforce').checked }), 'Gespeichert.');
  if (s) { $('domains').value = s.domains.join('\n'); render(s); }
});

$('pac-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('pac-url').value);
    msg('pac-msg', 'Adresse kopiert.', 'ok');
  } catch {
    $('pac-url').select();
    msg('pac-msg', 'Bitte von Hand kopieren (Strg+C).');
  }
});

$('pac-rotate').addEventListener('click', async (e) => {
  if (!confirm('Neue Adresse erzeugen? Die bisherige funktioniert dann nicht mehr und muss in Firefox ersetzt werden.')) return;
  const s = await run(e.currentTarget, 'pac-msg', () => api('POST', '/api/pac/rotate', {}), 'Neue Adresse erzeugt.');
  if (s) render(s);
});

$('admin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ok = await run(e.submitter, 'admin-msg', () => api('POST', '/api/admin/password', { current: $('admin-current').value, next: $('admin-next').value }), 'Passwort geändert.');
  if (ok) e.target.reset();
});

refresh();
setInterval(() => { if (!$('app').hidden) refresh(); }, 15000);
