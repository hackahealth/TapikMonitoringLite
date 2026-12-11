/**
 * Polls every enabled inverter with the main server's read-only Modbus client
 * (function codes 3/4 only), keeps the newest values in memory and stores one
 * record per recording interval (averages / last counter values).
 */
const { ModbusClient } = require('./shared/modbus');
const { decode, planBlocks } = require('./shared/decode');
const { IntervalRecorder } = require('./shared/recorder');
const maps = require('./maps');

class Poller {
  constructor(db, { pollMs = 5000, recordMs = 60000, timeoutMs = 3000 } = {}) {
    this.db = db;
    this.pollMs = pollMs;
    this.recordMs = recordMs;
    this.timeoutMs = timeoutMs;
    this.workers = new Map();
    this.live = new Map();
    this.insert = db.prepare('INSERT OR REPLACE INTO readings (device_id, ts, payload) VALUES (?, ?, ?)');
  }

  /** Start / stop / restart workers to match the devices table. */
  sync() {
    const rows = this.db.prepare('SELECT * FROM devices WHERE enabled = 1').all();
    const want = new Map(rows.map(r => [r.id, r]));
    for (const [id, w] of this.workers) {
      const d = want.get(id);
      if (!d || JSON.stringify(d) !== w.sig) { this.stopOne(id); if (!d) this.live.delete(id); }
    }
    for (const d of rows) if (!this.workers.has(d.id)) this.startOne(d);
  }

  startOne(d) {
    const map = maps.get(d.map_id);
    if (!map) {
      this.live.set(d.id, { status: 'error', error: 'مپ این اینورتر در نسخه فعلی نیست؛ مدل دیگری انتخاب کنید.', ts: null, values: {} });
      return;
    }
    const w = {
      sig: JSON.stringify(d), stopped: false, timer: null,
      client: new ModbusClient({ host: d.host, port: d.port, timeoutMs: this.timeoutMs, framing: d.framing === 'rtu' ? 'rtu' : 'tcp' }),
      blocks: planBlocks(map.registers).filter(b => b.fc !== null),
      recorder: new IntervalRecorder(this.recordMs, map.registers, this.pollMs),
      map,
    };
    this.workers.set(d.id, w);
    const tick = async () => {
      if (w.stopped) return;
      await this.pollOnce(d, w);
      if (!w.stopped) w.timer = setTimeout(tick, this.pollMs);
    };
    tick();
  }

  stopOne(id) {
    const w = this.workers.get(id);
    if (!w) return;
    w.stopped = true;
    clearTimeout(w.timer);
    try { w.client.close(); } catch { /* already closed */ }
    const rec = w.recorder.flush();
    if (rec) this.store(id, rec);
    this.workers.delete(id);
  }

  async pollOnce(d, w) {
    const values = {};
    let errors = 0;
    let lastError = null;
    for (const b of w.blocks) {
      try {
        const words = await w.client.read(d.unit_id, b.fc, b.start, b.length);
        for (const r of b.registers) {
          const off = r.address - b.start;
          try { values[r.key] = decode(words.slice(off, off + Math.max(1, Number(r.length) || 1)), r, w.map.byte_order); }
          catch { /* one bad register does not spoil the rest */ }
        }
      } catch (e) {
        errors++;
        lastError = e.message;
        if (e.timeout && errors >= 2) break;
      }
    }
    const now = Date.now();
    const ok = Object.keys(values).length > 0;
    const prev = this.live.get(d.id);
    this.live.set(d.id, ok
      ? { status: errors ? 'partial' : 'online', error: lastError, ts: now, values }
      : { status: 'offline', error: lastError || 'پاسخی نیامد', ts: prev?.ts || null, values: prev?.values || {} });
    if (ok) {
      const rec = w.recorder.add(now, values);
      if (rec) this.store(d.id, rec);
    }
  }

  store(deviceId, [ts, payload]) {
    try { this.insert.run(deviceId, ts, JSON.stringify(payload)); }
    catch (e) { console.error('ثبت خوانش ناموفق بود:', e.message); }
  }

  stopAll() { for (const id of [...this.workers.keys()]) this.stopOne(id); }
}

module.exports = { Poller };
