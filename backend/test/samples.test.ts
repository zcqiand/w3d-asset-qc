import { describe, expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { declaredTriangleCount, parseGlb, readImageSize } from '../src/glb/parse.js';
import type { GlbDoc } from '../src/glb/parse.js';
import { checkAsset } from '../src/qc/ruleEngine.js';
import { loadRedlines } from '../src/qc/redlines.js';
import { buildSample, buildSamples, type SampleId } from '../src/samples/generate.js';
import { writeSolidPng } from '../src/samples/writer.js';

// 三档样本生成器契约（Task 7，ch11 §11.3 记载逐档咬合）：
// 合格档 12 面/1024² 全合规 → pass；踩线档 34848 面（132²×2 精确命中）/1536²
// （面数+贴图尺寸两警告）→ warn；违规件 80012 面（200×200 网格 + 12 三角补片）/
// 4096²/恰 5 处命名违例/2 图元 1 无材质 → block。
// writer/reader 对偶：writer 产出、引擎判定——writer 不 import ruleEngine，
// 阈值只从 redlines.json 读（判定侧）。
// 确定性硬约束：无 Math.random/Date.now，顶点扰动固定算式，双拍 Buffer.equals。

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

interface SampleManifestRow {
  id: string;
  tier: string;
  expectedTriangles: number;
  expectedTexture: number;
}

const manifest = JSON.parse(
  readFileSync(join(DATA_DIR, 'samples.json'), 'utf8'),
) as SampleManifestRow[];

const EXPECTED_IDS = ['prop-crate-a', 'prop-statue-b', 'prop-ruin-c'] as const;

/** 贴图字节：images[0].bufferView 切 BIN 实数据（与规则引擎 imageBytes 同法） */
function readSampleTextureBytes(doc: GlbDoc): Buffer {
  const images = doc.json.images as { bufferView?: number }[] | undefined;
  const viewIndex = images?.[0]?.bufferView;
  if (typeof viewIndex !== 'number' || doc.bin === null) {
    throw new Error(`sample has no readable embedded image (bufferView=${String(viewIndex)})`);
  }
  const view = doc.json.bufferViews?.[viewIndex];
  const offset = view?.byteOffset;
  const length = view?.byteLength;
  if (typeof offset !== 'number' || typeof length !== 'number') {
    throw new Error(`sample image bufferView ${viewIndex} lacks offset/length`);
  }
  return doc.bin.subarray(offset, offset + length);
}

function sampleDoc(id: string): GlbDoc {
  const buf = buildSamples().get(id);
  if (buf === undefined) throw new Error(`buildSamples() missing id: ${id}`);
  return parseGlb(buf);
}

describe('samples.json 清单（三行封闭）', () => {
  it('恰三行，id 与档位一一对应', () => {
    expect(manifest).toHaveLength(3);
    expect(manifest.map((row) => row.id)).toEqual(EXPECTED_IDS);
    expect(manifest.map((row) => row.tier)).toEqual(['合格档', '踩线档', '违规件']);
  });

  it('预期读数与 ch11 §11.3 记载逐字一致', () => {
    expect(manifest.map((row) => row.expectedTriangles)).toEqual([12, 34848, 80012]);
    expect(manifest.map((row) => row.expectedTexture)).toEqual([1024, 1536, 4096]);
  });
});

describe('buildSamples 容器合法性', () => {
  it('三件样本 id 齐全', () => {
    for (const id of EXPECTED_IDS) {
      expect(buildSamples().has(id)).toBe(true);
    }
  });

  it.each(EXPECTED_IDS)('%s 过 parseGlb 不炸且 asset.version=2.0', (id) => {
    const doc = sampleDoc(id);
    expect(doc.json.asset?.version).toBe('2.0');
  });
});

describe('声明读数逐档咬合', () => {
  it.each(manifest)('$id 面/贴图读数精确命中', (row) => {
    const doc = sampleDoc(row.id);
    expect(declaredTriangleCount(doc.json)).toBe(row.expectedTriangles);
    const dims = readImageSize(readSampleTextureBytes(doc));
    expect(dims).not.toBeNull();
    expect(dims?.width).toBe(row.expectedTexture);
    expect(dims?.height).toBe(row.expectedTexture);
  });

  it('statue-b 面数 = 132²×2 精确命中（踩线档两警告的来源）', () => {
    const doc = sampleDoc('prop-statue-b');
    expect(132 * 132 * 2).toBe(34848);
    expect(declaredTriangleCount(doc.json)).toBe(34848);
  });

  it('ruin-c 面数 = 200×200 网格 80000 + 12 三角补片', () => {
    const doc = sampleDoc('prop-ruin-c');
    expect(200 * 200 * 2).toBe(80000);
    expect(declaredTriangleCount(doc.json)).toBe(80012);
  });
});

describe('违规件结构面（恰 5 处命名违例 / 恰 1 图元缺材质）', () => {
  it('ruin-c 恰 2 图元，其中恰 1 个无 material', () => {
    const doc = sampleDoc('prop-ruin-c');
    const primitives = doc.json.meshes?.[0]?.primitives ?? [];
    expect(primitives).toHaveLength(2);
    const withoutMaterial = primitives.filter((p) => typeof p.material !== 'number');
    expect(withoutMaterial).toHaveLength(1);
  });

  it('crate-a / statue-b 全部图元挂材质（对照面）', () => {
    for (const id of ['prop-crate-a', 'prop-statue-b']) {
      const doc = sampleDoc(id);
      const primitives = doc.json.meshes?.[0]?.primitives ?? [];
      expect(primitives.length).toBeGreaterThan(0);
      for (const p of primitives) expect(typeof p.material).toBe('number');
    }
  });
});

describe('四项判定逐档咬合（真实 redlines.json，判定侧消费）', () => {
  const redlines = loadRedlines(join(DATA_DIR, 'redlines.json'));

  function verdictOf(id: string): ReturnType<typeof checkAsset> {
    // 文件名 scope 传 id 本体（pattern 禁点号，.glb 扩展名另行入档不算样本内容违例）
    return checkAsset(sampleDoc(id), id, redlines);
  }

  it('合格档 prop-crate-a 四项全 pass → fileVerdict pass', () => {
    const result = verdictOf('prop-crate-a');
    for (const item of result.items) expect(item.verdict).toBe('pass');
    expect(result.fileVerdict).toBe('pass');
  });

  it('踩线档 prop-statue-b 恰两警告（面数+贴图尺寸）→ fileVerdict warn', () => {
    const result = verdictOf('prop-statue-b');
    const warned = result.items.filter((item) => item.verdict === 'warn');
    expect(warned.map((item) => item.item)).toEqual(['面数', '贴图尺寸']);
    expect(result.fileVerdict).toBe('warn');
  });

  it('违规件 prop-ruin-c 四项全触发 → fileVerdict block', () => {
    const result = verdictOf('prop-ruin-c');
    for (const item of result.items) expect(item.verdict).toBe('block');
    expect(result.fileVerdict).toBe('block');
  });

  it('ruin-c 命名违例恰 5 处、材质恰 1/2 图元合规', () => {
    const result = verdictOf('prop-ruin-c');
    const naming = result.items.find((item) => item.item === '命名');
    expect(naming?.reading).toBe('5 处命名违例');
    const material = result.items.find((item) => item.item === '材质完整性');
    expect(material?.reading).toBe('1/2 图元合规');
  });
});

describe('确定性双拍（同输入字节级同输出）', () => {
  it.each(EXPECTED_IDS)('%s 两次独立生成 Buffer.equals 逐字节相等', (id) => {
    const first = buildSample(id);
    const second = buildSample(id);
    expect(first.equals(second)).toBe(true);
  });

  it('buildSamples() 内存件与纯函数产物一致（不落盘）', () => {
    for (const id of EXPECTED_IDS) {
      expect(buildSamples().get(id)?.equals(buildSample(id))).toBe(true);
    }
  });

  it('buildSample 未知 id fail-fast', () => {
    expect(() => buildSample('no-such-id' as SampleId)).toThrow();
  });
});

describe('writeSolidPng（node zlib deflateSync 纯色图）', () => {
  it('尺寸回读与请求一致且为合法 PNG 签名', () => {
    const png = writeSolidPng(64, 32);
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    const dims = readImageSize(png);
    expect(dims).toEqual({ width: 64, height: 32 });
  });
});
