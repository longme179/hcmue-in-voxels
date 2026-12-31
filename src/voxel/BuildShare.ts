import { SPARSE_CHUNK_VOLUME } from './SparseChunkGrid';

export interface SharedChunkEntry {
  cx: number;
  cy: number;
  cz: number;
  rle: Uint8Array;
}

export const BUILD_HASH_PREFIX = '#build=';
export const MAX_URL_TOKEN_CHARS = 28000;
const MAGIC_0 = 0x48;
const MAGIC_1 = 0x4d;
const MAGIC_2 = 0x56;
const MAGIC_3 = 0x42;
const FORMAT_VERSION = 1;
const MAX_CHUNKS = 2048;
const MAX_RLE_BYTES_PER_CHUNK = SPARSE_CHUNK_VOLUME * 3;
const COMP_NONE = 0;
const COMP_DEFLATE_RAW = 1;

function concatUint8(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], off);
    off += chunks[i].byteLength;
  }
  return out;
}

async function compressDeflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    void writer.write(copy).then(() => writer.close());
    const reader = cs.readable.getReader();
    const parts: Uint8Array[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) parts.push(value);
    }
    return concatUint8(parts);
  } catch {
    return null;
  }
}

async function decompressDeflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser lacks DecompressionStream support');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  void writer.write(copy).then(() => writer.close());
  const reader = ds.readable.getReader();
  const parts: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) parts.push(value);
  }
  return concatUint8(parts);
}

function packUncompressedPayload(entries: SharedChunkEntry[]): Uint8Array {
  const valid = entries.filter((e) => e.rle.byteLength > 0 && e.rle.byteLength <= MAX_RLE_BYTES_PER_CHUNK);
  if (valid.length > MAX_CHUNKS) {
    throw new Error(`Build exceeds maximum chunk limit (${MAX_CHUNKS})`);
  }
  let size = 7;
  for (let i = 0; i < valid.length; i++) {
    size += 10 + valid[i].rle.byteLength;
  }
  const buf = new ArrayBuffer(size);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  bytes[0] = MAGIC_0;
  bytes[1] = MAGIC_1;
  bytes[2] = MAGIC_2;
  bytes[3] = MAGIC_3;
  bytes[4] = FORMAT_VERSION;
  view.setUint16(5, valid.length, true);

  let off = 7;
  for (let i = 0; i < valid.length; i++) {
    const e = valid[i];
    view.setInt16(off, e.cx, true);
    view.setInt16(off + 2, e.cy, true);
    view.setInt16(off + 4, e.cz, true);
    view.setUint32(off + 6, e.rle.byteLength, true);
    off += 10;
    bytes.set(e.rle, off);
    off += e.rle.byteLength;
  }
  return bytes;
}

function unpackUncompressedPayload(bytes: Uint8Array): SharedChunkEntry[] {
  if (bytes.byteLength < 7) throw new Error('Build payload is truncated');
  if (bytes[0] !== MAGIC_0 || bytes[1] !== MAGIC_1 || bytes[2] !== MAGIC_2 || bytes[3] !== MAGIC_3) {
    throw new Error('Invalid build file header');
  }
  if (bytes[4] !== FORMAT_VERSION) {
    throw new Error(`Unsupported build format version ${bytes[4]}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(5, true);
  if (count > MAX_CHUNKS) {
    throw new Error(`Chunk count ${count} exceeds safety limit`);
  }

  const out: SharedChunkEntry[] = [];
  let off = 7;
  for (let i = 0; i < count; i++) {
    if (off + 10 > bytes.byteLength) throw new Error('Unexpected end of build chunk header');
    const cx = view.getInt16(off, true);
    const cy = view.getInt16(off + 2, true);
    const cz = view.getInt16(off + 4, true);
    const rleLen = view.getUint32(off + 6, true);
    off += 10;
    if (rleLen > MAX_RLE_BYTES_PER_CHUNK || off + rleLen > bytes.byteLength) {
      throw new Error('Invalid RLE chunk length in build payload');
    }
    const rle = bytes.slice(off, off + rleLen);
    off += rleLen;
    out.push({ cx, cy, cz, rle });
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(token: string): Uint8Array {
  const cleaned = token.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const binary = atob(cleaned + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function encodeBuildBytes(entries: SharedChunkEntry[]): Promise<Uint8Array> {
  const raw = packUncompressedPayload(entries);
  const compressed = await compressDeflateRaw(raw);
  if (compressed && compressed.byteLength < raw.byteLength) {
    const out = new Uint8Array(1 + compressed.byteLength);
    out[0] = COMP_DEFLATE_RAW;
    out.set(compressed, 1);
    return out;
  }
  const out = new Uint8Array(1 + raw.byteLength);
  out[0] = COMP_NONE;
  out.set(raw, 1);
  return out;
}

export async function decodeBuildBytes(envelope: Uint8Array): Promise<SharedChunkEntry[]> {
  if (envelope.byteLength < 2) throw new Error('Build payload is empty');
  const mode = envelope[0];
  if (mode === COMP_DEFLATE_RAW) {
    const raw = await decompressDeflateRaw(envelope.subarray(1));
    return unpackUncompressedPayload(raw);
  }
  if (mode === COMP_NONE) {
    return unpackUncompressedPayload(envelope.subarray(1));
  }
  if (envelope[0] === MAGIC_0 && envelope[1] === MAGIC_1) {
    return unpackUncompressedPayload(envelope);
  }
  throw new Error('Unrecognized build compression flag');
}

export async function encodeBuildToUrlToken(entries: SharedChunkEntry[]): Promise<string> {
  const bytes = await encodeBuildBytes(entries);
  return toBase64Url(bytes);
}

export function extractBuildTokenFromString(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const hashIdx = trimmed.indexOf(BUILD_HASH_PREFIX);
  if (hashIdx >= 0) {
    const after = trimmed.slice(hashIdx + BUILD_HASH_PREFIX.length);
    const amp = after.indexOf('&');
    return (amp >= 0 ? after.slice(0, amp) : after).trim();
  }
  return trimmed;
}

export async function decodeBuildFromUrlToken(rawInput: string): Promise<SharedChunkEntry[]> {
  const token = extractBuildTokenFromString(rawInput);
  if (!token) throw new Error('Missing build token');
  const bytes = fromBase64Url(token);
  return decodeBuildBytes(bytes);
}

export function extractBuildTokenFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash;
  if (!hash || !hash.includes(BUILD_HASH_PREFIX)) return null;
  return extractBuildTokenFromString(hash);
}
