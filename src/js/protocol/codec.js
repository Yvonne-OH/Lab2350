/**
 * Lab2350 USB Protocol v1.0 — binary codec & chunk-safe frame parser.
 * Zero external dependencies; works in Browser and Node.js.
 */
import {
  FRAME_MAGIC, PROTOCOL_VERSION, HEADER_SIZE, CRC_SIZE, MAX_PAYLOAD,
  FLAGS, RESPONSE_FLAG, ERR,
} from './constants.js';

// ---- CRC32 (IEEE 802.3, reflected 0xEDB88320) ----
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

/** Compute CRC32 over an ArrayBufferView or ArrayBuffer. */
export function crc32(data, offset = 0, length = null) {
  let bytes;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data, offset, length ?? (data.byteLength - offset));
  else bytes = new Uint8Array(data.buffer, data.byteOffset + offset, length ?? (data.byteLength - offset));
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** CRC32 over a string (UTF-8), used for test vectors. */
export function crc32String(str) {
  return crc32(new TextEncoder().encode(str));
}

/**
 * Encode a frame into a fresh Uint8Array of length 20 + payload.length.
 * @param {number} seq
 * @param {number} cmd
 * @param {Uint8Array|ArrayBuffer|null} payload
 * @param {number} flags
 * @param {number} version
 */
export function encodeFrame(seq, cmd, payload = null, flags = FLAGS.SINGLE_FRAME, version = PROTOCOL_VERSION) {
  const body = payload == null
    ? new Uint8Array(0)
    : (payload instanceof ArrayBuffer ? new Uint8Array(payload) : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
  if (body.byteLength > MAX_PAYLOAD) throw new RangeError(`payload too large: ${body.byteLength}`);
  const out = new Uint8Array(HEADER_SIZE + body.byteLength + CRC_SIZE);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, FRAME_MAGIC, true);
  dv.setUint16(4, seq & 0xffff, true);
  dv.setUint8(6, version);
  dv.setUint8(7, flags);
  dv.setUint16(8, cmd & 0xffff, true);
  dv.setUint32(10, body.byteLength, true);
  dv.setUint16(14, 0, true);
  out.set(body, HEADER_SIZE);
  dv.setUint32(HEADER_SIZE + body.byteLength, crc32(out, 0, HEADER_SIZE + body.byteLength), true);
  return out;
}

/**
 * Decode a complete single frame buffer.
 * Returns null on magic mismatch, bad CRC, or truncated input.
 */
export function decodeFrame(buffer, byteOffset = 0, byteLength = null) {
  const bytes = new Uint8Array(buffer instanceof ArrayBuffer ? buffer : buffer.buffer,
    (buffer instanceof ArrayBuffer ? 0 : buffer.byteOffset) + byteOffset,
    byteLength ?? ((buffer instanceof ArrayBuffer ? buffer.byteLength : buffer.byteLength) - byteOffset));
  if (bytes.byteLength < HEADER_SIZE + CRC_SIZE) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== FRAME_MAGIC) return null;
  const length = dv.getUint32(10, true);
  if (length > MAX_PAYLOAD) return null;
  const total = HEADER_SIZE + length + CRC_SIZE;
  if (bytes.byteLength < total) return null;
  const expected = dv.getUint32(HEADER_SIZE + length, true);
  const actual = crc32(bytes, 0, HEADER_SIZE + length);
  if (expected !== actual) return null;
  return {
    seq: dv.getUint16(4, true),
    version: dv.getUint8(6),
    flags: dv.getUint8(7),
    cmd: dv.getUint16(8, true),
    length,
    payload: bytes.subarray(HEADER_SIZE, HEADER_SIZE + length),
    crc: expected,
    raw: bytes.subarray(0, total),
  };
}

/**
 * Chunk-safe streaming frame parser with magic resynchronisation.
 * Accepts arbitrary USB transfer chunks and emits complete frames via callback.
 */
export class FrameParser {
  constructor(onFrame, onError = null, maxBuffer = 2 * 1024 * 1024) {
    this.onFrame = onFrame;
    this.onError = onError;
    this.maxBuffer = maxBuffer;
    this.chunks = [];
    this.buffered = 0;
    this.discardedBytes = 0;
    this.crcErrors = 0;
    this.frameCount = 0;
  }

  push(chunk) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    this.chunks.push(bytes);
    this.buffered += bytes.byteLength;
    this._drain();
  }

  _join() {
    if (this.chunks.length === 1) return this.chunks[0];
    const all = new Uint8Array(this.buffered);
    let off = 0;
    for (const c of this.chunks) { all.set(c, off); off += c.byteLength; }
    this.chunks = [all];
    return all;
  }

  _drain() {
    let Guard = 0;
    while (this.buffered >= HEADER_SIZE + CRC_SIZE) {
      if (++Guard > 4096) break;
      const buf = this._join();
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      // Resync: find "LB25" magic at start
      if (dv.getUint32(0, true) !== FRAME_MAGIC) {
        let found = -1;
        for (let i = 1; i <= this.buffered - 4; i++) {
          if (dv.getUint32(i, true) === FRAME_MAGIC) { found = i; break; }
        }
        if (found >= 0) {
          this._consume(found);
          this.discardedBytes += found;
          this.onError?.({ type: 'DESYNC', skipped: found });
          continue;
        }
        const drop = Math.max(0, this.buffered - 3);
        this._consume(drop);
        this.discardedBytes += drop;
        this.onError?.({ type: 'NO_MAGIC', skipped: drop });
        continue;
      }
      const length = dv.getUint32(10, true);
      if (length > MAX_PAYLOAD) {
        this._consume(4);
        this.discardedBytes += 4;
        this.onError?.({ type: 'BAD_LENGTH', length });
        continue;
      }
      const total = HEADER_SIZE + length + CRC_SIZE;
      if (this.buffered < total) break; // need more bytes
      const frame = decodeFrame(buf, 0, total);
      if (!frame) {
        this.crcErrors++;
        this._consume(total); // skip whole damaged frame to keep sequence alignment
        this.discardedBytes += total;
        this.onError?.({ type: 'BAD_CRC', length });
        continue;
      }
      this._consume(total);
      this.frameCount++;
      this.onFrame(frame);
    }
    if (this.buffered > this.maxBuffer) {
      const drop = this.buffered - HEADER_SIZE;
      this._consume(drop);
      this.discardedBytes += drop;
      this.onError?.({ type: 'OVERFLOW', skipped: drop });
    }
  }

  _consume(n) {
    let left = n;
    while (left > 0 && this.chunks.length) {
      const first = this.chunks[0];
      if (first.byteLength <= left) {
        left -= first.byteLength;
        this.chunks.shift();
      } else {
        this.chunks[0] = first.subarray(left);
        left = 0;
      }
    }
    this.buffered -= n;
  }

  reset() {
    this.chunks = [];
    this.buffered = 0;
  }
}

/** Helper for building binary payloads with a DataView. */
export class PayloadWriter {
  constructor(size) {
    this.buf = new ArrayBuffer(size);
    this.dv = new DataView(this.buf);
    this.off = 0;
  }
  u8(v) { this.dv.setUint8(this.off, v); this.off += 1; return this; }
  u16(v) { this.dv.setUint16(this.off, v, true); this.off += 2; return this; }
  u32(v) { this.dv.setUint32(this.off, v >>> 0, true); this.off += 4; return this; }
  u64(v) { this.dv.setBigUint64(this.off, BigInt(v), true); this.off += 8; return this; }
  f32(v) { this.dv.setFloat32(this.off, v, true); this.off += 4; return this; }
  i16(v) { this.dv.setInt16(this.off, v, true); this.off += 2; return this; }
  bytes(arr) { new Uint8Array(this.buf, this.off).set(arr); this.off += arr.byteLength; return this; }
  get view() { return new Uint8Array(this.buf, 0, this.off); }
}

export class PayloadReader {
  constructor(payload) {
    this.bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
    this.dv = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.off = 0;
  }
  get remaining() { return this.bytes.byteLength - this.off; }
  u8() { const v = this.dv.getUint8(this.off); this.off += 1; return v; }
  u16() { const v = this.dv.getUint16(this.off, true); this.off += 2; return v; }
  u32() { const v = this.dv.getUint32(this.off, true); this.off += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.off, true); this.off += 8; return Number(v); }
  f32() { const v = this.dv.getFloat32(this.off, true); this.off += 4; return v; }
  i16() { const v = this.dv.getInt16(this.off, true); this.off += 2; return v; }
  skip(n) { this.off += n; return this; }
}

/** Extract structured error info from a response frame. */
export function parseError(frame) {
  if (!frame || !(frame.flags & FLAGS.ERROR)) return null;
  const r = new PayloadReader(frame.payload);
  return {
    code: r.remaining >= 2 ? r.u16() : ERR.UNSUPPORTED_CMD,
    failedCmd: r.remaining >= 2 ? r.u16() : frame.cmd & 0x7fff,
    detail: r.remaining >= 4 ? r.u32() : 0,
  };
}

/** Hex dump utility for protocol console. */
export function hexDump(bytes, maxBytes = 64) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const parts = [];
  for (let i = 0; i < Math.min(arr.length, maxBytes); i += 8) {
    parts.push(Array.from(arr.subarray(i, Math.min(i + 8, arr.length)))
      .map(b => b.toString(16).padStart(2, '0')).join(' '));
  }
  return parts.join('  ') + (arr.length > maxBytes ? ' …' : '');
}

export { RESPONSE_FLAG };
