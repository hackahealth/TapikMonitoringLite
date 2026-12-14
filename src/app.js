/** HTTP API and static dashboard. One local admin password, no accounts or licences. */
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { getSetting, setSetting } = require('./db');
const maps = require('./maps');
const updates = require('./updates');

const SESSION_MS = 12 * 3600 * 1000;
const DAY = 86400000;

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return `scrypt:${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [, salt, hex] = String(stored || '').split(':');
  if (!salt || !hex) return false;
  const a = Buffer.from(hex, 'hex');
  const b = crypto.scryptSync(String(pw), salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createApp(db, poller, opts = {}) {
  const app = express();
  const sessions = new Map();
  const failures = new Map();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

  const fail = (res, status, error, message) => res.status(status).json({ error, message });
  const passwordProblem = pw => (typeof pw !== 'string' || pw.length < 8) ? 'رمز باید دست‌کم ۸ نویسه باشد.' : null;

  function startSession(res) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + SESSION_MS);
    res.set('Set-Cookie', `lite_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
  }
  function sessionOk(req) {
    const t = cookies(req).lite_session;
    const exp = t && sessions.get(t);
    if (!exp) return false;
    if (exp < Date.now()) { sessions.delete(t); return false; }
    return true;
  }

  // Every change must carry X-Lite: 1, which a cross-site form cannot send.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.get('X-Lite') !== '1') return fail(res, 403, 'csrf', 'درخواست از صفحه خود برنامه نیامده است؛ صفحه را دوباره باز کنید.');
    next();
  });

  app.get('/api/status', (req, res) => {
    res.json({ setup_needed: !getSetting(db, 'password'), logged_in: sessionOk(req),
      upstream: require('./shared/upstream.json').upstream_version, version: require('../package.json').version });
  });

  app.post('/api/setup', (req, res) => {
    if (getSetting(db, 'password')) return fail(res, 409, 'already_set', 'رمز قبلاً تعیین شده است؛ وارد شوید.');
    const p = passwordProblem(req.body?.password);
    if (p) return fail(res, 400, 'weak_password', p);
    setSetting(db, 'password', hashPassword(req.body.password));
    startSession(res);
    res.json({ ok: true });
  });

  app.post('/api/login', (req, res) => {
    const ip = req.ip || '';
    const f = failures.get(ip) || { n: 0, until: 0 };
    if (f.until > Date.now()) return fail(res, 429, 'too_many', 'تلاش ناموفق زیاد بود؛ یک دقیقه دیگر دوباره امتحان کنید.');
    if (!checkPassword(req.body?.password || '', getSetting(db, 'password'))) {
      f.n++;
      if (f.n >= 5) { f.n = 0; f.until = Date.now() + 60000; }
      failures.set(ip, f);
      return fail(res, 401, 'bad_password', 'رمز نادرست است.');
    }
    failures.delete(ip);
    startSession(res);
    res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    sessions.delete(cookies(req).lite_session);
    res.set('Set-Cookie', 'lite_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    res.json({ ok: true });
  });

  app.use('/api', (req, res, next) => sessionOk(req) ? next() : fail(res, 401, 'login_required', 'نشست شما تمام شده است؛ دوباره وارد شوید.'));

  app.post('/api/password', (req, res) => {
    if (!checkPassword(req.body?.current || '', getSetting(db, 'password'))) return fail(res, 401, 'bad_password', 'رمز فعلی نادرست است.');
    const p = passwordProblem(req.body?.password);
    if (p) return fail(res, 400, 'weak_password', p);
    setSetting(db, 'password', hashPassword(req.body.password));
    sessions.clear();
    startSession(res);
    res.json({ ok: true });
  });

  app.get('/api/maps', (req, res) => res.json(maps.list()));

  function cleanDevice(b) {
    const name = String(b?.name || '').trim();
    if (!name || name.length > 80) return { problem: 'نام اینورتر را بنویسید (حداکثر ۸۰ نویسه).' };
    if (!maps.get(b.map_id)) return { problem: 'مدل اینورتر را از فهرست انتخاب کنید.' };
    const host = String(b.host || '').trim();
    if (!/^[A-Za-z0-9.\-:]{1,253}$/.test(host)) return { problem: 'نشانی IP یا نام میزبان اینورتر (یا مبدل) معتبر نیست.' };
    const port = Number(b.port ?? 502);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { problem: 'پورت باید عددی بین ۱ و ۶۵۵۳۵ باشد (معمولاً ۵۰۲).' };
    const unit = Number(b.unit_id ?? 1);
    if (!Number.isInteger(unit) || unit < 0 || unit > 247) return { problem: 'Unit ID باید بین ۰ و ۲۴۷ باشد.' };
    const framing = b.framing === 'rtu' ? 'rtu' : 'tcp';
    const rated = b.rated_kw === '' || b.rated_kw == null ? null : Number(b.rated_kw);
    if (rated !== null && !(rated > 0 && rated < 100000)) return { problem: 'توان نامی را به کیلووات بنویسید یا خالی بگذارید.' };
    return { value: { name, map_id: b.map_id, host, port, unit_id: unit, framing, rated_kw: rated, enabled: b.enabled === false ? 0 : 1 } };
  }

  app.get('/api/devices', (req, res) => res.json(db.prepare('SELECT * FROM devices ORDER BY id').all()));

  app.post('/api/devices', (req, res) => {
    const c = cleanDevice(req.body);
    if (c.problem) return fail(res, 400, 'invalid', c.problem);
    const v = c.value;
    const r = db.prepare('INSERT INTO devices (name, map_id, host, port, unit_id, framing, rated_kw, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(v.name, v.map_id, v.host, v.port, v.unit_id, v.framing, v.rated_kw, v.enabled, Date.now());
    poller.sync();
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });

  app.put('/api/devices/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM devices WHERE id = ?').get(id)) return fail(res, 404, 'not_found', 'این اینورتر پیدا نشد؛ صفحه را تازه کنید.');
    const c = cleanDevice(req.body);
    if (c.problem) return fail(res, 400, 'invalid', c.problem);
    const v = c.value;
    db.prepare('UPDATE devices SET name=?, map_id=?, host=?, port=?, unit_id=?, framing=?, rated_kw=?, enabled=? WHERE id=?')
      .run(v.name, v.map_id, v.host, v.port, v.unit_id, v.framing, v.rated_kw, v.enabled, id);
    poller.sync();
    res.json({ ok: true });
  });

  app.delete('/api/devices/:id', (req, res) => {
    const id = Number(req.params.id);
    if (req.query.confirm !== '1') return fail(res, 400, 'confirm', 'حذف اینورتر سابقه آن را هم پاک می‌کند؛ برای توقف پایش آن را غیرفعال کنید.');
    poller.stopOne(id);
    db.prepare('DELETE FROM devices WHERE id = ?').run(id);
    poller.sync();
    res.json({ ok: true });
  });

  app.get('/api/live', (req, res) => {
    const devices = db.prepare('SELECT id, name, rated_kw, enabled FROM devices ORDER BY id').all();
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    let total = 0, today = 0;
    const out = devices.map(d => {
      const l = d.enabled ? (poller.live.get(d.id) || { status: 'starting', values: {} }) : { status: 'disabled', values: {} };
      const fresh = l.ts && Date.now() - l.ts < 5 * 60000;
      if (fresh && typeof l.values.active_power_kw === 'number') total += l.values.active_power_kw;
      if (fresh && typeof l.values.daily_energy_kwh === 'number') today += l.values.daily_energy_kwh;
      return { ...d, ...l };
    });
    res.json({ ts: Date.now(), total_power_kw: Math.round(total * 1000) / 1000, today_energy_kwh: Math.round(today * 100) / 100, devices: out });
  });

  app.get('/api/devices/:id/history', (req, res) => {
    const id = Number(req.params.id);
    const key = String(req.query.key || 'active_power_kw');
    const to = Number(req.query.to) || Date.now();
    const from = Number(req.query.from) || to - DAY;
    if (to - from > 400 * DAY || to <= from) return fail(res, 400, 'range', 'بازه را حداکثر ۴۰۰ روز انتخاب کنید.');
    const rows = db.prepare('SELECT ts, payload FROM readings WHERE device_id = ? AND ts >= ? AND ts < ? ORDER BY ts').all(id, from, to);
    // Long ranges: thin out to about 2000 points by averaging.
    const step = Math.max(1, Math.ceil(rows.length / 2000));
    const points = [];
    for (let i = 0; i < rows.length; i += step) {
      let sum = 0, n = 0;
      for (const r of rows.slice(i, i + step)) {
        const v = JSON.parse(r.payload)[key];
        if (typeof v === 'number' && Number.isFinite(v)) { sum += v; n++; }
      }
      if (n) points.push([Number(rows[i].ts), Math.round((sum / n) * 1e4) / 1e4]);
    }
    res.json({ key, from, to, points });
  });

  app.get('/api/devices/:id/export.csv', (req, res) => {
    const id = Number(req.params.id);
    const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
    if (!d) return fail(res, 404, 'not_found', 'این اینورتر پیدا نشد.');
    const to = Number(req.query.to) || Date.now();
    const from = Number(req.query.from) || to - 7 * DAY;
    const keys = (maps.get(d.map_id)?.registers || []).map(r => r.key);
    const q = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="inverter-${id}.csv"`);
    res.write('﻿time,' + keys.join(',') + '\n');
    for (const r of db.prepare('SELECT ts, payload FROM readings WHERE device_id = ? AND ts >= ? AND ts < ? ORDER BY ts').iterate(id, from, to)) {
      const p = JSON.parse(r.payload);
      res.write(new Date(Number(r.ts)).toISOString() + ',' + keys.map(k => p[k] ?? '').map(q).join(',') + '\n');
    }
    res.end();
  });

  // Updates from the public GitHub repository (only the logged-in admin).
  app.get('/api/update', (req, res) => res.json(updates.status(db)));
  app.post('/api/update/check', async (req, res) => {
    const s = await updates.check(db);
    res.json({ ...updates.status(db), error: s.error || null });
  });
  app.post('/api/update/apply', async (req, res) => {
    if (!checkPassword(req.body?.password || '', getSetting(db, 'password'))) return fail(res, 401, 'bad_password', 'برای نصب به‌روزرسانی رمز را دوباره وارد کنید.');
    try {
      const r = await updates.apply(db, { dataDir: opts.dataDir || path.join(__dirname, '..', 'data'), root: opts.root });
      res.json(r);
      // Exit code 75 = restart with the new version (start.sh / START.bat loop on it).
      if (r.restart && opts.onRestart) setTimeout(opts.onRestart, 500);
    } catch (e) {
      fail(res, e.status || 502, 'update_failed', e.message);
    }
  });

  app.use('/api', (req, res) => fail(res, 404, 'not_found', 'این مسیر وجود ندارد.'));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    fail(res, err.status || 500, 'server_error', err.status === 400 ? 'بدنه درخواست JSON معتبر نیست.' : 'خطای داخلی؛ پیام کنسول سرور را ببینید.');
  });
  return app;
}

module.exports = { createApp, hashPassword, checkPassword };
