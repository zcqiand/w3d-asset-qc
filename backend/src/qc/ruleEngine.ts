import { declaredTriangleCount, readImageSize, type GlbDoc } from '../glb/parse.js';
import type {
  FaceCountRedline,
  MaterialIntegrityRedline,
  NamingRedline,
  RedlineConfig,
  RedlineItem,
  TextureSizeRedline,
} from './redlines.js';
import type { RuleItem, Verdict } from './types.js';

// 规则引擎四项红线判定（ch11 表 11-1 红线消费制）：纯函数零 I/O，
// 阈值/正则/裁决词/单位全部取自 redlines 参数（引擎零内嵌数值，禁二次定义）；
// 四检查函数各出一 RuleItem，fileVerdict = 四项最劣（pass<warn<block）。
// 空场景/零图元/零贴图按空退化 pass 处理（Review Focus 3，不 throw 不 500）。

// ---------- 声明性读取辅助（GlbJson 宽松结构面收窄） ----------

interface GlbNodeLike {
  name?: unknown;
  [key: string]: unknown;
}

interface GlbMaterialLike {
  name?: unknown;
  pbrMetallicRoughness?: { baseColorFactor?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

interface GlbTextureLike {
  source?: unknown;
  [key: string]: unknown;
}

interface GlbImageLike {
  uri?: unknown;
  mimeType?: unknown;
  bufferView?: unknown;
  [key: string]: unknown;
}

interface GlbBufferViewLike {
  byteOffset?: unknown;
  byteLength?: unknown;
  [key: string]: unknown;
}

function isPow2(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

const VERDICT_ORDER: Record<Verdict, number> = { pass: 0, warn: 1, block: 2 };

function worstOf(a: Verdict, b: Verdict): Verdict {
  return VERDICT_ORDER[a] >= VERDICT_ORDER[b] ? a : b;
}

/** 表外 id / 表外 scope 一律 fail-fast（红线表为唯一权威，禁引擎静默兜底） */
function requireItem<T extends RedlineItem>(items: RedlineItem[], id: T['id']): T {
  const found = items.find((item): item is T => item.id === id);
  if (found === undefined) {
    throw new Error(`redlines config missing item: ${id}`);
  }
  return found;
}

/** 图片字节解析：data URI（base64 段）或 bufferView（BIN chunk 切片）；两者之外不可读 */
function imageBytes(glb: GlbDoc, image: GlbImageLike): Buffer | null {
  if (typeof image.uri === 'string') {
    if (!image.uri.startsWith('data:')) return null; // 外部 uri 不可读（引擎零 I/O）
    const comma = image.uri.indexOf(',');
    if (comma < 0) return null;
    return Buffer.from(image.uri.slice(comma + 1), 'base64');
  }
  if (typeof image.bufferView === 'number' && glb.bin !== null) {
    const views = glb.json.bufferViews as GlbBufferViewLike[] | undefined;
    const view = views?.[image.bufferView];
    const offset = view?.byteOffset;
    const length = view?.byteLength;
    if (typeof offset === 'number' && typeof length === 'number' && offset >= 0 && length >= 0) {
      return glb.bin.subarray(offset, offset + length);
    }
  }
  return null;
}

// ---------- 四项检查 ----------

function checkFaceCount(glb: GlbDoc, cfg: FaceCountRedline): RuleItem {
  const count = declaredTriangleCount(glb.json);
  let verdict: Verdict;
  let detail: string;
  if (count <= cfg.warn) {
    verdict = 'pass';
    detail = `≤ warn 阈值 ${cfg.warn}，阈值内`;
  } else if (count <= cfg.block) {
    verdict = 'warn';
    detail = `超 warn 阈值 ${cfg.warn}，未超 block 阈值 ${cfg.block}`;
  } else {
    verdict = 'block';
    detail = `超 block 阈值 ${cfg.block}`;
  }
  return { item: '面数', verdict, reading: `${count} ${cfg.unit}`, detail };
}

/** 命名违例判定：name 缺失/空串/不匹配 pattern 均计违例（scope 驱动，四域封闭） */
function checkNaming(glb: GlbDoc, fileName: string, cfg: NamingRedline): RuleItem {
  const regex = new RegExp(cfg.pattern);
  const violations: string[] = [];

  const judge = (name: unknown, scope: string): void => {
    if (typeof name !== 'string' || name === '' || !regex.test(name)) {
      violations.push(`${scope} "${typeof name === 'string' ? name : '(缺失)'}"`);
    }
  };

  // scope 域清单与 loadRedlines 校验同源（NAMING_SCOPES 封闭清单，表外值启动已拦，
  // 此处 throw 仅为运行时防御）；cfg.scope: NamingScope[] 类型面已收窄
  for (const scope of cfg.scope) {
    if (scope === '文件名') {
      judge(fileName, scope);
    } else if (scope === '节点') {
      const nodes = glb.json.nodes as GlbNodeLike[] | undefined;
      for (const node of nodes ?? []) judge(node.name, scope);
    } else if (scope === '网格') {
      for (const mesh of glb.json.meshes ?? []) judge(mesh.name, scope);
    } else if (scope === '材质') {
      const materials = glb.json.materials as GlbMaterialLike[] | undefined;
      for (const material of materials ?? []) judge(material.name, scope);
    } else {
      throw new Error(`naming scope not supported by engine: ${String(scope)}`);
    }
  }

  if (violations.length === 0) {
    return {
      item: '命名',
      verdict: 'pass',
      reading: `按 pattern 全部合规（${cfg.scope.join('/')}）`,
      detail: `无违例（pattern: ${cfg.pattern}）`,
    };
  }
  return {
    item: '命名',
    verdict: cfg.verdictOnViolation,
    reading: `${violations.length} 处命名违例`,
    detail: violations.join('；'),
  };
}

/**
 * 贴图尺寸：单边超 maxEdgeBlock → block 档；非 2 的幂 → nonPowerOfTwoVerdict 档；
 * 不可读（外部 uri/坏字节/bin 缺失）→ unreadableTextureVerdict 档（终审波 2026-12-08
 * 人裁 warn 化，不静默放行）；多贴图取最劣。
 */
function checkTextureSize(glb: GlbDoc, cfg: TextureSizeRedline): RuleItem {
  const textures = glb.json.textures as GlbTextureLike[] | undefined;
  const images = glb.json.images as GlbImageLike[] | undefined;
  const total = textures?.length ?? 0;

  if (total === 0) {
    return { item: '贴图尺寸', verdict: 'pass', reading: '0 张贴图', detail: '无贴图资产' };
  }

  let worstNow: Verdict = 'pass';
  const problems: string[] = [];
  let unreadable = 0;

  for (const [index, texture] of (textures ?? []).entries()) {
    const image = typeof texture.source === 'number' ? images?.[texture.source] : undefined;
    const dims = image === undefined ? null : readImageSize(imageBytes(glb, image) ?? Buffer.alloc(0));
    if (dims === null) {
      unreadable += 1;
      continue;
    }
    const maxEdge = Math.max(dims.width, dims.height);
    if (maxEdge > cfg.maxEdgeBlock) {
      problems.push(`贴图 ${index}（${dims.width}x${dims.height}）超上限 ${cfg.maxEdgeBlock}`);
      worstNow = worstOf(worstNow, 'block');
    } else if (!isPow2(dims.width) || !isPow2(dims.height)) {
      problems.push(`贴图 ${index}（${dims.width}x${dims.height}）非 2 的幂`);
      worstNow = worstOf(worstNow, cfg.nonPowerOfTwoVerdict);
    }
  }

  // 不可读贴图折叠进最劣裁决（裁决词只落 redlines 表，引擎零内嵌）；
  // detail 保留计数，文案与新 warn 行为一致
  if (unreadable > 0) {
    worstNow = worstOf(worstNow, cfg.unreadableTextureVerdict);
  }

  const detail =
    problems.length === 0 && unreadable === 0
      ? '全部 ≤ 上限且 2 的幂'
      : problems.join('；') +
        (unreadable > 0
          ? `${problems.length > 0 ? '；' : ''}${unreadable} 张尺寸不可读（外部 uri/坏字节），按 ${cfg.unreadableTextureVerdict} 档判定`
          : '');

  return { item: '贴图尺寸', verdict: worstNow, reading: `${total} 张贴图`, detail };
}

/** 材质完整性：每图元须挂有效材质（索引在界内）且 baseColorFactor 四元素（requirement 文案为准） */
function checkMaterialIntegrity(glb: GlbDoc, cfg: MaterialIntegrityRedline): RuleItem {
  const materials = glb.json.materials as GlbMaterialLike[] | undefined;
  const violations: string[] = [];
  let total = 0;

  for (const [meshIndex, mesh] of (glb.json.meshes ?? []).entries()) {
    for (const [primitiveIndex, primitive] of (mesh.primitives ?? []).entries()) {
      total += 1;
      const where = `mesh ${meshIndex} 图元 ${primitiveIndex}`;
      const materialIndex = primitive.material;
      if (typeof materialIndex !== 'number') {
        violations.push(`${where} 未挂材质`);
        continue;
      }
      const material = materials?.[materialIndex];
      if (material === undefined) {
        violations.push(`${where} 材质索引 ${materialIndex} 越界`);
        continue;
      }
      const baseColor = material.pbrMetallicRoughness?.baseColorFactor;
      const okBaseColor =
        Array.isArray(baseColor) &&
        baseColor.length === 4 &&
        baseColor.every((channel) => typeof channel === 'number');
      if (!okBaseColor) {
        violations.push(`${where} 材质 "${typeof material.name === 'string' ? material.name : materialIndex}" 无基础色`);
      }
    }
  }

  if (total === 0) {
    return { item: '材质完整性', verdict: 'pass', reading: '0 图元', detail: '空退化（零图元）' };
  }
  if (violations.length === 0) {
    return { item: '材质完整性', verdict: 'pass', reading: `${total}/${total} 图元合规`, detail: '全部挂有效材质且有基础色' };
  }
  return {
    item: '材质完整性',
    verdict: cfg.verdictOnViolation,
    reading: `${total - violations.length}/${total} 图元合规`,
    detail: violations.join('；'),
  };
}

// ---------- 汇总 ----------

export interface AssetCheckResult {
  items: RuleItem[];
  fileVerdict: Verdict;
}

/**
 * 四项红线判定纯函数：GlbDoc + 文件名 + 红线表 → { items, fileVerdict }。
 * 阈值/正则/裁决词/单位全部消费 redlines 参数（引擎零内嵌数值）；
 * fileVerdict = 四项最劣（pass<warn<block）；空场景四项空退化 pass 不 throw。
 */
export function checkAsset(glb: GlbDoc, fileName: string, redlines: RedlineConfig): AssetCheckResult {
  const items: RuleItem[] = [
    checkFaceCount(glb, requireItem<FaceCountRedline>(redlines.items, '面数')),
    checkNaming(glb, fileName, requireItem<NamingRedline>(redlines.items, '命名')),
    checkTextureSize(glb, requireItem<TextureSizeRedline>(redlines.items, '贴图尺寸')),
    checkMaterialIntegrity(glb, requireItem<MaterialIntegrityRedline>(redlines.items, '材质完整性')),
  ];
  const fileVerdict = items.reduce((acc, item) => worstOf(acc, item.verdict), 'pass' as Verdict);
  return { items, fileVerdict };
}
