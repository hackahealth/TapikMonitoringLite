// Copied from the main TAPIK server by lite/sync.js. Do not edit here.
/**
 * A minimal ZIP reader with no dependencies — the counterpart of the writer
 * in xlsx.js. Reads the central directory, so it copes with archives whose
 * local headers carry data descriptors (Excel, Windows "Send to → ZIP",
 * PVsyst's own project export).
 *
 * Supports "stored" (0) and "deflate" (8), which is everything Excel and
 * the common archivers produce. Encrypted entries are reported, not read.
 */
const zlib = require('zlib');

const MAX_ENTRY_BYTES = 200 * 1024 * 1024;   // refuse zip bombs

function findEndOfCentralDirectory(buf) {
  // The EOCD record is at least 22 bytes and may be followed by a comment
  // of up to 64 KB.
  const stop = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function isZip(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 22 && buf.readUInt32LE(0) === 0x04034b50;
}

/**
 * List the entries of an archive.
 * Returns [{ name, size, compressedSize, method, encrypted, read() }].
 */
function entries(buf) {
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) throw new Error('not_a_zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];

  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    // Bit 11 = UTF-8 names; older Windows archivers write the OEM code page,
    // which for the ASCII names PVsyst uses is the same thing.
    const name = rawName.toString(flags & 0x800 ? 'utf8' : 'latin1');
    p += 46 + nameLen + extraLen + commentLen;

    out.push({
      name, size, compressedSize, method,
      encrypted: !!(flags & 1),
      directory: name.endsWith('/'),
      read() {
        if (this.encrypted) throw new Error('encrypted_entry');
        if (size > MAX_ENTRY_BYTES) throw new Error('entry_too_large');
        if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('bad_local_header');
        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const start = localOffset + 30 + lNameLen + lExtraLen;
        const data = buf.subarray(start, start + compressedSize);
        if (method === 0) return Buffer.from(data);
        if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
        throw new Error('unsupported_compression');
      }
    });
  }
  return out;
}

/** Read every file into a { name: Buffer } map (directories skipped). */
function readAll(buf, filter = () => true) {
  const map = {};
  for (const e of entries(buf)) {
    if (e.directory || e.encrypted || !filter(e.name)) continue;
    map[e.name] = e.read();
  }
  return map;
}

module.exports = { isZip, entries, readAll };
