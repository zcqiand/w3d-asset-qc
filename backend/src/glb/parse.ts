// GLB 2.0 容器 reader（零依赖，ch11 asset-check 同法）：
// 12 字节头（magic 0x46546C67 'glTF' / version=2 / total length）+
// chunk 序列（8 字节 chunkLength + chunkType；0x4E4F534A=JSON、0x004E4942=BIN）。
// 校验面：total length ↔ 实际 buffer 长度、chunkLength 4 字节对齐且不越界、
// JSON chunk 必为第一 chunk、chunk 类型封闭（JSON/BIN 之外不认）。
// 错误两枚举：NOT_A_GLB（不是 GLB 容器）/ GLB_MALFORMED（容器坏了），message 带字节偏移。

export type GlbErrorCode = 'NOT_A_GLB' | 'GLB_MALFORMED';

export class GlbError extends Error {
  readonly code: GlbErrorCode;

  constructor(code: GlbErrorCode, message: string) {
    super(message);
    this.name = 'GlbError';
    this.code = code;
  }
}

const HEADER_LENGTH = 12;
const CHUNK_HEADER_LENGTH = 8;
const MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_TYPE_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_TYPE_BIN = 0x004e4942; // 'BIN'

export interface GlbDoc {
  /** 解析后的 glTF JSON（声明计数类读数见 declaredTriangleCount） */
  json: GlbJson;
  /** BIN chunk 字节（0x00 补齐段含在内）；无几何资产时缺席 */
  bin: Buffer | null;
}

export interface GlbBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
  byteStride?: number;
  [key: string]: unknown;
}

/** glTF JSON 结构面（Task 5 规则引擎 / Task 6 暗病检测消费） */
export interface GlbJson {
  asset?: { version?: string };
  meshes?: GlbMesh[];
  accessors?: GlbAccessor[];
  bufferViews?: GlbBufferView[];
  [key: string]: unknown;
}

export interface GlbMesh {
  primitives?: GlbPrimitive[];
  [key: string]: unknown;
}

export interface GlbPrimitive {
  /** 图元拓扑模式；4=TRIANGLES；缺省按 4 处理（glTF 规范） */
  mode?: number;
  /** indices accessor 下标；缺省 = 非 indexed 图元 */
  indices?: number;
  attributes?: Record<string, number>;
  [key: string]: unknown;
}

export interface GlbAccessor {
  /** 元素个数（indices=索引数，POSITION=顶点数） */
  count?: number;
  /** 所引 bufferView 下标（Task 6 暗病检测消费） */
  bufferView?: number;
  /** 相对 bufferView 起始的字节偏移（Task 6 暗病检测消费） */
  byteOffset?: number;
  /** 分量类型（5121/5123/5125/5126，Task 6 暗病检测消费） */
  componentType?: number;
  /** 分量形状（SCALAR/VEC2/VEC3/VEC4，Task 6 暗病检测消费） */
  type?: string;
  [key: string]: unknown;
}

function notAGlb(message: string): never {
  throw new GlbError('NOT_A_GLB', message);
}

function malformed(message: string): never {
  throw new GlbError('GLB_MALFORMED', message);
}

export function parseGlb(buf: Buffer): GlbDoc {
  if (buf.length < HEADER_LENGTH) {
    notAGlb(`buffer too short for GLB header (${buf.length} bytes, need >= ${HEADER_LENGTH})`);
  }
  if (buf.readUInt32LE(0) !== MAGIC) {
    notAGlb(`bad magic 0x${buf.readUInt32LE(0).toString(16)} at offset 0, expected 0x46546c67 ('glTF')`);
  }
  const version = buf.readUInt32LE(4);
  if (version !== GLB_VERSION) {
    malformed(`unsupported glTF version ${version} at offset 4, expected ${GLB_VERSION}`);
  }
  const totalLength = buf.readUInt32LE(8);
  if (totalLength !== buf.length) {
    malformed(
      `declared total length ${totalLength} at offset 8 != actual buffer length ${buf.length}`,
    );
  }

  let off = HEADER_LENGTH;
  let json: GlbJson | null = null;
  let bin: Buffer | null = null;
  let firstChunkType: number | null = null;

  while (off < totalLength) {
    if (off + CHUNK_HEADER_LENGTH > totalLength) {
      malformed(`truncated chunk header at offset ${off}`);
    }
    const chunkLength = buf.readUInt32LE(off);
    const chunkType = buf.readUInt32LE(off + 4);
    if (firstChunkType === null) {
      firstChunkType = chunkType;
      // glTF 规范：JSON chunk 必为第一 chunk；BIN 在前即容器违规，即便其后 JSON 合法
      if (chunkType !== CHUNK_TYPE_JSON) {
        malformed(
          `first chunk type field at offset ${off + 4} is 0x${chunkType.toString(16)}, JSON chunk (0x4e4f534a) must be first`,
        );
      }
    }
    const dataStart = off + CHUNK_HEADER_LENGTH;
    if (chunkLength % 4 !== 0) {
      malformed(`chunk length ${chunkLength} at offset ${off} is not 4-byte aligned`);
    }
    if (dataStart + chunkLength > totalLength) {
      malformed(
        `chunk at offset ${off} declares ${chunkLength} bytes exceeding buffer end ${totalLength}`,
      );
    }

    if (chunkType === CHUNK_TYPE_JSON) {
      if (json !== null) {
        malformed(`duplicate JSON chunk at offset ${off}`);
      }
      try {
        json = JSON.parse(buf.toString('utf8', dataStart, dataStart + chunkLength)) as GlbJson;
      } catch {
        malformed(`JSON chunk at offset ${off} is not valid JSON`);
      }
    } else if (chunkType === CHUNK_TYPE_BIN) {
      if (bin !== null) {
        malformed(`duplicate BIN chunk at offset ${off}`);
      }
      bin = buf.subarray(dataStart, dataStart + chunkLength);
    } else {
      malformed(
        `unknown chunk type 0x${chunkType.toString(16)} at offset ${off + 4}, expected JSON (0x4e4f534a) or BIN (0x004e4942)`,
      );
    }
    off = dataStart + chunkLength;
  }

  if (json === null) {
    malformed(
      `no JSON chunk found; first chunk type field at offset ${HEADER_LENGTH + 4} is 0x${(firstChunkType ?? 0).toString(16)}`,
    );
  }
  return { json, bin };
}

export interface ImageSize {
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG：签名 8 字节 + IHDR 头，宽高在字节 16-24（大端 uint32×2） */
function readPngSize(buf: Buffer): ImageSize | null {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** JPEG：SOI 后扫 SOF0/SOF2 标记（0xFFC0/0xFFC2），段内精度后读大端 uint16×2 */
function readJpegSize(buf: Buffer): ImageSize | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf.readUInt8(off) !== 0xff) return null;
    const marker = buf.readUInt8(off + 1);
    // 独立标记无段长：TEM(0x01) 与 RST0-7(0xD0-D7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      off += 2;
      continue;
    }
    if (marker === 0xd9) return null; // EOI，未见 SOF
    if (marker === 0xda) return null; // SOS，SOF 必在其前
    const segLen = buf.readUInt16BE(off + 2);
    if (marker === 0xc0 || marker === 0xc2) {
      // 段载荷：precision(1) + height(2) + width(2)，段长含长度字节自身
      if (segLen < 7 || off + 2 + segLen > buf.length) return null;
      return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
    }
    off += 2 + segLen;
  }
  return null;
}

/** PNG IHDR 定长偏移 / JPEG SOF 标记扫描；两者之外 → null */
export function readImageSize(bytes: Buffer): ImageSize | null {
  return readPngSize(bytes) ?? readJpegSize(bytes);
}

const TRIANGLE_MODE = 4;

/**
 * 声明性读数（ch11 asset-check 同法）：只数 glTF JSON 声明值，不展开二进制。
 * indexed 图元 = indices accessor.count/3；非 indexed = POSITION accessor.count/3；
 * mode 存在且 ≠4 的图元跳过；accessor 缺失按 0 计。
 */
export function declaredTriangleCount(json: GlbJson): number {
  let total = 0;
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const mode = primitive.mode ?? TRIANGLE_MODE;
      if (mode !== TRIANGLE_MODE) continue;
      const accessors = json.accessors ?? [];
      const indicesIndex = primitive.indices;
      const positionIndex = primitive.attributes?.['POSITION'];
      let vertexCount: number | undefined;
      if (indicesIndex !== undefined) {
        vertexCount = accessors[indicesIndex]?.count;
      } else {
        vertexCount = accessors[positionIndex ?? -1]?.count;
      }
      if (typeof vertexCount === 'number') {
        total += Math.floor(vertexCount / 3);
      }
    }
  }
  return total;
}
