import { deflateSync } from 'node:zlib';

// 零依赖 GLB writer（Task 7，与 src/glb/parse.ts reader 对偶：writer 只产出，
// 判定归 ruleEngine——本文件禁止 import qc/*）。确定性：无随机、无时钟，
// 同入参必字节级同输出（Buffer.equals 可验）。
// 容器面：12 字节头（magic 'glTF' / version 2 / total length）+ JSON chunk
// （0x20 补齐 4 字节对齐）+ 可选 BIN chunk（0x00 补齐）——chunk 对齐由 writer 负责。
// PNG：node zlib deflateSync 纯色 RGB 图，IHDR/IDAT/IEND 自算 CRC32（零三方依赖）。

export interface GlbWriteDoc {
  /** glTF JSON（POSITION accessor 的 min/max 由产出方负责——GLTF spec 要求，GLTFLoader 预览依赖） */
  json: object;
  /** BIN chunk 载荷（bufferView 已由产出方排布）；缺席则不出 BIN chunk */
  bin?: Buffer;
}

const MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_TYPE_JSON = 0x4e4f534a;
const CHUNK_TYPE_BIN = 0x004e4942;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function padTo4(len: number): number {
  return (4 - (len % 4)) % 4;
}

/**
 * 序列化 GLB 容器：JSON chunk 首位（reader 强制校验）、0x20 补齐 4 字节对齐；
 * BIN chunk 0x00 补齐；total length 回写头部 offset 8。
 */
export function writeGlb(doc: GlbWriteDoc): Buffer {
  const jsonRaw = Buffer.from(JSON.stringify(doc.json), 'utf8');
  const jsonChunkLen = jsonRaw.length + padTo4(jsonRaw.length);

  const binRaw = doc.bin ?? null;
  const binChunkLen = binRaw ? binRaw.length + padTo4(binRaw.length) : 0;

  const total = 12 + 8 + jsonChunkLen + (binRaw ? 8 + binChunkLen : 0);
  const out = Buffer.alloc(total);

  out.writeUInt32LE(MAGIC, 0);
  out.writeUInt32LE(GLB_VERSION, 4);
  out.writeUInt32LE(total, 8);

  let off = 12;
  out.writeUInt32LE(jsonChunkLen, off);
  out.writeUInt32LE(CHUNK_TYPE_JSON, off + 4);
  jsonRaw.copy(out, off + 8);
  out.fill(0x20, off + 8 + jsonRaw.length, off + 8 + jsonChunkLen);
  off += 8 + jsonChunkLen;

  if (binRaw) {
    out.writeUInt32LE(binChunkLen, off);
    out.writeUInt32LE(CHUNK_TYPE_BIN, off + 4);
    binRaw.copy(out, off + 8);
    out.fill(0x00, off + 8 + binRaw.length, off + 8 + binChunkLen);
  }

  return out;
}

// ---------- PNG（纯色 RGB，零依赖） ----------

let crcTable: Uint32Array | null = null;

function crc32(buf: Buffer): number {
  if (crcTable === null) {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    crcTable = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (crcTable[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * 纯色 RGB PNG：8bit/色 RGB（color type 2），每扫描行 filter byte 0x00 +
 * w×3 像素（固定灰 0xb4），deflateSync 压缩。确定性：同 (w, h) 字节级同输出。
 */
export function writeSolidPng(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  // [10..12] compression/filter/interlace 均 0（alloc 缺省）

  const rowBytes = 1 + w * 3;
  const raw = Buffer.alloc(rowBytes * h, 0xb4);
  for (let r = 0; r < h; r++) raw[r * rowBytes] = 0; // 每行 filter byte

  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
