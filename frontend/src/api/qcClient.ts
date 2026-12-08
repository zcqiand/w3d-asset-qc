// 质检客户端——Task 9 四端点（GET /api/redlines · GET /api/samples ·
// POST /api/qc-sample · POST /api/qc multipart）的前端薄包装。
// 纯逻辑零三方依赖：不触 Math.random / Date.now，错误归一三层
// （fetch reject → NETWORK；非 2xx 解析 {error:{code,message}} → 同 code；
//   响应体非 JSON → HTTP_<status> 兜底）——案例二 terrainClient 同款形状。
// 防抖与 stale-response 序号丢弃归 Task 11 面板，本文件只透传 init（AbortSignal）。

// ---- 后端契约前端本地镜像（backend/src/qc/types.ts · routes/qc.ts SampleRow 同形，逐字为准）----

export type Verdict = 'pass' | 'warn' | 'block';

export interface RuleItem {
  item: '面数' | '命名' | '贴图尺寸' | '材质完整性';
  verdict: Verdict;
  reading: string;
  detail: string;
}

export interface AiReadings {
  triangleCount: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  textureCount: number;
}

export interface AiDefect {
  category: '破面' | '非流形' | '面数超标' | '贴图缺失';
  note: string;
}

export interface AiSection {
  available: boolean;
  readings: AiReadings;
  defects: AiDefect[];
  advice?: string;
  unavailabilityReason?: string;
}

export interface QcReport {
  file: string;
  fileVerdict: Verdict;
  ruleEngine: { items: RuleItem[] };
  aiEngine: AiSection;
  summary: { warnCount: number; blockCount: number };
}

/** 后端 samples.json 行形状（routes/qc.ts SampleRow 同形）。 */
export interface SampleRow {
  id: string;
  tier: string;
  expectedTriangles: number;
  expectedTexture: number;
}

// ---- 错误归一 ----

/** 非 2xx（取 error.code）或断链（code='NETWORK'）统一抛出。 */
export class QcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'QcError';
    this.code = code;
  }
}

// fetch reject = 网络层断链（DNS/离线/拒连）或调用方 abort（AbortController）——一律归 NETWORK。
// 推论（案例二 review M3 同款）：stale 丢弃不能靠捕获 QcError 区分「被自己取消」，
// 须比对自身世代序号 / aborted 标志（Task 11 面板责任）。
async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new QcError('NETWORK', '网络请求失败，请检查连接后重试');
  }
}

async function errorFrom(response: Response): Promise<QcError> {
  let code = `HTTP_${response.status}`;
  let message = `请求失败（HTTP ${response.status}）`;
  try {
    const payload = (await response.json()) as {
      error?: { code?: unknown; message?: unknown };
    };
    if (typeof payload.error?.code === 'string') code = payload.error.code;
    if (typeof payload.error?.message === 'string') message = payload.error.message;
  } catch {
    // 响应体非 JSON：保留 HTTP 状态码兜底形状
  }
  return new QcError(code, message);
}

async function qcReportFrom(response: Response): Promise<QcReport> {
  if (!response.ok) {
    throw await errorFrom(response);
  }
  return (await response.json()) as QcReport;
}

// ---- 四调用 ----

/**
 * GET /api/redlines——红线表全文直出（后端无 response schema，原样 JSON），
 * 前端照单透传 `unknown`，形状裁决归呈现层（Task 11 reportView / 红线表）。
 */
export async function fetchRedlines(): Promise<unknown> {
  const response = await request('/api/redlines');
  if (!response.ok) {
    throw await errorFrom(response);
  }
  return await response.json();
}

/** GET /api/samples——三档样本清单（id / tier / 期望读数）。 */
export async function fetchSamples(): Promise<SampleRow[]> {
  const response = await request('/api/samples');
  if (!response.ok) {
    throw await errorFrom(response);
  }
  return (await response.json()) as SampleRow[];
}

// init 可选项（案例二 review M1 收窄同款）：只透传 signal 取消在途请求（双击防重用）；
// method/headers/body 由本客户端固定，不收 RequestInit 全集以防调用方传入被静默覆盖的字段
export async function postQcSample(sampleId: string, init?: { signal?: AbortSignal }): Promise<QcReport> {
  const response = await request('/api/qc-sample', {
    ...init,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sampleId }),
  });
  return qcReportFrom(response);
}

/**
 * POST /api/qc——multipart 上传，file 字段 attachment。**不手动设 Content-Type**：
 * multipart boundary 由浏览器在 FormData 序列化时生成，手动设置会拍不出 boundary
 * 致后端解析失败。文件名沿用 File.name（.glb 扩展由后端 stripGlbExtension 剥除）。
 */
export async function postQcFile(file: File, init?: { signal?: AbortSignal }): Promise<QcReport> {
  const body = new FormData();
  body.append('file', file, file.name);
  const response = await request('/api/qc', {
    ...init,
    method: 'POST',
    body,
  });
  return qcReportFrom(response);
}
