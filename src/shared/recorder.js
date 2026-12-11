// Copied from the main TAPIK server by lite/sync.js. Do not edit here.
/**
 * One record per recording interval from fast polls — the same rules as the
 * field logger (logger/logger/recorder.py): measurements are averaged,
 * counters and states keep the last value, fault codes the last non-zero one.
 */
const COUNTER_UNIT = new Set(['kwh', 'mwh', 'gwh', 'wh', 'varh', 'kvarh', 'mvarh', 'h']);
const TOTAL_KEY = /(energy|yield|kwh|mwh|varh|rain|peak)/i;
const FAULT_KEY = /(fault|alarm|error|warning|flag)/i;
const STATE_KEY = /(status|state|mode|code|bits|word|serial|version|model|count|hours|runtime|\bid\b|_id$)/i;

function kindOf(r) {
  const key = String(r.key || '');
  const unit = String(r.unit || '').trim().toLowerCase();
  if (COUNTER_UNIT.has(unit) || TOTAL_KEY.test(key)) return 'last';
  if (unit === '' || unit === '-') {
    if (FAULT_KEY.test(key)) return 'last_nonzero';
    if (STATE_KEY.test(key)) return 'last';
    return 'mean';
  }
  if (key.toLowerCase().includes('direction')) return 'last';
  return 'mean';
}

class IntervalRecorder {
  constructor(intervalMs, registers, pollMs = 5000) {
    this.intervalMs = Number(intervalMs) || 0;
    this.passthrough = this.intervalMs <= 0 || this.intervalMs <= (Number(pollMs) || 0);
    this.kinds = new Map((registers || []).map(r => [String(r.key), kindOf(r)]));
    this.bucket = null;
    this.acc = new Map();
  }

  /** Feed one poll; returns a finished [ts, payload] or null. */
  add(ts, payload) {
    if (this.passthrough) return [ts, payload];
    const bucket = Math.floor(ts / this.intervalMs) * this.intervalMs;
    if (this.bucket !== null && bucket < this.bucket) return null;
    let done = null;
    if (this.bucket !== null && bucket !== this.bucket) done = this.flush();
    if (this.bucket === null) this.bucket = bucket;
    for (const [k, v] of Object.entries(payload)) this.accumulate(k, v);
    return done;
  }

  flush() {
    if (this.bucket === null || !this.acc.size) { this.bucket = null; this.acc = new Map(); return null; }
    const out = {};
    for (const [k, a] of this.acc) {
      if (a.kind === 'mean' && a.n) out[k] = Math.round((a.sum / a.n) * 1e6) / 1e6;
      else if (a.kind === 'last_nonzero' && a.nonzero !== null) out[k] = a.nonzero;
      else out[k] = a.last;
    }
    const rec = [this.bucket, out];
    this.bucket = null;
    this.acc = new Map();
    return rec;
  }

  accumulate(key, value) {
    let a = this.acc.get(key);
    if (!a) { a = { kind: this.kinds.get(key) || 'mean', sum: 0, n: 0, last: null, nonzero: null }; this.acc.set(key, a); }
    a.last = value;
    if (value === null || value === undefined) return;
    if (a.kind === 'mean') {
      if (typeof value === 'number' && Number.isFinite(value)) { a.sum += value; a.n++; } else a.kind = 'last';
    } else if (a.kind === 'last_nonzero' && ![0, false, '', '0'].includes(value)) a.nonzero = value;
  }
}

module.exports = { IntervalRecorder, kindOf };
