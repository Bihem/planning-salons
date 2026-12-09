/**
 * Serveur du logiciel Planning salons (Cloudflare Worker + Durable Object SQLite).
 * - Une seule base pour l'entreprise (3 salons), stockée élément par élément.
 * - Comptes : gérant (mot de passe), salariés et apprentis (lien d'accès personnel envoyé par le gérant).
 * - Droits vérifiés ici : un salarié ne reçoit que ce qu'il a le droit de voir et ne peut modifier que ses propres demandes.
 * - Temps réel : WebSocket ; chaque modification prévient tous les appareils connectés.
 * - Modifications simultanées : fusion élément par élément (deux personnes qui modifient deux horaires différents ne s'écrasent pas).
 */
import { DurableObject } from 'cloudflare:workers';

const COLLS = ['salons', 'people', 'shifts', 'leaves', 'absences', 'lates', 'notifs', 'notes', 'dnotes', 'punches', 'swaps', 'log', 'punchFixes'];
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function pbkdf2(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return b64u(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 20000 }, key, 256));
}
const parisDate = (t = Date.now()) => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);

function cors(req, env) {
  const o = req.headers.get('Origin') || '';
  const ok = (env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
  return { 'Access-Control-Allow-Origin': ok ? o : 'https://dikengadesign.fr', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req, env) });
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Planning salons API', { headers: cors(req, env) });
    const stub = env.STORE.get(env.STORE.idFromName('entreprise'));
    const res = await stub.fetch(req);
    if (res.status === 101) return res;
    const h = new Headers(res.headers); Object.entries(cors(req, env)).forEach(([k, v]) => h.set(k, v));
    return new Response(res.body, { status: res.status, headers: h });
  },
};

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export class PlanningStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS items (coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (coll, id));
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (h TEXT PRIMARY KEY, role TEXT NOT NULL, pid TEXT, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (pid TEXT PRIMARY KEY, h TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS fails (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);`);
  }
  meta(k, v) { if (v === undefined) { const r = this.sql.exec('SELECT v FROM meta WHERE k = ?', k).toArray()[0]; return r ? r.v : null; } this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, String(v)); }
  rev() { return Number(this.meta('rev') || 0); }
  all(coll) { return this.sql.exec('SELECT data FROM items WHERE coll = ?', coll).toArray().map((r) => JSON.parse(r.data)); }
  get(coll, id) { const r = this.sql.exec('SELECT data FROM items WHERE coll = ? AND id = ?', coll, id).toArray()[0]; return r ? JSON.parse(r.data) : null; }
  put(coll, item, rev) { this.sql.exec('INSERT OR REPLACE INTO items (coll, id, data, rev) VALUES (?, ?, ?, ?)', coll, String(item.id), JSON.stringify(item), rev); }
  del(coll, id) { this.sql.exec('DELETE FROM items WHERE coll = ? AND id = ?', coll, id); }

  async auth(req) {
    const url = new URL(req.url);
    const raw = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('token') || '';
    if (!raw) return null;
    const s = this.sql.exec('SELECT role, pid FROM sessions WHERE h = ?', await sha(raw)).toArray()[0];
    if (!s) return null;
    if (s.role === 'staff' && !this.get('people', s.pid)) return null;
    return { role: s.role, pid: s.pid, raw };
  }
  async session(role, pid) { const t = rand(32); this.sql.exec('INSERT INTO sessions (h, role, pid, at) VALUES (?, ?, ?, ?)', await sha(t), role, pid || null, Date.now()); return t; }
  limited(key) { const r = this.sql.exec('SELECT n, until FROM fails WHERE k = ?', key).toArray()[0]; return r && r.until > Date.now() ? Math.ceil((r.until - Date.now()) / 60000) : 0; }
  fail(key) { const r = this.sql.exec('SELECT n FROM fails WHERE k = ?', key).toArray()[0]; const n = (r ? r.n : 0) + 1; this.sql.exec('INSERT OR REPLACE INTO fails (k, n, until) VALUES (?, ?, ?)', key, n, n >= 5 ? Date.now() + 15 * 60000 : 0); }

  /* ---------- ce que chacun a le droit de voir ---------- */
  view(who) {
    const doc = { rev: this.rev() };
    for (const c of COLLS) doc[c] = this.all(c);
    if (who.role === 'boss') return doc;
    const me = who.pid;
    doc.people = doc.people.map((p) => { const { pin, ...q } = p; if (p.id !== me) { delete q.hours; delete q.clock; } return q; });
    doc.shifts = doc.shifts.filter((s) => s.pub).map(({ changed, ...s }) => s);
    doc.leaves = doc.leaves.filter((l) => l.pid === me || l.status === 'ok').map((l) => (l.pid === me ? l : { id: l.id, pid: l.pid, start: l.start, end: l.end, status: l.status, type: 'cp', note: '' }));
    doc.absences = doc.absences.map((a) => (a.pid === me ? a : { id: a.id, pid: a.pid, date: a.date, type: 'autre', note: '' }));
    doc.lates = doc.lates.filter((x) => x.pid === me);
    doc.notifs = doc.notifs.filter((n) => n.to === me);
    const visible = new Set(doc.shifts.map((s) => s.id));
    doc.notes = doc.notes.filter((n) => visible.has(n.shId));
    doc.punches = doc.punches.filter((x) => x.pid === me);
    doc.swaps = doc.swaps.filter((w) => w.from === me || w.to === me);
    doc.log = []; doc.punchFixes = [];
    return doc;
  }

  /* ---------- ce que chacun a le droit de modifier ---------- */
  allowed(who, op, before) {
    if (who.role === 'boss') return true;
    const me = who.pid, v = op.v, c = op.c;
    const short = (x, n = 400) => x == null || String(x).length <= n;
    if (op.del) {
      if (c === 'notes') return before && before.byId === me;
      return false;
    }
    if (!v || typeof v !== 'object' || String(v.id) !== String(op.id)) return false;
    switch (c) {
      case 'leaves': return !before && v.pid === me && v.status === 'wait' && short(v.note, 200);
      case 'absences': return !before && v.pid === me && short(v.note, 200);
      case 'lates': return v.pid === me && (!before || before.pid === me) && short(v.note, 200);
      case 'punches': return v.pid === me && v.date === parisDate() && (!before || (before.pid === me && JSON.stringify(before.fixes || []) === JSON.stringify(v.fixes || [])));
      case 'notes': { const sh = this.get('shifts', v.shId); return !before && v.byId === me && sh && sh.pid === me && short(v.text); }
      case 'swaps': { const a = this.get('shifts', v.a), b = this.get('shifts', v.b); return !before && v.from === me && v.status === 'wait' && a && a.pid === me && b && b.pub && b.pid === v.to; }
      case 'notifs': return (!before && short(v.text, 500) && !!v.to) || (before && before.to === me && JSON.stringify({ ...before, read: v.read }) === JSON.stringify(v));
      default: return false;
    }
  }

  broadcast(rev, from) { for (const ws of this.ctx.getWebSockets()) { try { ws.send(JSON.stringify({ t: 'rev', rev, from })); } catch (e) {} } }

  async fetch(req) {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api/, '');
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const ip = req.headers.get('CF-Connecting-IP') || 'local';
    const ready = !!this.meta('bossHash');

    if (path === '/status') return json({ ready, rev: this.rev() });

    /* première installation : le gérant choisit son mot de passe (et peut importer ses données) */
    if (path === '/setup' && req.method === 'POST') {
      if (ready) return json({ error: 'Le logiciel est déjà installé.' }, 409);
      const pw = String(body.password || '');
      if (pw.length < 8) return json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' }, 400);
      const salt = rand(16); this.meta('bossSalt', salt); this.meta('bossHash', await pbkdf2(pw, salt));
      const data = body.data || {}, rev = 1;
      for (const c of COLLS) for (const it of Array.isArray(data[c]) ? data[c] : []) if (it && it.id != null) { const { pin, ...x } = it; this.put(c, c === 'people' ? x : it, rev); }
      this.meta('rev', rev);
      return json({ token: await this.session('boss'), role: 'boss' });
    }
    if (path === '/login' && req.method === 'POST') {
      if (!ready) return json({ error: 'not_ready' }, 409);
      const wait = this.limited('login:' + ip); if (wait) return json({ error: 'Trop d’essais. Réessayez dans ' + wait + ' min.' }, 429);
      if ((await pbkdf2(String(body.password || ''), this.meta('bossSalt'))) !== this.meta('bossHash')) { this.fail('login:' + ip); return json({ error: 'Mot de passe incorrect.' }, 401); }
      this.sql.exec('DELETE FROM fails WHERE k = ?', 'login:' + ip);
      return json({ token: await this.session('boss'), role: 'boss' });
    }
    if (path === '/join' && req.method === 'POST') {
      const wait = this.limited('join:' + ip); if (wait) return json({ error: 'Trop d’essais. Réessayez dans ' + wait + ' min.' }, 429);
      const inv = this.sql.exec('SELECT pid FROM invites WHERE h = ?', await sha(String(body.code || ''))).toArray()[0];
      if (!inv || !this.get('people', inv.pid)) { this.fail('join:' + ip); return json({ error: 'Ce lien n’est plus valable. Demandez un nouveau lien à votre gérant.' }, 401); }
      return json({ token: await this.session('staff', inv.pid), role: 'staff', pid: inv.pid });
    }

    const who = await this.auth(req);
    if (!who) return json({ error: 'auth' }, 401);

    if (path === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return json({ error: 'websocket' }, 426);
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ role: who.role, pid: who.pid });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (path === '/state') return json({ me: { role: who.role, pid: who.pid }, doc: this.view(who) });
    if (path === '/logout' && req.method === 'POST') { this.sql.exec('DELETE FROM sessions WHERE h = ?', await sha(who.raw)); return json({ ok: true }); }

    if (path === '/patch' && req.method === 'POST') {
      const ops = Array.isArray(body.ops) ? body.ops.slice(0, 2000) : [];
      let rev = this.rev() + 1, applied = 0, refused = 0;
      for (const op of ops) {
        if (!op || !COLLS.includes(op.c) || op.id == null) { refused++; continue; }
        if (who.role !== 'boss' && (op.c === 'log' || op.c === 'punchFixes')) continue; /* ignoré sans erreur */
        const before = this.get(op.c, String(op.id));
        if (!this.allowed(who, op, before)) { refused++; continue; }
        if (op.del) this.del(op.c, String(op.id));
        else { let v = op.v; if (op.c === 'people' && who.role === 'boss') { const { pin, ...x } = v; v = x; } this.put(op.c, v, rev); }
        applied++;
      }
      if (applied) { this.meta('rev', rev); this.broadcast(rev, body.client || ''); } else rev = this.rev();
      return json({ rev, applied, refused, doc: this.view(who) });
    }

    /* gérant : liens d'accès personnels des salariés */
    if (who.role !== 'boss') return json({ error: 'Réservé au gérant.' }, 403);
    if (path === '/invite' && req.method === 'POST') {
      const pid = String(body.pid || ''); if (!this.get('people', pid)) return json({ error: 'Salarié introuvable.' }, 404);
      const code = rand(18);
      this.sql.exec('INSERT OR REPLACE INTO invites (pid, h, at) VALUES (?, ?, ?)', pid, await sha(code), Date.now());
      this.sql.exec("DELETE FROM sessions WHERE role = 'staff' AND pid = ?", pid); /* l'ancien lien et les anciens appareils sont déconnectés */
      return json({ code });
    }
    if (path === '/revoke' && req.method === 'POST') {
      const pid = String(body.pid || '');
      this.sql.exec('DELETE FROM invites WHERE pid = ?', pid); this.sql.exec("DELETE FROM sessions WHERE role = 'staff' AND pid = ?", pid);
      return json({ ok: true });
    }
    if (path === '/access') {
      const inv = new Set(this.sql.exec('SELECT pid FROM invites').toArray().map((r) => r.pid));
      const ses = {}; this.sql.exec("SELECT pid, COUNT(*) AS n FROM sessions WHERE role = 'staff' GROUP BY pid").toArray().forEach((r) => { ses[r.pid] = r.n; });
      return json({ invited: [...inv], devices: ses });
    }
    if (path === '/password' && req.method === 'POST') {
      const pw = String(body.password || ''); if (pw.length < 8) return json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' }, 400);
      const salt = rand(16); this.meta('bossSalt', salt); this.meta('bossHash', await pbkdf2(pw, salt));
      this.sql.exec("DELETE FROM sessions WHERE role = 'boss' AND h != ?", await sha(who.raw));
      return json({ ok: true });
    }
    return json({ error: 'not_found' }, 404);
  }
  webSocketMessage(ws, msg) { if (msg === 'ping') ws.send('pong'); }
  webSocketClose(ws, code) { try { ws.close(code, 'bye'); } catch (e) {} }
}
