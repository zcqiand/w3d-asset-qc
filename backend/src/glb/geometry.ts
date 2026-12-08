// 几何暗病读数（Task 6，零依赖，消费 Task 4 GlbDoc）：
// 展开 indices/POSITION 实数据建边拓扑——边键 = 顶点对 (min, max)；
// boundaryEdges = 恰被 1 个三角形引用的边数；nonManifoldEdges = 被 >2 个三角形引用的边数。
// mode≠4 图元跳过（同 declaredTriangleCount 语义）；零网格 → 全 0 不抛。
// 校验面：accessor 声明（count×分量宽 + byteOffset）超出 bufferView 实长、
// bufferView 越出 BIN chunk 实长、indices 用浮点分量/非 SCALAR → GlbError GLB_MALFORMED。
// 确定性：无随机、无时钟、边计数 Map 按插入序迭代——同输入必同输出。

import { declaredTriangleCount, GlbError } from './parse.js';
import type { AiReadings } from '../qc/types.js';
import type { GlbDoc, GlbJson } from './parse.js';

const TRIANGLE_MODE = 4;
const COMPONENT_TYPE_UINT8 = 5121;
const COMPONENT_TYPE_UINT16 = 5123;
const COMPONENT_TYPE_UINT32 = 5125;

function malformed(message: string): never {
  throw new GlbError('GLB_MALFORMED', message);
}

function edgeKey(a: number, b: number): string {
  return a <= b ? `${a},${b}` : `${b},${a}`;
}

function addTriangleEdges(edgeRefs: Map<string, number>, a: number, b: number, c: number): void {
  const edges: [number, number][] = [
    [a, b],
    [b, c],
    [a, c],
  ];
  for (const [u, v] of edges) {
    const key = edgeKey(u, v);
    const refs = edgeRefs.get(key);
    edgeRefs.set(key, (refs ?? 0) + 1);
  }
}

/**
 * 读 indices accessor 实数据。accessor 引用/计数缺失 → 空数组（贡献 0，
 * 同 declaredTriangleCount 的宽容面）；声明了但读不了（bufferView 引用无效、
 * 越 BIN 实长、越 bufferView 实长、浮点分量、非 SCALAR）→ GLB_MALFORMED。
 */
function readIndices(json: GlbJson, bin: Buffer, accessorIndex: number): number[] {
  const accessor = json.accessors?.[accessorIndex];
  if (!accessor || typeof accessor.count !== 'number') return [];
  const count: number = accessor.count;

  const viewIndex = accessor.bufferView;
  if (typeof viewIndex !== 'number') {
    malformed(
      `indices accessor ${accessorIndex} declares bufferView ${String(viewIndex)} which is not a valid index`,
    );
  }
  const view = json.bufferViews?.[viewIndex];
  if (!view) {
    malformed(
      `indices accessor ${accessorIndex} declares bufferView ${viewIndex} which does not exist`,
    );
  }

  const rawComponentType = accessor.componentType;
  const componentSize =
    rawComponentType === COMPONENT_TYPE_UINT8
      ? 1
      : rawComponentType === COMPONENT_TYPE_UINT16
        ? 2
        : rawComponentType === COMPONENT_TYPE_UINT32
          ? 4
          : undefined;
  if (componentSize === undefined) {
    malformed(
      `indices accessor ${accessorIndex} has unsupported componentType ${String(rawComponentType)} (need uint8/uint16/uint32)`,
    );
  }
  const type = accessor.type ?? 'SCALAR';
  if (type !== 'SCALAR') {
    malformed(`indices accessor ${accessorIndex} has type ${String(type)}, must be SCALAR`);
  }

  const viewStart = view.byteOffset ?? 0;
  const viewLength = view.byteLength ?? 0;
  if (viewStart + viewLength > bin.length) {
    malformed(
      `bufferView ${viewIndex} of indices accessor ${accessorIndex} spans bytes [${viewStart}, ${viewStart + viewLength}) exceeding BIN chunk length ${bin.length}`,
    );
  }

  const accessorOffset = accessor.byteOffset ?? 0;
  if (accessorOffset + count * componentSize > viewLength) {
    malformed(
      `indices accessor ${accessorIndex} declares ${count} elements (${count * componentSize} bytes + offset ${accessorOffset}) exceeding bufferView ${viewIndex} actual length ${viewLength}`,
    );
  }

  const start = viewStart + accessorOffset;
  const indices = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const at = start + i * componentSize;
    if (rawComponentType === COMPONENT_TYPE_UINT8) indices[i] = bin.readUInt8(at);
    else if (rawComponentType === COMPONENT_TYPE_UINT16) indices[i] = bin.readUInt16LE(at);
    else indices[i] = bin.readUInt32LE(at);
  }
  return indices;
}

/**
 * 几何暗病读数：展开 BIN 实数据建边拓扑。
 * triangleCount 复用 parse.ts 的声明计数（有效容器下与实展开一致——
 * 声明越界已在读 indices 时 GLB_MALFORMED 拦截）；textureCount 为 JSON 声明贴图数。
 */
export function analyzeGeometry(glb: GlbDoc): AiReadings {
  const json = glb.json;
  const bin = glb.bin;
  const edgeRefs = new Map<string, number>();

  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const mode = primitive.mode ?? TRIANGLE_MODE;
      if (mode !== TRIANGLE_MODE) continue;
      if (bin === null) continue; // 无 BIN 则无实数据可展开，图元按 0 贡献
      const indicesIndex = primitive.indices;
      if (indicesIndex !== undefined) {
        const indices = readIndices(json, bin, indicesIndex);
        for (let t = 0; t + 2 < indices.length; t += 3) {
          addTriangleEdges(edgeRefs, indices[t] ?? 0, indices[t + 1] ?? 0, indices[t + 2] ?? 0);
        }
      } else {
        // 非 indexed：顶点按 POSITION 声明顺序 3 个一三角，顶点 id = 序号
        const positionIndex = primitive.attributes?.['POSITION'];
        const vertexCount =
          typeof positionIndex === 'number'
            ? json.accessors?.[positionIndex]?.count
            : undefined;
        if (typeof vertexCount !== 'number') continue;
        for (let t = 0; t + 2 < vertexCount; t += 3) {
          addTriangleEdges(edgeRefs, t, t + 1, t + 2);
        }
      }
    }
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const refs of edgeRefs.values()) {
    if (refs === 1) boundaryEdges++;
    else if (refs > 2) nonManifoldEdges++;
  }

  return {
    triangleCount: declaredTriangleCount(json),
    boundaryEdges,
    nonManifoldEdges,
    textureCount: Array.isArray(json.textures) ? json.textures.length : 0,
  };
}
