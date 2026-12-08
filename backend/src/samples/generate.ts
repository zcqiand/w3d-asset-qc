import { writeGlb, writeSolidPng } from './writer.js';

// 三档样本确定性生成器（Task 7，ch11 §11.3 记载逐档咬合）：
// 合格档 prop-crate-a（12 面/1024²/全合规 → pass）、踩线档 prop-statue-b
// （34848=132²×2 精确命中/1536² 非幂 → 面数+贴图尺寸两警告 → warn）、
// 违规件 prop-ruin-c（80012=200×200 网格 80000+12 三角补片/4096²/恰 5 处
// 命名违例/2 图元 1 无材质 → 四项全触发 → block）。
// 判定阈值/裁决词只归 redlines.json + ruleEngine（writer/reader 对偶：
// 本文件只产出，不 import qc/ruleEngine）。
// 确定性硬约束：无 Math.random/Date.now——顶点扰动固定算式 (序号 % 7) × 0.01；
// 同入参两次生成 Buffer.equals 字节级相等（测试双拍在案）。
// 样本内存生成不落盘（Task 9 消费）：buildSamples() 惰性单例 Map，
// 启动期一次构建，无任何运行时磁盘写入。

export type SampleId = 'prop-crate-a' | 'prop-statue-b' | 'prop-ruin-c';

export const SAMPLE_IDS: readonly SampleId[] = ['prop-crate-a', 'prop-statue-b', 'prop-ruin-c'];

interface MeshPart {
  positions: number[][];
  indices: number[];
  /** 挂接材质下标；null = 故意不挂材质（违规件第 2 图元） */
  materialIndex: number | null;
}

interface SampleSpec {
  nodeNames: string[];
  meshName: string;
  materialNames: string[];
  parts: MeshPart[];
  pngWidth: number;
  pngHeight: number;
}

// ---------- 几何部件（全固定算式） ----------

/** 索引立方体：8 顶点 36 索引 = 12 三角（合格档） */
function cubePart(materialIndex: number | null): MeshPart {
  const s = 0.5;
  const positions = [
    [-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s],
    [-s, -s, -s], [s, -s, -s], [s, s, -s], [-s, s, -s],
  ];
  const indices = [
    0, 1, 2, 0, 2, 3, // front z+
    5, 4, 7, 5, 7, 6, // back z-
    1, 5, 6, 1, 6, 2, // right x+
    4, 0, 3, 4, 3, 7, // left x-
    3, 2, 6, 3, 6, 7, // top y+
    4, 5, 1, 4, 1, 0, // bottom y-
  ];
  return { positions, indices, materialIndex };
}

/**
 * n×n 网格：(n+1)² 顶点、n²格 × 2 三角 = 2n² 精确命中（踩线档 132²、违规件 200²）。
 * y 扰动固定算式 (顶点序号 % 7) × 0.01——无随机源。
 */
function gridPart(n: number, materialIndex: number | null): MeshPart {
  const positions: number[][] = [];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      const seq = r * (n + 1) + c;
      positions.push([c * 0.1, (seq % 7) * 0.01, r * 0.1]);
    }
  }
  const indices: number[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v00 = r * (n + 1) + c;
      const v01 = v00 + 1;
      const v10 = v00 + (n + 1);
      const v11 = v10 + 1;
      indices.push(v00, v10, v11, v00, v11, v01);
    }
  }
  return { positions, indices, materialIndex };
}

/** 12 三角补片：4 顶点 36 索引（[0,1,2, 0,2,3] 扇形 ×6）——叠边致非流形，违规件语义 */
function patchPart(): MeshPart {
  const positions = [
    [0, 0.5, 0], [0.3, 0.5, 0], [0.3, 0.5, 0.3], [0, 0.5, 0.3],
  ];
  const indices: number[] = [];
  for (let i = 0; i < 6; i++) indices.push(0, 1, 2, 0, 2, 3);
  return { positions, indices, materialIndex: null };
}

// ---------- 三档 spec（命名违例恰 5 处全在违规件节点域） ----------

const SPECS: Record<SampleId, SampleSpec> = {
  'prop-crate-a': {
    nodeNames: ['prop-crate-a'],
    meshName: 'crate-body',
    materialNames: ['crate-material'],
    parts: [cubePart(0)],
    pngWidth: 1024,
    pngHeight: 1024,
  },
  'prop-statue-b': {
    nodeNames: ['prop-statue-b'],
    meshName: 'statue-body',
    materialNames: ['statue-material'],
    parts: [gridPart(132, 0)],
    pngWidth: 1536,
    pngHeight: 1536,
  },
  'prop-ruin-c': {
    // 命名违例恰 5 处（pattern ^[a-z0-9][a-z0-9-]*$）：Ruin_Column / ruin column two /
    // RUIN-3 / x_y 四节点 + 网格名 ruin-Mesh；ruin-base / ruin-material 合规
    nodeNames: ['ruin-base', 'Ruin_Column', 'ruin column two', 'RUIN-3', 'x_y'],
    meshName: 'ruin-Mesh',
    materialNames: ['ruin-material'],
    parts: [gridPart(200, 0), patchPart()],
    pngWidth: 4096,
    pngHeight: 4096,
  },
};

// ---------- 组装（BIN 排布：indices | positions | png，段间天然 4 字节对齐） ----------

function buildSampleGlb(spec: SampleSpec): Buffer {
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const bin: Buffer[] = [];
  const primitives: Record<string, unknown>[] = [];

  let cursor = 0;
  spec.parts.forEach((part, partIndex) => {
    const indexBytes = part.indices.length * 4;
    const indexView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: indexBytes, target: 34963 });
    const indexBuf = Buffer.alloc(indexBytes);
    part.indices.forEach((v, i) => indexBuf.writeUInt32LE(v, i * 4));
    bin.push(indexBuf);
    cursor += indexBytes;

    const flat = part.positions.flat();
    const positionBytes = flat.length * 4;
    const positionView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: positionBytes, target: 34962 });
    bin.push(Buffer.from(Float32Array.from(flat).buffer));
    cursor += positionBytes;

    const xs = part.positions.map((p) => p[0]!);
    const ys = part.positions.map((p) => p[1]!);
    const zs = part.positions.map((p) => p[2]!);
    accessors.push({
      bufferView: indexView,
      componentType: 5125,
      count: part.indices.length,
      type: 'SCALAR',
    });
    accessors.push({
      bufferView: positionView,
      componentType: 5126,
      count: part.positions.length,
      type: 'VEC3',
      min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)],
      max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)],
    });

    const primitive: Record<string, unknown> = {
      mode: 4,
      attributes: { POSITION: partIndex * 2 + 1 },
      indices: partIndex * 2,
    };
    if (part.materialIndex !== null) primitive.material = part.materialIndex;
    primitives.push(primitive);
  });

  const pngView = bufferViews.length;
  const png = writeSolidPng(spec.pngWidth, spec.pngHeight);
  bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: png.length });
  bin.push(png);
  cursor += png.length;

  return writeGlb({
      json: {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: spec.nodeNames.map((_, i) => i) }],
        nodes: spec.nodeNames.map((name) => ({ name })),
        meshes: [{ name: spec.meshName, primitives }],
        accessors,
        bufferViews,
        images: [{ bufferView: pngView, mimeType: 'image/png' }],
        samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }],
        textures: [{ sampler: 0, source: 0 }],
        materials: spec.materialNames.map((name) => ({
          name,
          pbrMetallicRoughness: { baseColorFactor: [0.7, 0.7, 0.7, 1] },
        })),
        buffers: [{ byteLength: cursor }],
      },
      bin: Buffer.concat(bin),
    });
}

/**
 * 单件样本纯函数生成（确定性双拍入口）。未知 id fail-fast。
 */
export function buildSample(id: SampleId): Buffer {
  const spec = SPECS[id];
  if (spec === undefined) {
    throw new Error(`unknown sample id: ${id} (known: ${SAMPLE_IDS.join(', ')})`);
  }
  return buildSampleGlb(spec);
}

const cache = new Map<string, Buffer>();

/**
 * 三件样本内存 Map（Task 9 消费）：惰性单例，首次调用全量构建后复用——
 * 内存生成不落盘，无任何运行时磁盘写入。
 */
export function buildSamples(): Map<string, Buffer> {
  for (const id of SAMPLE_IDS) {
    if (!cache.has(id)) cache.set(id, buildSample(id));
  }
  return cache;
}
