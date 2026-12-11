// Copied from the main TAPIK server by lite/sync.js. Do not edit here.
/**
 * Minimal Modbus client for the server's built-in logger: Modbus TCP and
 * Modbus RTU framed over TCP (serial-to-Ethernet converters). Pure Node
 * (net), read-only: function codes 1-4, nothing that writes.
 *
 * One request in flight per connection; callers queue behind each other,
 * which is what a gateway in front of an RS-485 bus expects anyway.
 */
const net = require('net');

class ModbusError extends Error {
  constructor(message, { exception = null, timeout = false, crc = false } = {}) {
    super(message);
    this.exception = exception;     // Modbus exception code: the device answered "no"
    this.timeout = timeout;
    this.crc = crc;
    this.kind = exception ? 'exception' : timeout ? 'timeout' : crc ? 'crc' : 'other';
  }
}

function crc16(buf) {
  let crc = 0xffff;
  for (const b of buf) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc & 1) ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

const EXCEPTION_TEXT = {
  1: 'کد تابع پشتیبانی نمی‌شود', 2: 'آدرس رجیستر در این دستگاه نیست', 3: 'مقدار درخواست نامعتبر است',
  4: 'خطای داخلی دستگاه', 6: 'دستگاه مشغول است', 10: 'مسیر گیت‌وی در دسترس نیست', 11: 'دستگاه پشت گیت‌وی پاسخ نداد'
};

class ModbusClient {
  /** framing: 'tcp' (MBAP) or 'rtu' (RTU frames over a TCP socket) */
  constructor({ host, port = 502, timeoutMs = 3000, framing = 'tcp' }) {
    this.host = host;
    this.port = Number(port) || 502;
    this.timeoutMs = timeoutMs;
    this.framing = framing;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pending = null;
    this.queue = Promise.resolve();
    this.txid = 0;
  }

  /**
   * Use a socket the other side opened (V4 A3: an RS485-Ethernet converter in reverse TCP mode connects to the server).
   * `drop`: bytes to ignore when they arrive on their own (the converter's registration / heartbeat packet).
   */
  attach(socket, { drop = null } = {}) {
    this.attached = true;
    this.socket = socket;
    this.connected = true;
    this.buffer = Buffer.alloc(0);
    socket.setNoDelay(true);
    socket.on('data', (chunk) => {
      if (drop && drop.length && chunk.equals(drop)) return;
      try { this.onData(chunk); } catch (e) {
        this.buffer = Buffer.alloc(0);
        if (this.pending) { const p = this.pending; this.pending = null; clearTimeout(p.timer); p.reject(e); }
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.connected = false;
      if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(new ModbusError('مبدل ارتباط را بست')); this.pending = null; }
    });
    return this;
  }

  connect() {
    if (this.attached) return this.connected ? Promise.resolve() : Promise.reject(new ModbusError('مبدل وصل نیست؛ منتظر اتصال دوباره آن بمانید.'));
    if (this.socket && !this.socket.destroyed && this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setNoDelay(true);
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new ModbusError(`اتصال به ${this.host}:${this.port} در ${Math.round(this.timeoutMs / 1000)} ثانیه برقرار نشد`, { timeout: true }));
      }, this.timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        this.socket = socket;
        this.connected = true;
        this.buffer = Buffer.alloc(0);
        resolve();
      });
      socket.on('data', (chunk) => this.onData(chunk));
      socket.on('error', (err) => {
        clearTimeout(timer);
        this.connected = false;
        if (this.pending) { this.pending.reject(new ModbusError(`ارتباط با ${this.host}:${this.port} قطع شد: ${err.code || err.message}`)); this.pending = null; }
        else reject(new ModbusError(`اتصال به ${this.host}:${this.port} ناموفق بود: ${err.code || err.message}`));
      });
      socket.on('close', () => {
        this.connected = false;
        if (this.pending) { this.pending.reject(new ModbusError(`ارتباط با ${this.host}:${this.port} بسته شد`)); this.pending = null; }
      });
    });
  }

  close() {
    this.connected = false;
    if (this.socket) { try { this.socket.destroy(); } catch (e) { /* gone */ } }
    this.socket = null;
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.pending) { this.buffer = Buffer.alloc(0); return; }
    let frame;
    try {
      frame = this.framing === 'rtu' ? this.takeRtu() : this.takeTcp();
    } catch (e) {
      // A broken RTU frame fails this request (counted as a CRC error), never the worker.
      const p = this.pending;
      this.pending = null;
      clearTimeout(p.timer);
      this.buffer = Buffer.alloc(0);
      p.reject(e);
      return;
    }
    if (!frame) return;
    const p = this.pending;
    this.pending = null;
    clearTimeout(p.timer);
    try { p.resolve(this.parsePdu(frame.unit, frame.pdu, p)); } catch (e) { p.reject(e); }
  }

  takeTcp() {
    while (this.buffer.length >= 7) {
      const len = this.buffer.readUInt16BE(4);
      if (this.buffer.length < 6 + len) return null;
      const tx = this.buffer.readUInt16BE(0);
      const unit = this.buffer[6];
      const pdu = this.buffer.subarray(7, 6 + len);
      this.buffer = this.buffer.subarray(6 + len);
      if (tx === this.pending.txid) return { unit, pdu };
      // an answer to an older, timed-out request: drop it
    }
    return null;
  }

  takeRtu() {
    const b = this.buffer;
    if (b.length < 5) return null;
    const fc = b[1];
    const total = (fc & 0x80) ? 5 : 3 + b[2] + 2;
    if (b.length < total) return null;
    const frame = b.subarray(0, total);
    this.buffer = b.subarray(total);
    const crc = crc16(frame.subarray(0, total - 2));
    if (frame.readUInt16LE(total - 2) !== crc) throw new ModbusError('CRC پاسخ RTU نادرست است: سرعت/parity مبدل با دستگاه یکی نیست یا باس نویز دارد؛ تنظیم سریال مبدل، مقاومت ۱۲۰ اهم انتهای خط و شیلد را بررسی کنید.', { crc: true });
    return { unit: frame[0], pdu: frame.subarray(1, total - 2) };
  }

  parsePdu(unit, pdu, req) {
    const fc = pdu[0];
    if (fc & 0x80) {
      const code = pdu[1];
      throw new ModbusError(`پاسخ استثنای مودباس ${code}: ${EXCEPTION_TEXT[code] || 'نامشخص'}`, { exception: code });
    }
    if (fc !== req.fc) throw new ModbusError(`پاسخ با کد تابع ${fc} به جای ${req.fc} رسید`);
    const count = pdu[1];
    const data = pdu.subarray(2, 2 + count);
    if (fc === 1 || fc === 2) {
      const bits = [];
      for (let i = 0; i < req.length; i++) bits.push((data[i >> 3] >> (i & 7)) & 1);
      return bits;
    }
    const words = [];
    for (let i = 0; i + 1 < data.length; i += 2) words.push(data.readUInt16BE(i));
    if (words.length < req.length) throw new ModbusError(`پاسخ کوتاه: ${words.length} از ${req.length} رجیستر`);
    return words;
  }

  /** Read `length` registers/bits. Resolves with an array of numbers. */
  read(unitId, fc, address, length = 1) {
    if (![1, 2, 3, 4].includes(fc)) return Promise.reject(new ModbusError(`کد تابع ${fc} خواندنی نیست`));
    const job = async () => {
      await this.connect();
      // An attached socket is not closed on a timeout: wait a moment so a late answer is not taken for the next one.
      if (this.quietUntil && Date.now() < this.quietUntil) await new Promise(r => setTimeout(r, this.quietUntil - Date.now()));
      return new Promise((resolve, reject) => {
        this.txid = (this.txid + 1) & 0xffff;
        const pdu = Buffer.from([fc, address >> 8, address & 0xff, length >> 8, length & 0xff]);
        let frame;
        if (this.framing === 'rtu') {
          const body = Buffer.concat([Buffer.from([unitId & 0xff]), pdu]);
          const crc = Buffer.alloc(2);
          crc.writeUInt16LE(crc16(body));
          frame = Buffer.concat([body, crc]);
        } else {
          frame = Buffer.alloc(7 + pdu.length);
          frame.writeUInt16BE(this.txid, 0);
          frame.writeUInt16BE(0, 2);
          frame.writeUInt16BE(pdu.length + 1, 4);
          frame[6] = unitId & 0xff;
          pdu.copy(frame, 7);
        }
        const timer = setTimeout(() => {
          if (this.pending && this.pending.timer === timer) this.pending = null;
          // RTU has no transaction id: a late answer would be taken for the next one.
          if (this.framing === 'rtu' && this.attached) this.quietUntil = Date.now() + 300;
          else if (this.framing === 'rtu') this.close();
          reject(new ModbusError(`دستگاه ${unitId} روی ${this.host}:${this.port} در ${Math.round(this.timeoutMs / 100) / 10} ثانیه پاسخ نداد`, { timeout: true }));
        }, this.timeoutMs);
        this.pending = { resolve, reject, timer, txid: this.txid, fc, length };
        this.buffer = Buffer.alloc(0);
        this.socket.write(frame);
      });
    };
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }
}

module.exports = { ModbusClient, ModbusError, crc16 };
