import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import { buildSample } from '../src/samples/generate.js';
import { glbBuild } from './helpers/glbBytes.js';
import type { QcReport } from '../src/qc/types.js';

// Task 9 路由四件 + runQc 总装 TDD 红→绿钉。
// 无 LLM key 环境（CI 同态）：buildServer 传 llm:{} 覆盖 → aiEngine 恒降级
// （available:false + '未配置 LLM_API_KEY'），fetchImpl stub 双保险（零真网）。
// 确定性断言锚全在报告字面（规则引擎零内嵌数值，深等钉随 redlines.json 真值走）。

const MAX_BODY_BYTES = 64 * 1024 * 1024;

// 合格档报告深等钉（prop-crate-a 全四项 pass 的字面锚——
// 面数 12/命名全合规/贴图 1024² 2 的幂/材质 1/1 图元合规，无 LLM key 降级形状）。
const CRATE_REPORT: QcReport = {
  file: 'prop-crate-a',
  fileVerdict: 'pass',
  ruleEngine: {
    items: [
      { item: '面数', verdict: 'pass', reading: '12 三角面', detail: '≤ warn 阈值 30000，阈值内' },
      {
        item: '命名',
        verdict: 'pass',
        reading: '按 pattern 全部合规（文件名/节点/网格/材质）',
        detail: '无违例（pattern: ^[a-z0-9][a-z0-9-]*$）',
      },
      { item: '贴图尺寸', verdict: 'pass', reading: '1 张贴图', detail: '全部 ≤ 上限且 2 的幂' },
      {
        item: '材质完整性',
        verdict: 'pass',
        reading: '1/1 图元合规',
        detail: '全部挂有效材质且有基础色',
      },
    ],
  },
  aiEngine: {
    available: false,
    readings: { triangleCount: 12, boundaryEdges: 0, nonManifoldEdges: 0, textureCount: 1 },
    defects: [],
    unavailabilityReason: '未配置 LLM_API_KEY',
  },
  summary: { warnCount: 0, blockCount: 0 },
};

const SAMPLE_ROWS = [
  { id: 'prop-crate-a', tier: '合格档', expectedTriangles: 12, expectedTexture: 1024 },
  { id: 'prop-statue-b', tier: '踩线档', expectedTriangles: 34848, expectedTexture: 1536 },
  { id: 'prop-ruin-c', tier: '违规件', expectedTriangles: 80012, expectedTexture: 4096 },
];

// 手拼 multipart body（零三方依赖）：file 件带 filename（attachment 语义），
// 非 file 文本件不带 filename——request.file() 只认 attachment 件。
function multipartBody(
  parts: { name: string; data: Buffer; filename?: string }[],
  boundary = 'qc-test-boundary',
): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const headers =
      part.filename !== undefined
        ? `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
          'Content-Type: application/octet-stream\r\n\r\n'
        : `Content-Disposition: form-data; name="${part.name}"\r\n\r\n`;
    chunks.push(Buffer.from(`--${boundary}\r\n${headers}`, 'utf8'));
    chunks.push(part.data);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

async function postMultipart(
  app: FastifyInstance,
  parts: { name: string; data: Buffer; filename?: string }[],
): Promise<{ statusCode: number; body: unknown }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/qc',
    headers: { 'content-type': 'multipart/form-data; boundary=qc-test-boundary' },
    payload: multipartBody(parts),
  });
  return { statusCode: res.statusCode, body: res.json() as unknown };
}

describe('GET /api/redlines', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = await buildServer({ llm: {}, fetchImpl: async () => {
      throw new Error('network must not be reached in tests');
    } });
  });
  afterEach(async () => {
    await app.close();
  });

  it('returns 200 with the redlines.json full text (source/basis included)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/redlines' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      source: 'ch11 表 11-1（全书唯一权威口径）',
      items: [
        {
          id: '面数',
          warn: 30000,
          block: 50000,
          unit: '三角面',
          basis: '三档样本实测划界：合格件 12、踩线件 34848、违规件 80012（表 11-1 取值依据）',
        },
        {
          id: '命名',
          pattern: '^[a-z0-9][a-z0-9-]*$',
          scope: ['文件名', '节点', '网格', '材质'],
          verdictOnViolation: 'block',
          basis: '命名只有合与不合两态；小写连字符是工具链通行惯例',
        },
        {
          id: '贴图尺寸',
          maxEdgeBlock: 2048,
          nonPowerOfTwoVerdict: 'warn',
          unreadableTextureVerdict: 'warn',
          basis: '上限与 ch9 压缩流水线基准件同档位；非 2 的幂属可入库须整改；不可读贴图（外部 uri/坏字节）判 warn 不静默放行（2026-12-08 人裁）',
        },
        {
          id: '材质完整性',
          requirement: '每个网格图元须挂接有效材质，且基础色通道有值',
          verdictOnViolation: 'block',
          basis: '无材质资产入库后渲染呈兜底外观，入库前必清项',
        },
      ],
    });
  });
});

describe('GET /api/samples', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = await buildServer({ llm: {}, fetchImpl: async () => {
      throw new Error('network must not be reached in tests');
    } });
  });
  afterEach(async () => {
    await app.close();
  });

  it('returns 200 with the three sample rows', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/samples' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(SAMPLE_ROWS);
  });
});

describe('POST /api/qc-sample', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = await buildServer({ llm: {}, fetchImpl: async () => {
      throw new Error('network must not be reached in tests');
    } });
  });
  afterEach(async () => {
    await app.close();
  });

  it('prop-crate-a → 200 report deep-equal pin (four items pass, degraded aiEngine)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      payload: { sampleId: 'prop-crate-a' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(CRATE_REPORT);
  });

  it('prop-ruin-c → fileVerdict block and face reading "80012 三角面"', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      payload: { sampleId: 'prop-ruin-c' },
    });

    expect(res.statusCode).toBe(200);
    const report = res.json() as QcReport;
    expect(report.fileVerdict).toBe('block');
    expect(report.file).toBe('prop-ruin-c');
    expect(report.summary.blockCount).toBeGreaterThan(0);
    const faceItem = report.ruleEngine.items.find((item) => item.item === '面数');
    expect(faceItem?.verdict).toBe('block');
    expect(faceItem?.reading).toBe('80012 三角面');
  });

  it('same sample twice → byte-stable report (deep-equal, no advice nondeterminism)', async () => {
    const res1 = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      payload: { sampleId: 'prop-crate-a' },
    });
    const res2 = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      payload: { sampleId: 'prop-crate-a' },
    });

    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    expect(res1.json()).toEqual(res2.json());
  });

  it('unknown sampleId → 400 UNKNOWN_SAMPLE', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      payload: { sampleId: 'no-such-sample' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: { code: 'UNKNOWN_SAMPLE', message: expect.stringContaining('no-such-sample') },
    });
  });

  it('body missing sampleId → 400 BAD_REQUEST', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      payload: { wrong: 'shape' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: expect.any(String) },
    });
  });
});

describe('POST /api/qc (multipart)', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = await buildServer({ llm: {}, fetchImpl: async () => {
      throw new Error('network must not be reached in tests');
    } });
  });
  afterEach(async () => {
    await app.close();
  });

  it('prop-crate-a.glb upload → 200 report with 命名 item pass (.glb extension stripped)', async () => {
    const { statusCode, body } = await postMultipart(app, [
      { name: 'file', filename: 'prop-crate-a.glb', data: buildSample('prop-crate-a') },
    ]);

    expect(statusCode).toBe(200);
    const report = body as QcReport;
    expect(report.file).toBe('prop-crate-a');
    const naming = report.ruleEngine.items.find((item) => item.item === '命名');
    expect(naming?.verdict).toBe('pass');
    expect(report.fileVerdict).toBe('pass');
  });

  it('short filename without extension works normally', async () => {
    const { statusCode, body } = await postMultipart(app, [
      { name: 'file', filename: 'crate', data: buildSample('prop-crate-a') },
    ]);

    expect(statusCode).toBe(200);
    const report = body as QcReport;
    expect(report.file).toBe('crate');
    const naming = report.ruleEngine.items.find((item) => item.item === '命名');
    expect(naming?.verdict).toBe('pass');
  });

  it('non-GLB payload → 400 NOT_A_GLB', async () => {
    const { statusCode, body } = await postMultipart(app, [
      {
        name: 'file',
        filename: 'junk.glb',
        data: Buffer.from('this is definitely not a glTF binary container payload'),
      },
    ]);

    expect(statusCode).toBe(400);
    expect(body).toEqual({
      error: { code: 'NOT_A_GLB', message: expect.any(String) },
    });
  });

  it('truncated GLB (glbBuild then bin cut off) → 400 GLB_MALFORMED', async () => {
    const good = glbBuild({ asset: { version: '2.0' }, scenes: [], nodes: [] }, Buffer.alloc(16, 7));
    const truncated = good.subarray(0, good.length - 4);
    const { statusCode, body } = await postMultipart(app, [
      { name: 'file', filename: 'broken.glb', data: truncated },
    ]);

    expect(statusCode).toBe(400);
    expect(body).toEqual({
      error: { code: 'GLB_MALFORMED', message: expect.any(String) },
    });
  });

  it('missing file field (text field only) → 400 BAD_REQUEST', async () => {
    const { statusCode, body } = await postMultipart(app, [
      { name: 'notFile', data: Buffer.from('no attachment here') },
    ]);

    expect(statusCode).toBe(400);
    expect(body).toEqual({
      error: { code: 'BAD_REQUEST', message: expect.any(String) },
    });
  });

  it('oversize file (> 64MB) → 400 with family error shape (not 413 pass-through)', async () => {
    const oversize = Buffer.alloc(MAX_BODY_BYTES + 1024, 0x41);
    const { statusCode, body } = await postMultipart(app, [
      { name: 'file', filename: 'huge.glb', data: oversize },
    ]);

    expect(statusCode).toBe(400);
    expect(body).toEqual({
      error: { code: 'BAD_REQUEST', message: expect.any(String) },
    });
  });

  // 终审波边界形状：非 multipart 内容型打 qc 不许泄漏 Fastify 默认 {"statusCode":406/415,...}
  it('non-multipart content-type (text/plain) → 406 (FST_INVALID_MULTIPART_CONTENT_TYPE) with family error shape', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc',
      headers: { 'content-type': 'text/plain' },
      payload: 'not multipart at all',
    });

    expect(res.statusCode).toBe(406);
    expect(res.json()).toEqual({
      error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: expect.any(String) },
    });
  });

  it('parser-less content-type (application/xml) → 415 (FST_ERR_CTP_INVALID_MEDIA_TYPE) with family error shape', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc',
      headers: { 'content-type': 'application/xml' },
      payload: '<xml/>',
    });

    expect(res.statusCode).toBe(415);
    expect(res.json()).toEqual({
      error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: expect.any(String) },
    });
  });

  // 终审波边界形状：坏 JSON body 打 qc-sample（FST_ERR_CTP_* 400）归一家族形状
  it('invalid JSON body to /api/qc-sample → 400 with family error shape', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/qc-sample',
      headers: { 'content-type': 'application/json' },
      payload: '{not valid json',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: expect.any(String) },
    });
  });
});
