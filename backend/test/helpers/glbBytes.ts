// 测试专用最小 GLB 字节构造器（glTF 2.0 容器规范子集）：
// 12 字节头（magic 'glTF' + version 2 + total length）+
// JSON chunk（0x4E4F534A，0x20 补齐 4 字节对齐）+ 可选 BIN chunk（0x004E4942，0x00 补齐）。
// Task 5/6/7/9 测试夹具共用，禁在夹具里手拼字节。

const MAGIC = 0x46546c67; // 'glTF'
const VERSION = 2;
const CHUNK_TYPE_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_TYPE_BIN = 0x004e4942; // 'BIN'

function padTo4(len: number): number {
  return (4 - (len % 4)) % 4;
}

export function glbBuild(json: object, bin?: Buffer): Buffer {
  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = padTo4(jsonRaw.length);
  const jsonChunkLen = jsonRaw.length + jsonPad;

  const binRaw = bin ?? null;
  const binPad = binRaw ? padTo4(binRaw.length) : 0;
  const binChunkLen = binRaw ? binRaw.length + binPad : 0;

  const total = 12 + 8 + jsonChunkLen + (binRaw ? 8 + binChunkLen : 0);
  const out = Buffer.alloc(total);

  out.writeUInt32LE(MAGIC, 0);
  out.writeUInt32LE(VERSION, 4);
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
