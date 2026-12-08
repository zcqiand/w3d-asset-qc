import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseGlb, type GlbDoc } from '../src/glb/parse.js';
import { loadRedlines, type RedlineConfig } from '../src/qc/redlines.js';
import { checkAsset } from '../src/qc/ruleEngine.js';
import type { RuleItem } from '../src/qc/types.js';
import { glbBuild } from './helpers/glbBytes.js';

// 规则引擎四项判定契约（ch11 表 11-1 红线消费制）：
// 阈值/正则/裁决词全部取自 redlines 参数（本测试用真实 redlines.json 加载证明），
// 引擎零内嵌数值；fileVerdict = 四项最劣（pass<warn<block）；空场景四项空退化不炸。

const REAL_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'redlines.json');

function realConfig(): RedlineConfig {
  return loadRedlines(REAL_PATH);
}

function doc(json: object, bin?: Buffer): GlbDoc {
  return parseGlb(glbBuild(json, bin));
}

function itemOf(items: RuleItem[], id: RuleItem['item']): RuleItem {
  const found = items.find((entry) => entry.item === id);
  expect(found, `items 应含 ${id}`).toBeDefined();
  return found as RuleItem;
}

// ---------- 本文件专用 PNG 字节夹具（IHDR 头内嵌宽高，供 bufferView 贴图读尺寸） ----------

function pngBytes(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8); // IHDR data length
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

/** 单贴图资产：PNG 经 bufferView 内嵌（Task 7 samples writer 同形状） */
function textureDoc(width: number, height: number): GlbDoc {
  const png = pngBytes(width, height);
  return doc(
    {
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: png.length }],
      images: [{ bufferView: 0, mimeType: 'image/png' }],
      textures: [{ source: 0 }],
    },
    png,
  );
}

function multiTextureDoc(sizes: ReadonlyArray<readonly [number, number]>): GlbDoc {
  const pngs = sizes.map(([w, h]) => pngBytes(w, h));
  const bin = Buffer.concat(pngs);
  let offset = 0;
  const bufferViews = pngs.map((png) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: png.length };
    offset += png.length;
    return view;
  });
  return doc(
    {
      bufferViews,
      images: pngs.map((_, i) => ({ bufferView: i, mimeType: 'image/png' })),
      textures: pngs.map((_, i) => ({ source: i })),
    },
    bin,
  );
}

const MATERIAL_OK = { name: 'mat', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } };

/** 单 indexed 三角形网格面数资产（count/3 = 面数；挂有效材质免材质项串扰） */
function faceJson(triangles: number): object {
  return {
    accessors: [{ count: triangles * 3 }],
    meshes: [{ name: 'mesh', primitives: [{ mode: 4, indices: 0, material: 0 }] }],
    materials: [MATERIAL_OK],
  };
}

function faceDoc(triangles: number): GlbDoc {
  return doc(faceJson(triangles));
}

// ---------- 面数（阈值逐档边界） ----------

describe('checkAsset 面数', () => {
  const cfg = realConfig();

  it('12 面 → pass，reading = `12 三角面`', () => {
    const { items, fileVerdict } = checkAsset(faceDoc(12), 'prop-crate-a', cfg);
    const face = itemOf(items, '面数');
    expect(face.verdict).toBe('pass');
    expect(face.reading).toBe('12 三角面');
    expect(fileVerdict).toBe('pass');
  });

  it('30000 面 → pass（warn 阈值恰含）', () => {
    const { items } = checkAsset(faceDoc(30000), 'prop-crate-a', cfg);
    expect(itemOf(items, '面数').verdict).toBe('pass');
  });

  it('30001 面 → warn', () => {
    const { items } = checkAsset(faceDoc(30001), 'prop-crate-a', cfg);
    expect(itemOf(items, '面数').verdict).toBe('warn');
  });

  it('50000 面 → warn（block 阈值恰含）', () => {
    const { items } = checkAsset(faceDoc(50000), 'prop-crate-a', cfg);
    expect(itemOf(items, '面数').verdict).toBe('warn');
  });

  it('50001 面 → block', () => {
    const { items, fileVerdict } = checkAsset(faceDoc(50001), 'prop-crate-a', cfg);
    expect(itemOf(items, '面数').verdict).toBe('block');
    expect(fileVerdict).toBe('block');
  });

  it('阈值消费制：改 redlines 参数（warn 100/block 200）判定随之翻，引擎不内嵌数值', () => {
    const custom: RedlineConfig = {
      source: 'test',
      items: [
        { id: '面数', warn: 100, block: 200, unit: '三角面', basis: 'test' },
        { id: '命名', pattern: '^[a-z0-9][a-z0-9-]*$', scope: ['文件名'], verdictOnViolation: 'block', basis: 'test' },
        { id: '贴图尺寸', maxEdgeBlock: 2048, nonPowerOfTwoVerdict: 'warn', unreadableTextureVerdict: 'warn', basis: 'test' },
        { id: '材质完整性', requirement: 'test', verdictOnViolation: 'block', basis: 'test' },
      ],
    };
    const { items } = checkAsset(faceDoc(30000), 'prop-crate-a', custom);
    expect(itemOf(items, '面数').verdict).toBe('block');
    expect(itemOf(items, '面数').reading).toBe('30000 三角面');
  });
});

// ---------- 命名（四域扫描 + 违例全列） ----------

describe('checkAsset 命名', () => {
  const cfg = realConfig();

  it('文件名/节点/网格/材质全合规 → pass', () => {
    const glb = doc({
      nodes: [{ name: 'prop-crate-root' }],
      meshes: [{ name: 'prop-crate-mesh', primitives: [] }],
      materials: [{ name: 'prop-crate-mat', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }],
    });
    const { items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '命名').verdict).toBe('pass');
  });

  it('文件名违例（Prop.Crate）→ block，detail 列出名字与所属类', () => {
    const { items } = checkAsset(doc({ asset: { version: '2.0' } }), 'Prop.Crate', cfg);
    const naming = itemOf(items, '命名');
    expect(naming.verdict).toBe('block');
    expect(naming.detail).toContain('文件名');
    expect(naming.detail).toContain('Prop.Crate');
  });

  it('节点/网格/材质各 1 违例 → block，detail 列出全部违例名与所属类', () => {
    const glb = doc({
      nodes: [{ name: 'Node_01' }],
      meshes: [{ name: 'Mesh001', primitives: [] }],
      materials: [{ name: 'Mat Alpha', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }],
    });
    const { items, fileVerdict } = checkAsset(glb, 'prop-crate-a', cfg);
    const naming = itemOf(items, '命名');
    expect(naming.verdict).toBe('block');
    expect(naming.detail).toContain('Node_01');
    expect(naming.detail).toContain('节点');
    expect(naming.detail).toContain('Mesh001');
    expect(naming.detail).toContain('网格');
    expect(naming.detail).toContain('Mat Alpha');
    expect(naming.detail).toContain('材质');
    expect(fileVerdict).toBe('block');
  });

  it('name 缺失与空串各按违例计', () => {
    const glb = doc({
      nodes: [{}, { name: '' }, { name: 'ok-node' }],
      meshes: [{ name: 'ok-mesh', primitives: [] }],
    });
    const { items } = checkAsset(glb, 'ok-file', cfg);
    const naming = itemOf(items, '命名');
    expect(naming.verdict).toBe('block');
    expect(naming.detail).toContain('节点');
  });

  it('空场景零名称 → 命名 pass（vacuous）', () => {
    const { items } = checkAsset(doc({ asset: { version: '2.0' } }), 'prop-crate-a', cfg);
    expect(itemOf(items, '命名').verdict).toBe('pass');
  });
});

// ---------- 贴图尺寸 ----------

describe('checkAsset 贴图尺寸', () => {
  const cfg = realConfig();

  it('1024×1024 → pass', () => {
    const { items } = checkAsset(textureDoc(1024, 1024), 'prop-crate-a', cfg);
    expect(itemOf(items, '贴图尺寸').verdict).toBe('pass');
  });

  it('1536×1536 → warn（非 2 的幂）', () => {
    const { items, fileVerdict } = checkAsset(textureDoc(1536, 1536), 'prop-crate-a', cfg);
    const texture = itemOf(items, '贴图尺寸');
    expect(texture.verdict).toBe('warn');
    expect(fileVerdict).toBe('warn');
  });

  it('4096×4096 → block（超 maxEdgeBlock）', () => {
    const { items, fileVerdict } = checkAsset(textureDoc(4096, 4096), 'prop-crate-a', cfg);
    const texture = itemOf(items, '贴图尺寸');
    expect(texture.verdict).toBe('block');
    expect(fileVerdict).toBe('block');
  });

  it('零贴图 → pass', () => {
    const { items } = checkAsset(doc({ asset: { version: '2.0' } }), 'prop-crate-a', cfg);
    expect(itemOf(items, '贴图尺寸').verdict).toBe('pass');
  });

  it('多贴图取最劣：1024+1536 → warn；1536+4096 → block', () => {
    expect(itemOf(checkAsset(multiTextureDoc([[1024, 1024], [1536, 1536]]), 'a', cfg).items, '贴图尺寸').verdict).toBe('warn');
    expect(itemOf(checkAsset(multiTextureDoc([[1536, 1536], [4096, 4096]]), 'a', cfg).items, '贴图尺寸').verdict).toBe('block');
  });

  // 不可读贴图 warn 化（终审波 2026-12-08 人裁）：外部 uri / 坏字节不许静默 pass
  it('外部 uri 贴图（引擎零 I/O 不可读）→ warn，detail 含不可读计数，fileVerdict 随之 warn', () => {
    const glb = doc({
      images: [{ uri: 'textures/external.png', mimeType: 'image/png' }],
      textures: [{ source: 0 }],
    });
    const { items, fileVerdict } = checkAsset(glb, 'prop-crate-a', cfg);
    const texture = itemOf(items, '贴图尺寸');
    expect(texture.verdict).toBe('warn');
    expect(texture.detail).toContain('1 张');
    expect(texture.detail).toContain('不可读');
    expect(fileVerdict).toBe('warn');
  });

  it('坏字节贴图（bufferView 非 PNG/JPEG）→ warn，fileVerdict 随之 warn', () => {
    const garbage = Buffer.alloc(32, 0xde);
    const glb = doc(
      {
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: garbage.length }],
        images: [{ bufferView: 0, mimeType: 'image/png' }],
        textures: [{ source: 0 }],
      },
      garbage,
    );
    const { items, fileVerdict } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '贴图尺寸').verdict).toBe('warn');
    expect(fileVerdict).toBe('warn');
  });

  it('多贴图取最劣：可读 4096（block）+ 外部 uri（warn）→ block', () => {
    const glb = doc({
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pngBytes(4096, 4096).length }],
      images: [
        { bufferView: 0, mimeType: 'image/png' },
        { uri: 'textures/external.png', mimeType: 'image/png' },
      ],
      textures: [{ source: 0 }, { source: 1 }],
    }, pngBytes(4096, 4096));
    expect(itemOf(checkAsset(glb, 'a', cfg).items, '贴图尺寸').verdict).toBe('block');
  });

  it('裁决词消费制：custom unreadableTextureVerdict=block → 外部 uri 判 block，引擎零内嵌裁决词', () => {
    const custom: RedlineConfig = {
      source: 'test',
      items: [
        { id: '面数', warn: 100, block: 200, unit: '三角面', basis: 'test' },
        { id: '命名', pattern: '^[a-z0-9][a-z0-9-]*$', scope: ['文件名'], verdictOnViolation: 'block', basis: 'test' },
        { id: '贴图尺寸', maxEdgeBlock: 2048, nonPowerOfTwoVerdict: 'warn', unreadableTextureVerdict: 'block', basis: 'test' },
        { id: '材质完整性', requirement: 'test', verdictOnViolation: 'block', basis: 'test' },
      ],
    };
    const glb = doc({
      images: [{ uri: 'textures/external.png', mimeType: 'image/png' }],
      textures: [{ source: 0 }],
    });
    expect(itemOf(checkAsset(glb, 'a', custom).items, '贴图尺寸').verdict).toBe('block');
  });
});

// ---------- 材质完整性 ----------

describe('checkAsset 材质完整性', () => {
  const cfg = realConfig();

  it('图元挂有效材质且 baseColorFactor 四元素 → pass', () => {
    const glb = doc({
      meshes: [{ name: 'mesh', primitives: [{ material: 0 }, { material: 0 }] }],
      materials: [MATERIAL_OK],
    });
    const { items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('pass');
  });

  it('material 索引指向存在材质但无 baseColorFactor → block', () => {
    const glb = doc({
      meshes: [{ name: 'mesh', primitives: [{ material: 0 }] }],
      materials: [{ name: 'mat', pbrMetallicRoughness: {} }],
    });
    const { items, fileVerdict } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('block');
    expect(fileVerdict).toBe('block');
  });

  it('baseColorFactor 非四元素 → block', () => {
    const glb = doc({
      meshes: [{ name: 'mesh', primitives: [{ material: 0 }] }],
      materials: [{ name: 'mat', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0] } }],
    });
    const { items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('block');
  });

  it('material 索引越界 → block', () => {
    const glb = doc({
      meshes: [{ name: 'mesh', primitives: [{ material: 5 }] }],
      materials: [MATERIAL_OK],
    });
    const { items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('block');
  });

  it('图元未挂 material 字段 → block（须挂接有效材质）', () => {
    const glb = doc({
      meshes: [{ name: 'mesh', primitives: [{ attributes: { POSITION: 0 } }] }],
      materials: [MATERIAL_OK],
    });
    const { items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('block');
  });

  it('零图元 → pass（vacuous）', () => {
    const glb = doc({ meshes: [{ name: 'mesh', primitives: [] }] });
    const { items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('pass');
  });

  it('零网格 → pass（vacuous）', () => {
    const { items } = checkAsset(doc({ asset: { version: '2.0' } }), 'prop-crate-a', cfg);
    expect(itemOf(items, '材质完整性').verdict).toBe('pass');
  });
});

// ---------- 空场景退化 + 汇总判级 ----------

describe('checkAsset 空场景与 fileVerdict', () => {
  const cfg = realConfig();

  it('空场景（零 nodes/meshes）：四项全 pass，fileVerdict pass，不 throw', () => {
    const { items, fileVerdict } = checkAsset(doc({ asset: { version: '2.0' } }), 'prop-crate-a', cfg);
    expect(items.map((entry) => entry.item)).toEqual(['面数', '命名', '贴图尺寸', '材质完整性']);
    expect(items.every((entry) => entry.verdict === 'pass')).toBe(true);
    expect(fileVerdict).toBe('pass');
  });

  it('fileVerdict = 四项最劣：面数 warn + 贴图 block → block', () => {
    const png = pngBytes(4096, 4096);
    const glb = doc(
      {
        accessors: [{ count: 120000 }],
        meshes: [{ name: 'mesh', primitives: [{ mode: 4, indices: 0 }] }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: png.length }],
        images: [{ bufferView: 0, mimeType: 'image/png' }],
        textures: [{ source: 0 }],
      },
      png,
    );
    const { fileVerdict } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(fileVerdict).toBe('block');
  });

  it('fileVerdict = 四项最劣：仅面数 warn → warn', () => {
    const glb = doc(faceJson(40000));
    const { fileVerdict, items } = checkAsset(glb, 'prop-crate-a', cfg);
    expect(items.some((entry) => entry.verdict === 'warn')).toBe(true);
    expect(items.every((entry) => entry.verdict !== 'block')).toBe(true);
    expect(fileVerdict).toBe('warn');
  });
});
