'use strict';
const express = require('express'), http = require('http'), path = require('path'), crypto = require('crypto');
const { Server } = require('socket.io'), Database = require('better-sqlite3'), bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const { Game } = require('./game');

const E = process.env, PORT = E.PORT || 3000, SECRET = E.JWT_SECRET, BASE = E.BASE_URL || `http://localhost:${PORT}`;
if (!SECRET || SECRET.length < 24) { console.error('Falta JWT_SECRET (mínimo 24 caracteres) en el archivo .env'); process.exit(1); }
const COUNTRIES = ['República Dominicana', 'México', 'Colombia', 'Venezuela', 'Puerto Rico', 'Cuba', 'Panamá', 'Estados Unidos', 'España', 'Argentina'];
const DAY = 864e5, now = () => Date.now();

/* ---------- Base de datos (SQLite; para mucho tráfico pasar a PostgreSQL) ---------- */
const db = new Database(E.DB_FILE || 'data.db'); db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, alias TEXT NOT NULL, emoji TEXT DEFAULT '😎', photo TEXT,
  pw TEXT NOT NULL, role TEXT DEFAULT 'user', premium_until INTEGER DEFAULT 0, demo INTEGER DEFAULT 0, points INTEGER DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS payments(order_id TEXT PRIMARY KEY, user_id INTEGER, amount TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS table_log(user_id INTEGER, ts INTEGER);`);
const q = { byEmail: db.prepare('SELECT * FROM users WHERE email=?'), byId: db.prepare('SELECT * FROM users WHERE id=?') };
const isPrem = u => u.premium_until > now();
const pub = u => ({ id: u.id, email: u.email, alias: u.alias, emoji: u.emoji, photo: u.photo, points: u.points, role: u.role, premium_until: isPrem(u) ? u.premium_until : 0, demo: !!u.demo });
const tok = u => jwt.sign({ id: u.id }, SECRET, { expiresIn: '30d' });
const okEmail = e => /^\S+@\S+\.\S+$/.test(e || '');
function grant(u, days, demo) { db.prepare('UPDATE users SET premium_until=?, demo=? WHERE id=?').run(Math.max(now(), u.premium_until) + days * DAY, demo ? 1 : 0, u.id); }
if (E.ADMIN_EMAIL && E.ADMIN_PASSWORD && !db.prepare("SELECT 1 FROM users WHERE role='admin'").get())
  db.prepare('INSERT INTO users(email,alias,emoji,pw,role,created) VALUES(?,?,?,?,?,?)').run(E.ADMIN_EMAIL.toLowerCase(), 'Admin', '🛠', bcrypt.hashSync(E.ADMIN_PASSWORD, 10), 'admin', now());

/* ---------- API HTTP ---------- */
const app = express(); app.set('trust proxy', 1);
app.use(express.json({ limit: '400kb' })); app.use(express.static(path.join(__dirname, 'public')));
const hits = new Map();
const limit = max => (req, res, next) => { const k = req.ip + req.path, h = (hits.get(k) || []).filter(t => now() - t < 60000); if (h.length >= max) return res.status(429).json({ error: 'Demasiados intentos, espera un minuto' }); h.push(now()); hits.set(k, h); next(); };
const auth = (req, res, next) => { try { const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET), u = q.byId.get(p.id); if (!u) throw 0; req.user = u; next(); } catch (e) { res.status(401).json({ error: 'Sesión inválida' }); } };
const admin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Solo administradores' });
const bad = (res, m, c = 400) => res.status(c).json({ error: m });

app.post('/api/register', limit(10), (req, res) => {
  const { email, alias, password, emoji, photo } = req.body || {}, em = String(email || '').trim().toLowerCase(), al = String(alias || '').trim();
  if (!okEmail(em)) return bad(res, 'Correo no válido');
  if (al.length < 2 || al.length > 16) return bad(res, 'El alias debe tener de 2 a 16 caracteres');
  if (!password || String(password).length < 6) return bad(res, 'La contraseña debe tener mínimo 6 caracteres');
  if (q.byEmail.get(em)) return bad(res, 'Ese correo ya está registrado', 409);
  const ph = typeof photo === 'string' && photo.startsWith('data:image/') && photo.length < 60000 ? photo : null;
  const r = db.prepare('INSERT INTO users(email,alias,emoji,photo,pw,created) VALUES(?,?,?,?,?,?)').run(em, al, String(emoji || '😎').slice(0, 8), ph, bcrypt.hashSync(String(password), 10), now());
  const u = q.byId.get(r.lastInsertRowid); res.json({ token: tok(u), user: pub(u) });
});
app.post('/api/login', limit(10), (req, res) => {
  const em = String(req.body?.email || '').trim().toLowerCase(), u = q.byEmail.get(em);
  if (!u || !bcrypt.compareSync(String(req.body?.password || ''), u.pw)) return bad(res, 'Correo o contraseña incorrectos', 401);
  res.json({ token: tok(u), user: pub(u) });
});
app.get('/api/me', auth, (req, res) => res.json({ user: pub(req.user) }));
app.post('/api/me', auth, limit(10), (req, res) => { // cambiar correo y/o contraseña (usuarios y administrador)
  const { current, email, password } = req.body || {}, u = req.user;
  if (!bcrypt.compareSync(String(current || ''), u.pw)) return bad(res, 'La contraseña actual no es correcta', 403);
  const em = email ? String(email).trim().toLowerCase() : u.email;
  if (!okEmail(em)) return bad(res, 'Correo no válido');
  if (em !== u.email && q.byEmail.get(em)) return bad(res, 'Ese correo ya está en uso', 409);
  if (password && String(password).length < 6) return bad(res, 'La nueva contraseña debe tener mínimo 6 caracteres');
  db.prepare('UPDATE users SET email=?, pw=? WHERE id=?').run(em, password ? bcrypt.hashSync(String(password), 10) : u.pw, u.id);
  res.json({ user: pub(q.byId.get(u.id)) });
});

// Recuperar contraseña: código de 6 dígitos por correo (vence en 10 minutos). La cuenta admin no se recupera por aquí.
const codes = new Map();
async function sendMail(to, subject, text) {
  if (!E.SMTP_URL) return console.log(`[correo no configurado] Para ${to}: ${subject} -> ${text}`);
  await require('nodemailer').createTransport(E.SMTP_URL).sendMail({ from: E.SMTP_FROM || 'no-reply@localhost', to, subject, text });
}
app.post('/api/recover/request', limit(5), async (req, res) => {
  try {
    const em = String(req.body?.email || '').trim().toLowerCase(), u = q.byEmail.get(em);
    if (u && u.role !== 'admin') { const code = String(crypto.randomInt(100000, 1000000)); codes.set(em, { h: bcrypt.hashSync(code, 6), exp: now() + 600000, tries: 0 }); await sendMail(em, 'Código para recuperar tu contraseña', `Tu código de Dominó Master es ${code}. Vence en 10 minutos.`); }
  } catch (e) { console.error(e); }
  res.json({ ok: true }); // siempre igual, para no revelar qué correos existen
});
app.post('/api/recover/confirm', limit(10), (req, res) => {
  const em = String(req.body?.email || '').trim().toLowerCase(), c = codes.get(em), pw = String(req.body?.password || '');
  if (!c || now() > c.exp || ++c.tries > 5) { codes.delete(em); return bad(res, 'Código vencido o inválido'); }
  if (!bcrypt.compareSync(String(req.body?.code || ''), c.h)) return bad(res, 'Código incorrecto');
  if (pw.length < 6) return bad(res, 'La contraseña debe tener mínimo 6 caracteres');
  db.prepare('UPDATE users SET pw=? WHERE email=?').run(bcrypt.hashSync(pw, 10), em); codes.delete(em); res.json({ ok: true });
});

// Administrador: buscar usuarios, activar 1 año, demo por días, quitar premium
app.get('/api/admin/users', auth, admin, (req, res) => {
  const s = '%' + String(req.query.q || '').toLowerCase() + '%';
  res.json({ users: db.prepare("SELECT * FROM users WHERE role!='admin' AND (lower(email) LIKE ? OR lower(alias) LIKE ?) ORDER BY id DESC LIMIT 200").all(s, s).map(pub) });
});
app.post('/api/admin/users/:id/premium', auth, admin, (req, res) => {
  const u = q.byId.get(+req.params.id); if (!u) return bad(res, 'No existe', 404);
  const days = Math.max(1, Math.min(3650, parseInt(req.body?.days, 10) || 365)); grant(u, days, !!req.body?.demo);
  res.json({ user: pub(q.byId.get(u.id)) });
});
app.post('/api/admin/users/:id/revoke', auth, admin, (req, res) => {
  const u = q.byId.get(+req.params.id); if (!u) return bad(res, 'No existe', 404);
  db.prepare('UPDATE users SET premium_until=0, demo=0 WHERE id=?').run(u.id); res.json({ user: pub(q.byId.get(u.id)) });
});

/* ---------- PayPal: el premium se activa solo cuando PayPal confirma el pago ---------- */
const PPB = E.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
async function pp(p, opt = {}) {
  const t = await (await fetch(PPB + '/v1/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${E.PAYPAL_CLIENT_ID}:${E.PAYPAL_SECRET}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' })).json();
  return (await fetch(PPB + p, { ...opt, headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' } })).json();
}
app.post('/api/premium/order', auth, async (req, res) => { // crea el pago de $15 ligado al usuario (custom_id)
  try {
    const o = await pp('/v2/checkout/orders', { method: 'POST', body: JSON.stringify({ intent: 'CAPTURE',
      purchase_units: [{ custom_id: String(req.user.id), description: 'Dominó Master - plan anual', amount: { currency_code: 'USD', value: '15.00' } }],
      application_context: { brand_name: 'Dominó Master', user_action: 'PAY_NOW', return_url: BASE + '/api/premium/return', cancel_url: BASE + '/?pago=cancelado' } }) });
    const l = (o.links || []).find(x => x.rel === 'approve' || x.rel === 'payer-action'); if (!l) throw new Error(JSON.stringify(o));
    res.json({ url: l.href });
  } catch (e) { console.error(e); bad(res, 'No se pudo crear el pago', 502); }
});
async function capture(orderId) {
  let c = await pp(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, { method: 'POST' });
  if (!c.purchase_units) c = await pp(`/v2/checkout/orders/${encodeURIComponent(orderId)}`); // ya estaba capturada
  const pu = c.purchase_units?.[0], cap = pu?.payments?.captures?.[0];
  if (c.status !== 'COMPLETED' || !cap || cap.status !== 'COMPLETED' || cap.amount.value !== '15.00' || cap.amount.currency_code !== 'USD') return false;
  const u = q.byId.get(parseInt(cap.custom_id || pu.custom_id, 10)); if (!u) return false;
  if (db.prepare('INSERT OR IGNORE INTO payments(order_id,user_id,amount,ts) VALUES(?,?,?,?)').run(orderId, u.id, '15.00', now()).changes) grant(u, 365, false);
  return true;
}
app.get('/api/premium/return', async (req, res) => { try { res.redirect((await capture(String(req.query.token))) ? '/?pago=ok' : '/?pago=error'); } catch (e) { console.error(e); res.redirect('/?pago=error'); } });
app.post('/api/paypal/webhook', async (req, res) => { // respaldo por si el cliente cierra la página antes de volver
  try {
    const h = req.headers, v = await pp('/v1/notifications/verify-webhook-signature', { method: 'POST', body: JSON.stringify({ auth_algo: h['paypal-auth-algo'], cert_url: h['paypal-cert-url'], transmission_id: h['paypal-transmission-id'], transmission_sig: h['paypal-transmission-sig'], transmission_time: h['paypal-transmission-time'], webhook_id: E.PAYPAL_WEBHOOK_ID, webhook_event: req.body }) });
    if (v.verification_status !== 'SUCCESS') return res.sendStatus(400);
    if (req.body.event_type === 'CHECKOUT.ORDER.APPROVED') await capture(req.body.resource.id);
    res.sendStatus(200);
  } catch (e) { console.error(e); res.sendStatus(500); }
});

/* ---------- Tiempo real: salas por país, chat, mesas y partidas ---------- */
const server = http.createServer(app), io = new Server(server, { cors: { origin: E.CORS_ORIGIN ? E.CORS_ORIGIN.split(',') : false } });
const online = new Map(), inTable = new Map(), resumable = new Map(), tables = new Map(), chat = {};
let seq = 0;
const BAD = (E.BAD_WORDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const clean = t => BAD.reduce((s, w) => s.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '***'), t);
const rm = c => 'c:' + c;
const pubSeat = s => s && { alias: s.alias, emoji: s.emoji, photo: s.photo, bot: !!s.bot, away: !!s.away };

io.use((s, next) => { try { const p = jwt.verify(s.handshake.auth?.token || '', SECRET); if (!q.byId.get(p.id)) throw 0; s.uid = p.id; next(); } catch (e) { next(new Error('auth')); } });

function lists(c) {
  const players = [...online.values()].filter(s => s.country === c && !inTable.has(s.uid)).map(s => ({ id: s.uid, alias: q.byId.get(s.uid).alias })); // solo se muestran los disponibles
  const tl = [...tables.values()].filter(t => t.country === c).map(t => ({ id: t.id, owner: t.seats[0].alias, mode: t.mode, playing: !!t.game, seats: t.seats.map(pubSeat) }));
  return { players, tables: tl };
}
const pushRoom = c => c && io.to(rm(c)).emit('room:update', lists(c));
function sys(c, text) { const m = { sys: true, t: text, ts: now() }; (chat[c] = chat[c] || []).push(m); chat[c] = chat[c].slice(-50); io.to(rm(c)).emit('chat:msg', m); }
const stateFor = (t, i) => ({ tableId: t.id, seats: t.seats.map(pubSeat), ...t.game.view(i) });
function emitTable(t) {
  t.seats.forEach((s, i) => { if (!s || s.bot || resumable.get(s.uid) === t.id) return; const sk = online.get(s.uid); if (!sk) return;
    if (t.game) sk.emit('game:state', stateFor(t, i)); else sk.emit('table:state', { id: t.id, mode: t.mode, seats: t.seats.map(pubSeat), mySeat: i }); });
}
function start(t) { t.game = new Game(); t.nextAt = 0; t.timer = setInterval(() => tick(t), 2500); emitTable(t); pushRoom(t.country); }
function destroy(t) { clearInterval(t.timer); tables.delete(t.id); t.seats.forEach(s => { if (s && s.uid) { if (inTable.get(s.uid) === t.id) inTable.delete(s.uid); if (resumable.get(s.uid) === t.id) resumable.delete(s.uid); } }); pushRoom(t.country); }

function endGame(t) { // ranking: ganadores +5, perdedores -5 (mínimo 0)
  const g = t.game, deltas = {};
  t.seats.forEach((s, i) => { if (!s || !s.uid) return; const d = (i % 2 === g.winner) ? 5 : -5, u = q.byId.get(s.uid), n = Math.max(0, u.points + d);
    db.prepare('UPDATE users SET points=? WHERE id=?').run(n, u.id); deltas[i] = { delta: d, points: n }; });
  t.seats.forEach(s => { if (s && s.uid) { const sk = online.get(s.uid); if (sk) sk.emit('game:end', { winner: g.winner, score: g.score, deltas }); } });
  t.destroyTimer = setTimeout(() => destroy(t), 30000); // da tiempo a ver el resultado y elegir Continuar o Salir
}
function tick(t) {
  const g = t.game; if (!g) return;
  if (g.over) { if (!t.ended) { t.ended = true; endGame(t); } return; }
  if (g.done) { if (!t.nextAt) t.nextAt = now() + 8000; else if (now() >= t.nextAt) { g.deal(); t.nextAt = 0; emitTable(t); } return; }
  const s = g.turn, seat = t.seats[s];
  if (!seat.bot && !seat.away && now() - seat.last > 60000) { seat.away = true; emitTable(t); } // 1 minuto sin jugar: entra un bot
  if (!g.playable(s).length) { g.pass(s); return emitTable(t); }
  if (seat.bot || seat.away) { const m = g.botMove(s); g.play(s, m.i, m.side); emitTable(t); }
  if (!t.seats.some(x => x && x.uid && online.has(x.uid)) && now() - (t.empty = t.empty || now()) > 120000) destroy(t); // nadie conectado: cerrar
  else if (t.seats.some(x => x && x.uid && online.has(x.uid))) t.empty = 0;
}

io.on('connection', socket => {
  const uid = socket.uid, me = () => q.byId.get(uid), err = m => socket.emit('error:msg', m);
  const old = online.get(uid); if (old) old.disconnect(true); // una sola sesión por usuario
  online.set(uid, socket); socket.country = null;
  socket.emit('hello', { user: pub(me()), countries: COUNTRIES });

  const resume = () => { const id = inTable.get(uid) || resumable.get(uid), t = tables.get(id); if (!t) return;
    const i = t.seats.findIndex(s => s && s.uid === uid); if (i < 0) return;
    t.seats[i].away = false; t.seats[i].last = now(); inTable.set(uid, t.id); resumable.delete(uid); emitTable(t); };
  resume(); // reconexión: recupera su lugar en la misma partida

  socket.onAny(() => { const t = tables.get(inTable.get(uid)); const s = t && t.seats.find(x => x && x.uid === uid); if (s) s.last = now(); });

  function leaveRoom() { const c = socket.country; if (!c) return; socket.leave(rm(c)); socket.country = null; sys(c, me().alias + ' abandonó la sala'); pushRoom(c); }
  function leaveTable(voluntary) {
    const id = inTable.get(uid), t = tables.get(id); if (!t) { inTable.delete(uid); return; }
    const i = t.seats.findIndex(s => s && s.uid === uid);
    if (t.game && t.game.over) { inTable.delete(uid); if (!t.seats.some(s => s && s.uid && inTable.get(s.uid) === t.id)) destroy(t); pushRoom(t.country); return; }
    if (t.game && !t.game.over) { t.seats[i].away = true; if (voluntary) { resumable.set(uid, t.id); inTable.delete(uid); } emitTable(t); }
    else if (i === 0 || t.game) { t.seats.forEach(s => { if (s && s.uid && s.uid !== uid) { const sk = online.get(s.uid); if (sk) sk.emit('table:closed'); } }); destroy(t); }
    else { t.seats[i] = null; inTable.delete(uid); emitTable(t); }
    pushRoom(t.country);
  }

  socket.on('room:join', c => {
    if (!COUNTRIES.includes(c)) return; if (socket.country) leaveRoom();
    socket.country = c; socket.join(rm(c)); sys(c, me().alias + ' entró a la sala');
    socket.emit('chat:history', chat[c] || []); pushRoom(c);
  });
  socket.on('room:leave', leaveRoom);

  let lastMsg = 0;
  socket.on('chat:send', text => {
    const m = String(text || '').trim().slice(0, 200); if (!m || !socket.country || now() - lastMsg < 800) return; lastMsg = now();
    const msg = { a: me().alias, t: clean(m), ts: now() }, c = socket.country; (chat[c] = chat[c] || []).push(msg); chat[c] = chat[c].slice(-50);
    io.to(rm(c)).emit('chat:msg', msg);
  });

  socket.on('table:create', (d = {}) => {
    const u = me(), c = socket.country; if (!c) return err('Entra primero a una sala');
    if (inTable.has(uid)) return err('Ya estás en una mesa');
    if (!isPrem(u) && db.prepare('SELECT COUNT(*) n FROM table_log WHERE user_id=? AND ts>?').get(uid, now() - 7 * DAY).n >= 1) return err('Plan gratis: 1 mesa por semana. Hazte premium para crear mesas sin límite.');
    const t = { id: ++seq, country: c, mode: d.mode === 'invite' ? 'invite' : 'random', seats: [{ uid, alias: u.alias, emoji: u.emoji, photo: u.photo, bot: false, away: false, last: now() }, null, null, null], invites: new Map() };
    if (t.mode === 'invite') for (const k of [1, 2, 3]) { // 'bots' = bot manual; id = invitación a ese jugador; vacío = jugador real aleatorio
      const v = d.slots && d.slots[k];
      if (v === 'bots') t.seats[k] = { uid: null, alias: 'Bot', emoji: '🤖', bot: true, last: now() };
      else if (Number.isInteger(v) && v !== uid && online.has(v) && !inTable.has(v)) { t.invites.set(v, k); online.get(v).emit('invite', { tableId: t.id, from: u.alias, seat: k }); }
    }
    db.prepare('INSERT INTO table_log(user_id,ts) VALUES(?,?)').run(uid, now());
    tables.set(t.id, t); inTable.set(uid, t.id);
    if (t.seats.every(Boolean)) start(t); else emitTable(t); pushRoom(c);
  });
  socket.on('table:join', id => {
    const t = tables.get(id); if (!t || t.game || t.country !== socket.country || inTable.has(uid)) return err('No puedes entrar a esa mesa');
    const reserved = new Set(t.invites.values()), k = [2, 1, 3].find(i => !t.seats[i] && !reserved.has(i)); if (k === undefined) return err('La mesa está llena');
    const u = me(); t.seats[k] = { uid, alias: u.alias, emoji: u.emoji, photo: u.photo, bot: false, away: false, last: now() }; inTable.set(uid, t.id);
    if (t.seats.every(Boolean)) start(t); else emitTable(t); pushRoom(t.country);
  });
  socket.on('invite:accept', id => {
    const t = tables.get(id), k = t && t.invites.get(uid); if (!t || t.game || !k || inTable.has(uid)) return err('La invitación ya no es válida');
    const u = me(); t.invites.delete(uid); t.seats[k] = { uid, alias: u.alias, emoji: u.emoji, photo: u.photo, bot: false, away: false, last: now() }; inTable.set(uid, t.id);
    if (t.seats.every(Boolean)) start(t); else emitTable(t); pushRoom(t.country);
  });
  socket.on('table:leave', () => leaveTable(true));
  socket.on('table:resume', resume); // botón "Reconectar"
  socket.on('game:play', (d = {}) => {
    const t = tables.get(inTable.get(uid)); if (!t || !t.game) return;
    const i = t.seats.findIndex(s => s && s.uid === uid); t.seats[i].away = false; t.seats[i].last = now();
    const e = t.game.play(i, Number(d.tile) | 0, d.side); if (e) return err(e);
    emitTable(t);
  });

  socket.on('game:rematch', () => { // "Continuar": nueva partida en la misma mesa
    const t = tables.get(inTable.get(uid)); if (!t || !t.game || !t.game.over) return;
    clearTimeout(t.destroyTimer); t.ended = false; t.game = new Game(); t.nextAt = 0; emitTable(t);
  });
  socket.on('game:react', k => { // iconos con sonido (risa, dormido, aplauso, te quiero)
    const t = tables.get(inTable.get(uid)); if (!t || !['risa', 'zzz', 'aplauso', 'quiero'].includes(k)) return;
    const i = t.seats.findIndex(s => s && s.uid === uid);
    t.seats.forEach(s => { if (s && s.uid) { const sk = online.get(s.uid); if (sk) sk.emit('game:react', { seat: i, k }); } });
  });

  socket.on('game:emo', k => { // reacciones con sonido: se reenvían a los demás jugadores de la mesa
    if (!['risa', 'zzz', 'aplauso', 'quiero'].includes(k)) return;
    const t = tables.get(inTable.get(uid)); if (!t || !t.game) return;
    const i = t.seats.findIndex(s => s && s.uid === uid);
    t.seats.forEach(s => { if (s && s.uid && s.uid !== uid && online.has(s.uid)) online.get(s.uid).emit('game:emo', { seat: i, k }); });
  });

  socket.on('disconnect', () => {
    if (online.get(uid) !== socket) return; // lo reemplazó una sesión nueva
    online.delete(uid); leaveRoom(); leaveTable(false); // en partida: entra un bot y puede volver a conectarse
  });
});

server.listen(PORT, () => console.log(`Dominó Master escuchando en el puerto ${PORT}`));
