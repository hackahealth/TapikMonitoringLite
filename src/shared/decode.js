// Copied from the main TAPIK server by lite/sync.js. Do not edit here.
/**
 * Register words → typed, scaled values, exactly as the field logger does
 * (logger/logger/decode.py), plus the block planner (device_reader.plan_blocks).
 *
 * byte_order: big_endian (default), little_endian (low word first),
 * word_swapped (words reversed, big-endian bytes).
 */
const MAX_BLOCK_WORDS = 100;
const MAX_BLOCK_GAP = 4;

function wordsToBuffer(words, byteOrder) {
  const ws = byteOrder === 'word_swapped' ? [...words].reverse() : words;
  const buf = Buffer.alloc(ws.length * 2);
  ws.forEach((w, i) => {
    if (byteOrder === 'little_endian') buf.writeUInt16LE(w & 0xffff, i * 2);
    else buf.writeUInt16BE(w & 0xffff, i * 2);
  });
  return { buf, le: byteOrder === 'little_endian' };
}

function decode(words, register, byteOrder = 'big_endian') {
  const type = register.data_type || 'uint16';
  const scale = Number(register.scale) || 1;
  if (type === 'bool') return !!(words && words[0]);
  const { buf, le } = wordsToBuffer(words, byteOrder);
  let v;
  switch (type) {
    case 'uint16': v = le ? buf.readUInt16LE(0) : buf.readUInt16BE(0); break;
    case 'int16': v = le ? buf.readInt16LE(0) : buf.readInt16BE(0); break;
    case 'uint32': v = le ? buf.readUInt32LE(0) : buf.readUInt32BE(0); break;
    case 'int32': v = le ? buf.readInt32LE(0) : buf.readInt32BE(0); break;
    case 'uint64': v = Number(le ? buf.readBigUInt64LE(0) : buf.readBigUInt64BE(0)); break;
    case 'int64': v = Number(le ? buf.readBigInt64LE(0) : buf.readBigInt64BE(0)); break;
    case 'float32': v = le ? buf.readFloatLE(0) : buf.readFloatBE(0); break;
    default: throw new Error(`نوع داده ${type} پشتیبانی نمی‌شود`);
  }
  if (type === 'float32' || scale !== 1) return Math.round(v * scale * 1e6) / 1e6;
  return v;
}

/** Group registers into read blocks: fc 3/4 neighbours merged, anything else alone (fc null). */
function planBlocks(registers) {
  const blocks = [];
  const mergeable = {};
  for (const r of registers || []) {
    const fc = Number(r.function_code);
    const length = Math.max(1, Number(r.length) || 1);
    if (![3, 4].includes(fc) || !Number.isInteger(r.address) || length > MAX_BLOCK_WORDS) {
      blocks.push({ fc: null, registers: [r] });
      continue;
    }
    (mergeable[fc] = mergeable[fc] || []).push(r);
  }
  for (const [fcs, regs] of Object.entries(mergeable)) {
    const fc = Number(fcs);
    let cur = null;
    for (const r of [...regs].sort((a, b) => a.address - b.address)) {
      const start = r.address;
      const end = start + Math.max(1, Number(r.length) || 1);
      if (cur && start - cur.end <= MAX_BLOCK_GAP && end - cur.start <= MAX_BLOCK_WORDS) {
        cur.end = Math.max(cur.end, end);
        cur.registers.push(r);
      } else {
        cur = { fc, start, end, registers: [r] };
        blocks.push(cur);
      }
    }
  }
  for (const b of blocks) if (b.fc !== null) b.length = b.end - b.start;
  return blocks;
}

module.exports = { decode, planBlocks, MAX_BLOCK_WORDS };
