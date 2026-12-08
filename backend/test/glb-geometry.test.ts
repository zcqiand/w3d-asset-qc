import { describe, expect, it } from 'vitest';
import { GlbError, parseGlb, declaredTriangleCount } from '../src/glb/parse.js';
import { analyzeGeometry } from '../src/glb/geometry.js';
import { glbBuild } from './helpers/glbBytes.js';

// 几何暗病读数契约（Task 6）：展开 POSITION/indices 实数据建边拓扑。
// 边键 = 顶点对 (min, max)；boundaryEdges = 恰被 1 个三角形引用的边；
// nonManifoldEdges = 被 >2 个三角形引用的边；mode≠4 图元跳过；
// accessor 声明超出 bufferView 实长 → GlbError GLB_MALFORMED。
// 同输入必同输出（无随机、无时钟、Map 按插入序）。

// ---------- 数据面夹具（容器一律走 glbBuild，禁手拼容器字节） ----------

function positionsBin(positions: number[][]): Buffer {
  return Buffer.from(Float32Array.from(positions.flat()).buffer);
}

function indicesBin(indices: number[], componentType: number): Buffer {
  const bytes = componentType === 5125 ? 4 : 2;
  const buf = Buffer.alloc(indices.length * bytes);
  indices.forEach((v, i) =>
    componentType === 5125 ? buf.writeUInt32LE(v, i * 4) : buf.writeUInt16LE(v, i * 2),
  );
  return buf;
}

interface IndexedGlbOpts {
  positions: number[][];
  indices: number[];
  componentType: number; // 5125 = uint32 / 5123 = uint16
  /** 声明越界测试用：覆盖 indices accessor.count（默认 = indices.length） */
  declaredIndicesCount?: number;
  /** 自定义 prims（mode≠4 测试用；缺省 = 单个 mode 4 indexed 图元） */
  primitives?: unknown[];
  /** 零网格用例：JSON 不含 meshes 键 */
  omitMeshes?: boolean;
}

function indexedGlb(opts: IndexedGlbOpts): Buffer {
  const posBuf = positionsBin(opts.positions);
  const idxBuf = indicesBin(opts.indices, opts.componentType);
  const bin = Buffer.concat([posBuf, idxBuf]);
  const json: Record<string, unknown> = {
    asset: { version: '2.0' },
    meshes: opts.omitMeshes
      ? undefined
      : [
          {
            primitives:
              opts.primitives ??
              [{ mode: 4, attributes: { POSITION: 0 }, indices: 1 }],
          },
        ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: opts.positions.length,
        type: 'VEC3',
      },
      {
        bufferView: 1,
        componentType: opts.componentType,
        count: opts.declaredIndicesCount ?? opts.indices.length,
        type: 'SCALAR',
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: idxBuf.length },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  return glbBuild(json, bin);
}

/** 立方体 8 顶点 + 12 三角，每边恰被 2 个三角形引用 */
const CUBE_POSITIONS: number[][] = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];

const CUBE_INDICES: number[] = [
  0, 2, 1, 0, 3, 2, // bottom
  4, 5, 6, 4, 6, 7, // top
  0, 1, 5, 0, 5, 4, // front
  2, 3, 7, 2, 7, 6, // back
  0, 4, 7, 0, 7, 3, // left
  1, 2, 6, 1, 6, 5, // right
];

// ---------- analyzeGeometry ----------

describe('analyzeGeometry', () => {
  it('闭合立方体（12 三角 indexed uint32）→ boundary 0 / nonManifold 0 / triangleCount 12', () => {
    const doc = parseGlb(indexedGlb({ positions: CUBE_POSITIONS, indices: CUBE_INDICES, componentType: 5125 }));
    expect(analyzeGeometry(doc)).toEqual({
      triangleCount: 12,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      textureCount: 0,
    });
  });

  it('同款立方体 uint16 indices → 读数一致', () => {
    const doc = parseGlb(indexedGlb({ positions: CUBE_POSITIONS, indices: CUBE_INDICES, componentType: 5123 }));
    expect(analyzeGeometry(doc)).toEqual({
      triangleCount: 12,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      textureCount: 0,
    });
  });

  it('单三角 → boundaryEdges 3 / nonManifold 0 / triangleCount 1', () => {
    const doc = parseGlb(
      indexedGlb({
        positions: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        indices: [0, 1, 2],
        componentType: 5125,
      }),
    );
    expect(analyzeGeometry(doc)).toEqual({
      triangleCount: 1,
      boundaryEdges: 3,
      nonManifoldEdges: 0,
      textureCount: 0,
    });
  });

  it('三片共享一边（该边 3 三角引用）→ nonManifoldEdges 1 / boundaryEdges 6', () => {
    // 三角形 (0,1,2) (0,3,1) (1,0,4)：边 (0,1) 被 3 个三角形引用
    const doc = parseGlb(
      indexedGlb({
        positions: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
          [0.5, -1, 0],
        ],
        indices: [0, 1, 2, 0, 3, 1, 1, 0, 4],
        componentType: 5125,
      }),
    );
    expect(analyzeGeometry(doc)).toEqual({
      triangleCount: 3,
      boundaryEdges: 6,
      nonManifoldEdges: 1,
      textureCount: 0,
    });
  });

  it('零网格 → 全 0 且不抛', () => {
    const doc = parseGlb(indexedGlb({ positions: [[0, 0, 0]], indices: [0], componentType: 5125, omitMeshes: true }));
    expect(analyzeGeometry(doc)).toEqual({
      triangleCount: 0,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      textureCount: 0,
    });
  });

  it('indices accessor 声明越界 bufferView → GlbError GLB_MALFORMED', () => {
    // 数据只有 3 个索引（12 字节 uint32），声明 6 个（需 24 字节）→ 越 bufferView 实长
    const doc = parseGlb(
      indexedGlb({
        positions: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        indices: [0, 1, 2],
        componentType: 5125,
        declaredIndicesCount: 6,
      }),
    );
    expect(() => analyzeGeometry(doc)).toThrow(GlbError);
    try {
      analyzeGeometry(doc);
      expect.unreachable();
    } catch (err) {
      expect((err as GlbError).code).toBe('GLB_MALFORMED');
    }
  });

  it('mode≠4 图元跳过（不贡献三角形也不建边）', () => {
    // mode 6 = TRIANGLE_FAN：若误计会由 6 索引折出 4 个三角形
    const doc = parseGlb(
      indexedGlb({
        positions: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
        ],
        indices: [0, 1, 2, 3, 0, 2],
        componentType: 5125,
        primitives: [{ mode: 6, attributes: { POSITION: 0 }, indices: 1 }],
      }),
    );
    expect(analyzeGeometry(doc)).toEqual({
      triangleCount: 0,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      textureCount: 0,
    });
  });

  it('同输入两次调用读数一致（确定性）', () => {
    const buf = indexedGlb({ positions: CUBE_POSITIONS, indices: CUBE_INDICES, componentType: 5125 });
    const first = analyzeGeometry(parseGlb(buf));
    const second = analyzeGeometry(parseGlb(buf));
    expect(second).toEqual(first);
  });

  it('triangleCount 与 declaredTriangleCount 同源（有效容器下两者一致）', () => {
    const doc = parseGlb(indexedGlb({ positions: CUBE_POSITIONS, indices: CUBE_INDICES, componentType: 5125 }));
    expect(analyzeGeometry(doc).triangleCount).toBe(declaredTriangleCount(doc.json));
  });
});
