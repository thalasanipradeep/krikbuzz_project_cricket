import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { bowl, newInnings, nextOver, points, BUCKETS } from './game.js';
import { commentary, isAbusive, answer } from './ai.js';

const { PORT = 3000, DB_FILE = 'krikbuzz.db', BALL_MS = 2900, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const M = 'demo';
const db = new DatabaseSync(DB_FILE);
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, hash TEXT, name TEXT, role TEXT);
CREATE TABLE IF NOT EXISTS balls(seq INTEGER PRIMARY KEY, match TEXT, game INT, innings INT, data TEXT, after TEXT);
CREATE TABLE IF NOT EXISTS predictions(user INT, match TEXT, game INT, innings INT, over INT, bucket TEXT, points INT,
  UNIQUE(user,match,game,innings,over));
CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY, match TEXT, name TEXT, text TEXT, at INT);`);

if (ADMIN_EMAIL && ADMIN_PASSWORD)
  db.prepare('INSERT OR IGNORE INTO users(email,hash,name,role) VALUES(?,?,?,?)')
    .run(ADMIN_EMAIL.toLowerCase(), bcrypt.hashSync(ADMIN_PASSWORD, 10), 'Admin', 'admin');

const last = db.prepare('SELECT after FROM balls WHERE match=? ORDER BY seq DESC LIMIT 1').get(M);
let state = last ? JSON.parse(last.after) : newInnings();
const clients = new Set();
const send = msg => {
  const json = JSON.stringify(msg);
  for (const ws of clients) {
    if (ws.bufferedAmount > 1e6) ws.terminate(); // slow client: it reconnects and replays
    else if (ws.readyState === 1) ws.send(json);
  }
};
const since = seq => db.prepare('SELECT data FROM balls WHERE match=? AND seq>? ORDER BY seq')
  .all(M, seq).map(r => JSON.parse(r.data));

function deliver() {
  const { ball, after } = bowl(state);
  const seq = db.prepare('INSERT INTO balls(match,game,innings,after) VALUES(?,?,?,?)')
    .run(M, ball.game, ball.innings, JSON.stringify(after)).lastInsertRowid;
  const msg = { type: 'ball', seq: Number(seq), ...ball };
  db.prepare('UPDATE balls SET data=? WHERE seq=?').run(JSON.stringify(msg), seq);
  state = after;
  if (ball.overResult) {
    const key = [M, ball.game, ball.innings, ball.over];
    const rows = db.prepare('SELECT rowid,bucket FROM predictions WHERE match=? AND game=? AND innings=? AND over=?').all(...key);
    for (const r of rows)
      db.prepare('UPDATE predictions SET points=? WHERE rowid=?').run(points(r.bucket, ball.overResult.bucket), r.rowid);
  }
  send({ ...msg, next: nextOver(state) });
  if (clients.size) commentary(msg).then(text => { // not awaited: never blocks the feed
    db.prepare('UPDATE balls SET data=? WHERE seq=?').run(JSON.stringify({ ...msg, commentary: text }), seq);
    send({ type: 'commentary', seq: msg.seq, text });
  }).catch(console.error);
  return msg;
}

const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));
const fail = (res, code, error) => res.status(code).json({ error });
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const auth = (req, res, next) => {
  try {
    const { id } = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
    req.user = db.prepare('SELECT id,email,name,role FROM users WHERE id=?').get(id);
    if (req.user) return next();
  } catch {}
  fail(res, 401, 'Log in first');
};
const session = u => ({ token: jwt.sign({ id: u.id }, SECRET, { expiresIn: '7d' }),
  user: { id: u.id, email: u.email, name: u.name, role: u.role } });

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.post('/api/auth/signup', wrap(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (![email, password, name].every(v => typeof v === 'string' && v.trim()) || !email.includes('@') || password.length < 6)
    return fail(res, 400, 'Enter a name, a valid email and a password of 6+ characters');
  const hash = await bcrypt.hash(password, 10);
  try {
    db.prepare("INSERT INTO users(email,hash,name,role) VALUES(?,?,?,'fan')").run(email.toLowerCase(), hash, name.slice(0, 30));
  } catch { return fail(res, 409, 'That email is already registered'); }
  res.status(201).json(session(db.prepare('SELECT * FROM users WHERE email=?').get(email.toLowerCase())));
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(String(email).toLowerCase());
  if (!u || !(await bcrypt.compare(String(password), u.hash))) return fail(res, 401, 'Wrong email or password');
  res.json(session(u));
}));
app.get('/api/matches', (req, res) => res.json({ matches: [{ id: M, title: 'Hawks v Mariners', status: 'live' }] }));
app.use('/api/matches/:id', (req, res, next) => (req.params.id === M ? next() : fail(res, 404, 'No such match')));
app.get('/api/matches/:id/balls', (req, res) => res.json({ balls: since(Number(req.query.since) || 0) }));
app.post('/api/matches/:id/predictions', auth, (req, res) => {
  const { innings, over, bucket } = req.body || {};
  if (!BUCKETS.includes(bucket)) return fail(res, 400, 'Bucket must be 0-5, 6-10 or 11+');
  const n = nextOver(state);
  if (innings !== n.innings || over !== n.over) return fail(res, 409, `Locked. Open now: innings ${n.innings}, over ${n.over}`);
  try {
    db.prepare('INSERT INTO predictions(user,match,game,innings,over,bucket) VALUES(?,?,?,?,?,?)')
      .run(req.user.id, M, n.game, innings, over, bucket);
  } catch { return fail(res, 409, 'You already predicted this over'); }
  res.status(201).json({ innings, over, bucket });
});
app.get('/api/matches/:id/leaderboard', (req, res) => res.json({ leaderboard: db.prepare(
  `SELECT u.name, SUM(COALESCE(p.points,0)) AS points FROM predictions p JOIN users u ON u.id=p.user
   WHERE p.match=? GROUP BY u.id ORDER BY points DESC LIMIT 20`).all(M) }));

const recent = new Map();
app.post('/api/matches/:id/chat', auth, wrap(async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 200);
  if (!text) return fail(res, 400, 'Type a message');
  const now = Date.now(), times = (recent.get(req.user.id) || []).filter(t => now - t < 10000);
  if (times.length >= 5) return fail(res, 429, 'Slow down: 5 messages per 10 seconds');
  recent.set(req.user.id, [...times, now]);
  if (await isAbusive(text)) return fail(res, 422, 'Message blocked by moderation');
  const msg = { name: req.user.name, text, at: now };
  db.prepare('INSERT INTO chat(match,name,text,at) VALUES(?,?,?,?)').run(M, msg.name, text, now);
  send({ type: 'chat', ...msg });
  res.status(201).json(msg);
}));
app.post('/api/matches/:id/ask', auth, wrap(async (req, res) => {
  const q = String(req.body?.question || '').trim().slice(0, 200);
  if (!q) return fail(res, 400, 'Type a question');
  const balls = db.prepare('SELECT data FROM balls WHERE match=? AND game=? ORDER BY seq')
    .all(M, state.legal || state.innings > 1 || state.started ? state.game : state.game - 1).map(r => JSON.parse(r.data));
  res.json({ answer: await answer(q, balls) });
}));
app.post('/api/matches/:id/simulate', auth, (req, res) =>
  req.user.role === 'admin' ? res.json({ ball: deliver() }) : fail(res, 403, 'Admins only'));
app.use((err, req, res, next) => { console.error(err); fail(res, err.status || 500, 'Request failed'); });

const server = http.createServer(app);
new WebSocketServer({ server, path: '/ws' }).on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (q.get('matchId') !== M) return ws.close(1008, 'No such match');
  // Replay and subscribe happen in one synchronous block, so no ball can slip between them.
  const from = q.has('since') ? Number(q.get('since')) || 0
    : Math.max(0, (db.prepare('SELECT MAX(seq) AS s FROM balls').get().s || 0) - 30);
  for (const b of since(from)) ws.send(JSON.stringify({ ...b, next: nextOver(state) }));
  for (const c of db.prepare('SELECT name,text,at FROM chat WHERE match=? ORDER BY id DESC LIMIT 20').all(M).reverse())
    ws.send(JSON.stringify({ type: 'chat', ...c }));
  clients.add(ws);
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true)).on('error', () => {}).on('close', () => clients.delete(ws));
});
setInterval(() => { for (const ws of clients) { if (!ws.alive) ws.terminate(); ws.alive = false; ws.ping(); } }, 30000);
setInterval(deliver, Number(BALL_MS));
server.listen(PORT, () => console.log(`Krikbuzz Live on http://localhost:${PORT}`));
