'use strict';
const $ = (s) => document.querySelector(s);

let me = null;
let peers = new Map();
let statuses = { mine: [], others: [] };
let tab = 'chats';
let openPhone = null;
let messages = [];
let stream = null;
let registering = false;
let needsCode = false;
const bubbles = new Map();
const layers = []; // phone ka back button sabse upar wali screen band karta hai

function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return node;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Internet connection check karein');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me && path !== '/api/login') location.reload();
  if (!res.ok) throw new Error(data.error || 'Kuch gadbad hui');
  return data;
}

let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 3000);
}
const report = (e) => toast(e.message);

const clock = (t) => new Date(t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const day = (t) => {
  const d = new Date(t).toDateString();
  if (d === new Date().toDateString()) return 'aaj';
  if (d === new Date(Date.now() - 86400000).toDateString()) return 'kal';
  return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const when = (t) => (day(t) === 'aaj' ? clock(t) : day(t));
const nameOf = (phone) => {
  const p = peers.get(phone);
  return p?.saved || (p?.profile ? `${phone} (~${p.profile})` : phone);
};
const avatar = (label, online) =>
  el('span', { className: 'avatar' + (online ? ' on' : '') }, (label.replace(/^\+/, '')[0] || '?').toUpperCase());

// ---------- layers ----------
function pushLayer(close) {
  layers.push(close);
  history.pushState({ depth: layers.length }, '');
}
addEventListener('popstate', () => layers.pop()?.());

// ---------- auth ----------
function drawAuth() {
  $('#aName').hidden = !registering;
  $('#aCode').hidden = !(registering && needsCode);
  $('#aPass').autocomplete = registering ? 'new-password' : 'current-password';
  $('#aSubmit').textContent = registering ? 'Account banayein' : 'Login';
  $('#aToggle').textContent = registering ? 'Account hai? Login karein' : 'Naya account banayein';
  $('#aError').textContent = '';
}
$('#aToggle').onclick = () => { registering = !registering; drawAuth(); };
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#aSubmit').disabled = true;
  try {
    const data = await api(registering ? '/api/register' : '/api/login', {
      phone: $('#aPhone').value, name: $('#aName').value, password: $('#aPass').value, code: $('#aCode').value,
    });
    $('#aPass').value = '';
    me = data.me;
    await start();
  } catch (err) {
    $('#aError').textContent = err.message;
  }
  $('#aSubmit').disabled = false;
};

// ---------- loading + live updates ----------
async function refresh() {
  const data = await api('/api/state');
  me = data.me;
  peers = new Map(data.peers.map((p) => [p.phone, p]));
  statuses = await api('/api/statuses');
  drawMain();
  if (openPhone) await loadMessages();
}
let refreshTimer;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh().catch(report), 250);
}
const setNet = (ok) => document.querySelectorAll('.net').forEach((n) => (n.hidden = ok));

function connect() {
  if (stream || !me || document.hidden) return;
  stream = new EventSource('/api/events');
  stream.onopen = () => { setNet(true); refreshSoon(); };
  stream.onerror = () => {
    setNet(false);
    if (stream && stream.readyState === EventSource.CLOSED) {
      stream = null;
      setTimeout(connect, 5000);
    }
  };
  stream.addEventListener('msg', (e) => {
    const m = JSON.parse(e.data);
    if (m.peer === openPhone) addMessage(m);
    if (!m.mine && m.peer !== openPhone) toast(`Naya message: ${nameOf(m.peer)}`);
    refreshSoon();
  });
  stream.addEventListener('receipt', refreshSoon);
  stream.addEventListener('status', refreshSoon);
  stream.addEventListener('refresh', refreshSoon);
  stream.addEventListener('presence', (e) => {
    const d = JSON.parse(e.data);
    const p = peers.get(d.phone);
    if (!p) return refreshSoon();
    p.online = d.online;
    p.lastSeen = d.lastSeen;
    drawMain();
    drawChatHeader();
  });
}
// app band ya background mein ho to "active" na dikhe
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stream?.close(); stream = null; }
  else connect();
});

async function start() {
  $('#auth').hidden = true;
  $('#main').hidden = false;
  await refresh();
  connect();
}

// ---------- main tabs ----------
function row(label, sub, online, meta, onclick) {
  return el('button', { className: 'row', onclick },
    avatar(label, online),
    el('span', { className: 'grow' }, el('div', { className: 'title' }, label), el('div', { className: 'sub' }, sub)),
    meta || null);
}
const preview = (m) =>
  !m ? '' : (m.mine ? 'Aap: ' : '') + (m.type === 'text' ? m.text : m.type === 'image' ? '📷 Photo' : '📍 Location');
const empty = (text) => el('p', { className: 'empty' }, text);

function drawMain() {
  if (!me) return;
  $('#meLine').textContent = `${me.name} · ${me.phone}`;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  let items = [];
  if (tab === 'chats') {
    items = [...peers.values()].filter((p) => p.last).sort((a, b) => b.last.id - a.last.id).map((p) =>
      row(nameOf(p.phone), preview(p.last), p.online,
        el('span', { className: 'meta' }, el('div', {}, when(p.last.time)),
          p.unread ? el('span', { className: 'badge' }, String(p.unread)) : null),
        () => openChat(p.phone)));
    if (!items.length) items = [empty('Abhi koi chat nahi. Contacts mein number save karke message bhejein.')];
  } else if (tab === 'contacts') {
    items = [...peers.values()].filter((p) => p.saved).sort((a, b) => a.saved.localeCompare(b.saved)).map((p) =>
      row(p.saved, !p.registered ? `${p.phone} · app par nahi hai` : p.online ? `${p.phone} · active` : p.phone,
        p.online, null, () => openChat(p.phone)));
    if (!items.length) items = [empty('+ dabakar number ko naam se save karein.')];
  } else {
    items.push(row('Mera status', statuses.mine.length ? `${statuses.mine.length} status · dekhne ke liye dabayein` : 'Naya lagane ke liye dabayein',
      false, null, () => (statuses.mine.length ? viewStatus('Mera status', statuses.mine, true) : statusSheet())));
    for (const s of statuses.others) {
      const label = nameOf(s.phone);
      items.push(row(label, `${s.items.length} status · ${when(s.items.at(-1).time)}`, peers.get(s.phone)?.online,
        null, () => viewStatus(label, s.items, false)));
    }
    if (!statuses.others.length) items.push(empty('Status tabhi dikhega jab dono ne ek dusre ka number save kiya ho.'));
  }
  $('#list').replaceChildren(...items);
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; drawMain(); }));
$('#fab').onclick = () => {
  if (tab === 'chats') { tab = 'contacts'; drawMain(); }
  else if (tab === 'contacts') contactSheet();
  else statusSheet();
};
$('#logout').onclick = async () => {
  if (!confirm('Logout karein?')) return;
  try { await api('/api/logout', {}); location.reload(); } catch (e) { report(e); }
};

// ---------- sheets ----------
function openSheet(...content) {
  $('#panel').replaceChildren(...content, el('button', { type: 'button', className: 'secondary', onclick: () => history.back() }, 'Band karein'));
  $('#sheet').hidden = false;
  pushLayer(() => { $('#sheet').hidden = true; $('#panel').replaceChildren(); });
}
function contactSheet(phone = '') {
  const existing = peers.get(phone);
  const name = el('input', { placeholder: 'Naam', maxLength: 40, value: existing?.saved || '' });
  const number = el('input', { type: 'tel', placeholder: 'Phone number', value: phone });
  const save = el('button', { type: 'button', className: 'primary' }, 'Save karein');
  save.onclick = async () => {
    try {
      await api('/api/contacts', { name: name.value, phone: number.value });
      history.back();
      await refresh();
      toast('Number save ho gaya');
    } catch (e) { report(e); }
  };
  const pick = navigator.contacts?.select && el('button', {
    type: 'button', className: 'secondary',
    onclick: async () => {
      try {
        const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false });
        if (c) { name.value = c.name?.[0] || ''; number.value = c.tel?.[0] || ''; }
      } catch (e) { report(e); }
    },
  }, 'Phone ke contacts se chunein');
  const remove = existing?.saved && el('button', {
    type: 'button', className: 'link',
    onclick: async () => {
      if (!confirm(`${existing.saved} ko contacts se hatayein?`)) return;
      try { await api('/api/contacts/delete', { phone }); history.back(); await refresh(); } catch (e) { report(e); }
    },
  }, 'Contact hatayein');
  openSheet(el('h3', {}, existing?.saved ? 'Contact badlein' : 'Number save karein'), pick || '', name, number, save, remove || '');
}
function statusSheet() {
  const text = el('textarea', { rows: 3, maxLength: 500, placeholder: 'Kya chal raha hai?' });
  const file = el('input', { type: 'file', accept: 'image/*' });
  const post = el('button', { type: 'button', className: 'primary' }, 'Status lagayein');
  post.onclick = async () => {
    post.disabled = true;
    try {
      const image = file.files[0] ? await shrink(file.files[0]) : undefined;
      await api('/api/status', { text: text.value, image });
      history.back();
      await refresh();
    } catch (e) { report(e); }
    post.disabled = false;
  };
  openSheet(el('h3', {}, 'Naya status (24 ghante)'), text, file, post);
}
function viewStatus(label, items, mine) {
  let i = 0;
  const box = $('#viewer');
  const draw = () => {
    const s = items[i];
    box.replaceChildren(
      el('div', { className: 'who' },
        el('span', {}, `${label} · ${day(s.time)} ${clock(s.time)} · ${i + 1}/${items.length}`),
        el('button', { onclick: () => history.back() }, '✕')),
      s.media ? el('img', { src: `/api/media/${s.media}`, alt: 'Status photo' }) : '',
      s.text ? el('div', { className: 'big' }, s.text) : '',
      el('div', {},
        i + 1 < items.length ? el('button', { onclick: () => { i++; draw(); } }, 'Agla →') : '',
        mine ? el('button', { onclick: () => { history.back(); setTimeout(statusSheet, 100); } }, '+ Naya') : '',
        mine ? el('button', {
          onclick: async () => {
            if (!confirm('Yeh status delete karein?')) return;
            try { await api('/api/status/delete', { id: s.id }); history.back(); await refresh(); } catch (e) { report(e); }
          },
        }, 'Delete') : ''));
  };
  draw();
  box.hidden = false;
  pushLayer(() => (box.hidden = true));
}

// ---------- chat ----------
function openChat(phone) {
  openPhone = phone;
  messages = [];
  bubbles.clear();
  $('#msgs').replaceChildren();
  $('#chat').hidden = false;
  drawChatHeader();
  pushLayer(() => { $('#chat').hidden = true; openPhone = null; $('#text').value = ''; drawMain(); });
  loadMessages().catch(report);
}
function drawChatHeader() {
  if (!openPhone) return;
  const p = peers.get(openPhone);
  $('#chatName').textContent = nameOf(openPhone);
  $('#chatSub').textContent = !p ? '' : !p.registered ? 'App par nahi hai' : p.online ? 'active'
    : p.lastSeen ? `aakhri baar ${day(p.lastSeen)} ${clock(p.lastSeen)}` : '';
  $('#saveNum').textContent = p?.saved ? 'Edit' : 'Save';
}
async function loadMessages() {
  const phone = openPhone;
  const data = await api(`/api/messages?with=${encodeURIComponent(phone)}`);
  if (phone !== openPhone) return;
  const sent = new Set(data.messages.filter((m) => m.mine).map((m) => m.clientId));
  messages = [...data.messages, ...messages.filter((m) => !m.id && !sent.has(m.clientId))];
  drawMessages();
  drawChatHeader();
  markRead();
}
function markRead() {
  if (document.hidden || !openPhone) return;
  if (messages.some((m) => !m.mine && !m.read)) {
    messages.forEach((m) => { if (!m.mine) m.read = true; });
    api('/api/read', { with: openPhone }).then(refreshSoon).catch(report);
  }
}
function addMessage(m) {
  const i = messages.findIndex((x) => x.mine === m.mine && x.clientId === m.clientId);
  if (i >= 0) messages[i] = m;
  else messages.push(m);
  drawMessages();
  markRead();
}
function bubble(m) {
  const box = el('div', { className: 'bubble' + (m.mine ? ' mine' : '') + (m.failed ? ' failed' : '') });
  if (m.type === 'text') box.append(el('div', {}, m.text));
  if (m.type === 'image') {
    box.append(el('img', {
      src: m.media ? `/api/media/${m.media}` : m.image, alt: 'Photo',
      onload: () => ($('#msgs').scrollTop = $('#msgs').scrollHeight),
    }));
  }
  if (m.type === 'location') {
    box.append(
      el('a', { href: `https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lng}`, target: '_blank', rel: 'noopener' },
        '📍 Location · map mein kholein'),
      el('small', {}, `${m.lat.toFixed(5)}, ${m.lng.toFixed(5)}`));
  }
  const tick = !m.mine ? null : el('span', { className: 'tick' + (m.read ? ' read' : '') },
    m.failed ? ' ⚠ dobara bhejne ke liye dabayein' : !m.id ? ' 🕓' : m.delivered || m.read ? ' ✓✓' : ' ✓');
  box.append(el('div', { className: 'stamp' }, `${day(m.time)} ${clock(m.time)}`, tick));
  if (m.failed) box.onclick = () => deliver(m);
  return box;
}
function drawMessages() {
  const box = $('#msgs');
  const stick = !box.childElementCount || box.scrollHeight - box.scrollTop - box.clientHeight < 90;
  const nodes = messages.map((m) => {
    const key = `${m.mine}:${m.clientId}`;
    const sig = `${m.id}|${m.delivered}|${m.read && m.mine}|${m.failed}`;
    let b = bubbles.get(key);
    if (!b || b.sig !== sig) bubbles.set(key, (b = { sig, node: bubble(m) }));
    return b.node;
  });
  box.replaceChildren(...nodes);
  if (stick) box.scrollTop = box.scrollHeight;
}
async function deliver(m) {
  m.failed = false;
  drawMessages();
  try {
    const { message } = await api('/api/messages', {
      to: m.peer, clientId: m.clientId, type: m.type, text: m.text, image: m.image, lat: m.lat, lng: m.lng,
    });
    if (openPhone === m.peer) addMessage(message);
    refreshSoon();
  } catch (e) {
    m.failed = true;
    drawMessages();
    report(e);
  }
}
function send(peer, content) {
  if (!peer) return;
  const m = {
    ...content, peer, mine: true, time: Date.now(),
    clientId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
  if (openPhone === peer) {
    messages.push(m);
    drawMessages();
    $('#msgs').scrollTop = $('#msgs').scrollHeight;
  }
  deliver(m);
}
$('#composer').onsubmit = (e) => {
  e.preventDefault();
  const text = $('#text').value.trim();
  if (!text) return;
  $('#text').value = '';
  $('#text').focus();
  send(openPhone, { type: 'text', text });
};
async function shrink(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('Yeh photo nahi khul rahi'); });
  const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
  const canvas = el('canvas', { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}
$('#photo').onchange = async () => {
  const file = $('#photo').files[0];
  const peer = openPhone;
  $('#photo').value = '';
  if (!file) return;
  try { send(peer, { type: 'image', image: await shrink(file) }); } catch (e) { report(e); }
};
$('#locBtn').onclick = () => {
  const peer = openPhone;
  if (!navigator.geolocation) return toast('Is phone par location nahi mil sakti');
  if (!confirm(`Apni abhi ki location ${nameOf(peer)} ko bhejein?`)) return;
  toast('Location dhoondh rahe hain…');
  navigator.geolocation.getCurrentPosition(
    (pos) => send(peer, { type: 'location', lat: pos.coords.latitude, lng: pos.coords.longitude }),
    () => toast('Location nahi mili. Phone ka GPS aur app ki location permission on karein.'),
    { enableHighAccuracy: true, timeout: 15000 });
};
$('#back').onclick = () => history.back();
$('#saveNum').onclick = () => contactSheet(openPhone);

// ---------- boot ----------
(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try { needsCode = (await api('/api/config')).needsCode; } catch (e) { report(e); }
  try {
    await start();
  } catch {
    me = null;
    $('#main').hidden = true;
    $('#auth').hidden = false;
    drawAuth();
  }
})();
