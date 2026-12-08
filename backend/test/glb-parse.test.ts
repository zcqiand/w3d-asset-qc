import { describe, expect, it } from 'vitest';
import {
  declaredTriangleCount,
  GlbError,
  parseGlb,
  readImageSize,
} from '../src/glb/parse.js';
import { glbBuild } from './helpers/glbBytes.js';

// GLB 容器 reader 契约（glTF 2.0 容器规范，零依赖）：
// 坏 magic/过短 → NOT_A_GLB；version/total length/chunk 越界 → GLB_MALFORMED，
// message 带字节偏移；JSON chunk 必为第一 chunk，BIN 可缺席。

// ---------- PNG / JPEG 字节夹具（本文件专用，与 glbBytes 职责无关） ----------

function pngBytes(width: number, height: number): Buffer {
  // 8 字节签名 + IHDR 头（length/type）+ 宽高各 4 字节大端
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8); // IHDR data length
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function jpegBytes(width: number, height: number): Buffer {
  // SOI + SOF0 段（precision 8 + 大端高/宽 + 单分量占位）+ EOI
  const buf = Buffer.alloc(2 + 2 + 11 + 2);
  buf.writeUInt16BE(0xffd8, 0);
  let off = 2;
  buf.writeUInt16BE(0xffc0, off); // SOF0
  buf.writeUInt16BE(11, off + 2); // 段长（含长度字节自身）：2+1+2+2+3+1
  buf.writeUInt8(8, off + 4); // precision
  buf.writeUInt16BE(height, off + 5);
  buf.writeUInt16BE(width, off + 7);
  buf.writeUInt8(1, off + 9); // 分量数
  off += 2 + 11;
  buf.writeUInt16BE(0xffd9, off); // EOI
  return buf;
}

// ---------- parseGlb ----------

describe('parseGlb', () => {
  it('合法最小 GLB：解析出 json 深等，bin 为 null', () => {
    const json = { asset: { version: '2.0' }, nodes: [] };
    const doc = parseGlb(glbBuild(json));
    expect(doc.json).toEqual(json);
    expect(doc.bin).toBeNull();
  });

  it('带 BIN chunk：bin 字节原样切出', () => {
    const bin = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const doc = parseGlb(glbBuild({ asset: { version: '2.0' } }, bin));
    expect(doc.bin).not.toBeNull();
    expect(doc.bin?.equals(bin)).toBe(true);
  });

  it('纯垃圾字节 → GlbError NOT_A_GLB', () => {
    expect(() => parseGlb(Buffer.from('nope'))).toThrow(GlbError);
    try {
      parseGlb(Buffer.from('nope'));
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('NOT_A_GLB');
    }
  });

  it('短于 12 字节头 → NOT_A_GLB', () => {
    expect(() => parseGlb(Buffer.alloc(4))).toThrow(GlbError);
    try {
      parseGlb(Buffer.alloc(4));
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('NOT_A_GLB');
    }
  });

  it('magic 对但 version ≠ 2 → GLB_MALFORMED', () => {
    const buf = glbBuild({ asset: { version: '2.0' } });
    buf.writeUInt32LE(1, 4);
    try {
      parseGlb(buf);
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('GLB_MALFORMED');
      expect((err as GlbError).message).toContain('offset 4');
    }
  });

  it('declared total length ≠ 实际 buffer 长度 → GLB_MALFORMED', () => {
    const buf = glbBuild({ asset: { version: '2.0' } });
    buf.writeUInt32LE(buf.length + 8, 8);
    try {
      parseGlb(buf);
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('GLB_MALFORMED');
    }
  });

  it('JSON chunk 声明长度超 buffer 实长 → GLB_MALFORMED', () => {
    const buf = glbBuild({ asset: { version: '2.0' } });
    buf.writeUInt32LE(buf.length, 12); // JSON chunkLength 越界
    try {
      parseGlb(buf);
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('GLB_MALFORMED');
      expect((err as GlbError).message).toContain('offset 12');
    }
  });

  it('JSON chunk 声明长度不齐 4 字节边界 → GLB_MALFORMED', () => {
    // 头与 JSON chunk 头合法，chunkLength 落在奇数（奇数边界必不 4 对齐）
    const buf = Buffer.from(glbBuild({ asset: { version: '2.0' } }));
    buf.writeUInt32LE(1, 12);
    expect(() => parseGlb(buf)).toThrow(GlbError);
  });

  it('第一 chunk 非 JSON（BIN+JSON 双 chunk，合法 JSON 在后）→ GLB_MALFORMED', () => {
    // 首位强制探针：BIN 合法在前 + JSON 合法在后，整体字节自洽——
    // 唯一违规点=JSON 不在首位；无「no JSON chunk found」兜底路径，假覆盖不可复发。
    const jsonRaw = Buffer.from('{"asset":{"version":"2.0"}}', 'utf8');
    const jsonChunkLen = jsonRaw.length + (4 - (jsonRaw.length % 4)) % 4;
    const buf = Buffer.alloc(12 + 8 + jsonChunkLen + 8 + jsonChunkLen);
    buf.writeUInt32LE(0x46546c67, 0);
    buf.writeUInt32LE(2, 4);
    buf.writeUInt32LE(buf.length, 8);
    // 第一 chunk：BIN（合法形态）
    buf.writeUInt32LE(jsonChunkLen, 12);
    buf.writeUInt32LE(0x004e4942, 16);
    buf.fill(0x00, 20, 20 + jsonChunkLen);
    // 第二 chunk：JSON（本身完全合法）
    const jsonOff = 12 + 8 + jsonChunkLen;
    buf.writeUInt32LE(jsonChunkLen, jsonOff);
    buf.writeUInt32LE(0x4e4f534a, jsonOff + 4);
    jsonRaw.copy(buf, jsonOff + 8);
    buf.fill(0x20, jsonOff + 8 + jsonRaw.length, jsonOff + 8 + jsonChunkLen);
    try {
      parseGlb(buf);
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('GLB_MALFORMED');
      expect((err as GlbError).message).toContain('offset 16');
    }
  });

  it('JSON chunk 后跟未知 chunk 类型 → GLB_MALFORMED', () => {
    const jsonRaw = Buffer.from('{"asset":{"version":"2.0"}}', 'utf8');
    const jsonChunkLen = jsonRaw.length + (4 - (jsonRaw.length % 4)) % 4;
    const buf = Buffer.alloc(12 + 8 + jsonChunkLen + 8);
    buf.writeUInt32LE(0x46546c67, 0);
    buf.writeUInt32LE(2, 4);
    buf.writeUInt32LE(buf.length, 8);
    buf.writeUInt32LE(jsonChunkLen, 12);
    buf.writeUInt32LE(0x4e4f534a, 16);
    jsonRaw.copy(buf, 20);
    buf.fill(0x20, 20 + jsonRaw.length);
    buf.writeUInt32LE(0, 20 + jsonChunkLen);
    buf.writeUInt32LE(0xdeadbeef, 24 + jsonChunkLen); // 未知 chunk 类型
    try {
      parseGlb(buf);
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('GLB_MALFORMED');
    }
  });

  it('JSON chunk 不是合法 JSON → GLB_MALFORMED', () => {
    const bad = Buffer.from('{not-json', 'utf8');
    const buf = Buffer.alloc(12 + 8 + bad.length + (4 - (bad.length % 4)) % 4);
    buf.writeUInt32LE(0x46546c67, 0);
    buf.writeUInt32LE(2, 4);
    buf.writeUInt32LE(buf.length, 8);
    buf.writeUInt32LE(bad.length, 12);
    buf.writeUInt32LE(0x4e4f534a, 16);
    bad.copy(buf, 20);
    expect(() => parseGlb(buf)).toThrow(GlbError);
  });
});

// ---------- readImageSize ----------

describe('readImageSize', () => {
  it('PNG IHDR 定长偏移读出宽高', () => {
    expect(readImageSize(pngBytes(1024, 768))).toEqual({ width: 1024, height: 768 });
  });

  it('JPEG SOF0 标记扫描读出宽高', () => {
    expect(readImageSize(jpegBytes(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it('JPEG SOF2（渐进式）同样读出宽高', () => {
    const buf = jpegBytes(64, 32);
    buf.writeUInt16BE(0xffc2, 2); // SOF0 → SOF2
    expect(readImageSize(buf)).toEqual({ width: 64, height: 32 });
  });

  it('垃圾字节 → null', () => {
    expect(readImageSize(Buffer.from('nope'))).toBeNull();
    expect(readImageSize(Buffer.alloc(0))).toBeNull();
  });
});

// ---------- declaredTriangleCount ----------

describe('declaredTriangleCount', () => {
  const accessors = [{ count: 12 }, { count: 6 }, { count: 9 }];

  it('indexed 图元按 indices accessor count/3 计', () => {
    const json = {
      accessors,
      meshes: [
        {
          primitives: [{ mode: 4, indices: 0, attributes: { POSITION: 1 } }],
        },
      ],
    };
    expect(declaredTriangleCount(json)).toBe(4); // 12/3
  });

  it('非 indexed 图元按 POSITION accessor count/3 计', () => {
    const json = {
      accessors,
      meshes: [
        {
          primitives: [{ mode: 4, attributes: { POSITION: 1 } }],
        },
      ],
    };
    expect(declaredTriangleCount(json)).toBe(2); // 6/3
  });

  it('mode 存在且 ≠4 的图元跳过', () => {
    const json = {
      accessors,
      meshes: [
        {
          primitives: [
            { mode: 4, indices: 0 },
            { mode: 5, indices: 2 }, // TRIANGLE_STRIP
            { mode: 6, attributes: { POSITION: 2 } }, // TRIANGLE_FAN
            { mode: 1, indices: 2 }, // LINES
          ],
        },
      ],
    };
    expect(declaredTriangleCount(json)).toBe(4);
  });

  it('多 mesh 多 primitive 累加', () => {
    const json = {
      accessors,
      meshes: [
        { primitives: [{ mode: 4, indices: 0 }, { mode: 4, indices: 2 }] },
        { primitives: [{ mode: 4, attributes: { POSITION: 1 } }] },
      ],
    };
    expect(declaredTriangleCount(json)).toBe(4 + 3 + 2);
  });

  it('无 meshes / 空 primitives → 0', () => {
    expect(declaredTriangleCount({})).toBe(0);
    expect(declaredTriangleCount({ meshes: [{ primitives: [] }] })).toBe(0);
  });
});
