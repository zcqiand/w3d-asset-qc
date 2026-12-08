import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { GlbError } from '../glb/parse.js';
import { runQc, type RunQcDeps } from '../qc/run.js';
import type { QcReport } from '../qc/types.js';

// 质检路由四件（Task 9）：redlines / samples 只读面 + qc-sample 样本快捷口 +
// qc multipart 上传口。错误形状家族统一 {error:{code,message}}；
// GlbError 两码均 400（exhaustive switch，案例一 terrain.ts 同款，default 兜底
// 保证未来新增错误码不静默 5xx）；超限 413 一律归一成 400（Review 裁定）。
// schema 只声明响应形状供序列化（fast-json-stringify 不做运行时校验）——
// 契约漂移的真正护栏是 routes-qc.test.ts 深等钉，勿只信 schema。

/** samples.json 行形状（data/samples.json 三档清单） */
export interface SampleRow {
  id: string;
  tier: string;
  expectedTriangles: number;
  expectedTexture: number;
}

/** 路由注入依赖：红线表 + 样本行 + 样本缓冲 Map + LLM 配置 + 测试注 fetch */
export interface QcRouteDeps extends RunQcDeps {
  samples: SampleRow[];
  sampleBuffers: Map<string, Buffer>;
}

const MAX_BODY_BYTES = 64 * 1024 * 1024;

function statusForGlbError(code: GlbError['code']): 400 {
  switch (code) {
    case 'NOT_A_GLB':
      return 400;
    case 'GLB_MALFORMED':
      return 400;
    default:
      return 400;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** body 须为 {sampleId: 非空字符串}，不合即 undefined → BAD_REQUEST（真输入校验，schema 不校验请求） */
function parseQcSampleRequest(body: unknown): { sampleId: string } | undefined {
  if (!isRecord(body)) return undefined;
  const { sampleId } = body;
  if (typeof sampleId !== 'string' || sampleId === '') return undefined;
  return { sampleId };
}

/**
 * 剥 .glb 扩展（消费侧归一化，禁改 redlines.json）：上传文件名带扩展会使
 * 命名判定恒多一处违例 → 全部假阻断。仅剥尾部 .glb（大小写不敏感）；
 * 无扩展名输入原样返回照常工作（Review 裁定钉在 routes-qc.test.ts）。
 */
export function stripGlbExtension(fileName: string): string {
  return fileName.replace(/\.glb$/i, '');
}

const ERROR_400_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'message'],
      properties: { code: { type: 'string' }, message: { type: 'string' } },
    },
  },
} as const;

// QcReport 序列化形状（types.ts 契约面；advice/unavailabilityReason 可缺席）
const QC_REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['file', 'fileVerdict', 'ruleEngine', 'aiEngine', 'summary'],
  properties: {
    file: { type: 'string' },
    fileVerdict: { type: 'string', enum: ['pass', 'warn', 'block'] },
    ruleEngine: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['item', 'verdict', 'reading', 'detail'],
            properties: {
              item: { type: 'string' },
              verdict: { type: 'string', enum: ['pass', 'warn', 'block'] },
              reading: { type: 'string' },
              detail: { type: 'string' },
            },
          },
        },
      },
    },
    aiEngine: {
      type: 'object',
      additionalProperties: false,
      required: ['available', 'readings', 'defects'],
      properties: {
        available: { type: 'boolean' },
        readings: {
          type: 'object',
          additionalProperties: false,
          required: ['triangleCount', 'boundaryEdges', 'nonManifoldEdges', 'textureCount'],
          properties: {
            triangleCount: { type: 'number' },
            boundaryEdges: { type: 'number' },
            nonManifoldEdges: { type: 'number' },
            textureCount: { type: 'number' },
          },
        },
        defects: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['category', 'note'],
            properties: { category: { type: 'string' }, note: { type: 'string' } },
          },
        },
        advice: { type: 'string' },
        unavailabilityReason: { type: 'string' },
      },
    },
    summary: {
      type: 'object',
      additionalProperties: false,
      required: ['warnCount', 'blockCount'],
      properties: { warnCount: { type: 'number' }, blockCount: { type: 'number' } },
    },
  },
} as const;

/** GlbError → 400 家族形状；其余异常原样上抛（Fastify 默认 500，不静默吞） */
async function sendReport(
  reply: { status(code: number): { send(payload: unknown): unknown } },
  pending: Promise<QcReport>,
): Promise<unknown> {
  try {
    const report = await pending;
    return reply.status(200).send(report);
  } catch (err) {
    if (err instanceof GlbError) {
      return reply.status(statusForGlbError(err.code)).send({ error: { code: err.code, message: err.message } });
    }
    throw err;
  }
}

/**
 * 质检路由四件注册。bodyLimit/超限归一说明：
 * - fastify 实例 bodyLimit 64MB（server.ts 设）拦 multipart 整体超限 → 413 →
 *   下方 setErrorHandler 归一 400（只拦 413，其余错误走默认序列化不吞）；
 * - handler 内 fileSize 64MB + toBuffer 后长度复检双保险，同样归一 400。
 */
export function registerQc(app: FastifyInstance, deps: QcRouteDeps): void {
  app.setErrorHandler((error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (error.statusCode === 413) {
      return reply
        .status(400)
        .send({ error: { code: 'BAD_REQUEST', message: `请求体超过 ${MAX_BODY_BYTES} 字节上限` } });
    }
    // 终审波边界形状归一（已知内容/编码错误族归一家族形状，状态码保真，其余照旧不吞）：
    // - 415：无解析器的内容型打 /api/qc（FST_ERR_CTP_INVALID_MEDIA_TYPE），
    //   默认形状 {"statusCode":415,...} 泄漏框架面 → 归一 UNSUPPORTED_MEDIA_TYPE；
    // - 406：默认可解析内容型（text/plain 等）打 /api/qc 时 multipart 插件抛
    //   FST_INVALID_MULTIPART_CONTENT_TYPE（406，默认形状同样泄漏）→ 同码归一；
    // - FST_ERR_CTP_*：坏 JSON body（400）默认形状同样泄漏 → 归一 BAD_REQUEST。
    if (error.statusCode === 415 || error.statusCode === 406) {
      return reply
        .status(error.statusCode)
        .send({ error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: error.message } });
    }
    if (error.statusCode === 400 && typeof error.code === 'string' && error.code.startsWith('FST_ERR_CTP')) {
      return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: error.message } });
    }
    return reply.send(error);
  });

  // redlines 全文直出：不挂 response schema（fast-json-stringify 对无 properties 的
  // 裸 object 会序列化成 {}——health.ts 注记同族指纹），无 schema 即原样 JSON.stringify，
  // 全文含 source/basis 逐字保真；深等护栏在 routes-qc.test.ts。
  app.get('/api/redlines', async () => deps.redlines);

  app.get(
    '/api/samples',
    {
      schema: {
        response: {
          200: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'tier', 'expectedTriangles', 'expectedTexture'],
              properties: {
                id: { type: 'string' },
                tier: { type: 'string' },
                expectedTriangles: { type: 'number' },
                expectedTexture: { type: 'number' },
              },
            },
          },
        },
      },
    },
    async () => deps.samples,
  );

  app.post(
    '/api/qc-sample',
    {
      schema: {
        response: { 200: QC_REPORT_SCHEMA, 400: ERROR_400_SCHEMA },
      },
    },
    async (request, reply) => {
      const parsed = parseQcSampleRequest(request.body);
      if (!parsed) {
        return reply
          .status(400)
          .send({ error: { code: 'BAD_REQUEST', message: 'body 须为 {sampleId:string}' } });
      }
      // Map.get 原型链安全（同 terrain 的 Object.hasOwn 守卫语义）：不存在即 UNKNOWN_SAMPLE
      const buf = deps.sampleBuffers.get(parsed.sampleId);
      if (buf === undefined) {
        return reply.status(400).send({
          error: { code: 'UNKNOWN_SAMPLE', message: `unknown sampleId: ${parsed.sampleId}` },
        });
      }
      // fileName = 裸 sample id（样本无扩展名，命名判定直接消费）
      return sendReport(reply, runQc(buf, parsed.sampleId, deps));
    },
  );

  app.post(
    '/api/qc',
    {
      schema: {
        response: { 200: QC_REPORT_SCHEMA, 400: ERROR_400_SCHEMA },
      },
    },
    async (request, reply) => {
      const file = await request.file({
        limits: { files: 1, fileSize: MAX_BODY_BYTES },
      });
      if (file === undefined) {
        return reply
          .status(400)
          .send({ error: { code: 'BAD_REQUEST', message: 'multipart 须含 file 字段（form-data attachment）' } });
      }
      if (file.filename === undefined || file.filename === '') {
        return reply
          .status(400)
          .send({ error: { code: 'BAD_REQUEST', message: 'file 字段须带文件名（attachment filename）' } });
      }

      let buf: Buffer;
      try {
        buf = await file.toBuffer();
      } catch (err) {
        // busboy fileSize 超限在消费流时才抛（FST_PART_FILE_SIZE_EXCEEDED 等）——归一 400 不 500
        return reply.status(400).send({
          error: {
            code: 'BAD_REQUEST',
            message: `文件读取失败或超过 ${MAX_BODY_BYTES} 字节上限：${err instanceof Error ? err.message : String(err)}`,
          },
        });
      }
      if (buf.length > MAX_BODY_BYTES) {
        return reply
          .status(400)
          .send({ error: { code: 'BAD_REQUEST', message: `文件超过 ${MAX_BODY_BYTES} 字节上限` } });
      }

      return sendReport(reply, runQc(buf, stripGlbExtension(file.filename), deps));
    },
  );
}
