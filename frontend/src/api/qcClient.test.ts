import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchRedlines, fetchSamples, postQcSample, postQcFile, QcError } from './qcClient';
import type { QcReport, SampleRow } from './qcClient';

const samplesPayload: SampleRow[] = [
  { id: 'statue-a', tier: 'pass 档', expectedTriangles: 12, expectedTexture: 1 },
  { id: 'statue-b', tier: 'warn 档', expectedTriangles: 34848, expectedTexture: 2 },
  { id: 'statue-c', tier: 'block 档', expectedTriangles: 80012, expectedTexture: 2 },
];

// 红线表后端全文直出（无 response schema），前端只验透传不验形状
const redlinesPayload = { version: 'v1.0', source: 'ch11 §11.2', items: [{ id: 'R-TRI' }] };

const reportPayload: QcReport = {
  file: 'statue-b',
  fileVerdict: 'warn',
  ruleEngine: {
    items: [{ item: '面数', verdict: 'warn', reading: '34848', detail: '超出行 34848 上限' }],
  },
  aiEngine: {
    available: true,
    readings: { triangleCount: 34848, boundaryEdges: 0, nonManifoldEdges: 0, textureCount: 2 },
    defects: [],
  },
  summary: { warnCount: 1, blockCount: 0 },
};

function okJson(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchSamples', () => {
  it('GET /api/samples（相对路径）并返回三档样本行数组', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okJson(samplesPayload));
    vi.stubGlobal('fetch', fetchMock);

    const samples = await fetchSamples();
    expect(samples).toEqual(samplesPayload);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/samples');
  });
});

describe('fetchRedlines', () => {
  it('GET /api/redlines 全文透传（无 schema 面不裁剪）', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okJson(redlinesPayload));
    vi.stubGlobal('fetch', fetchMock);

    const redlines = await fetchRedlines();
    expect(redlines).toEqual(redlinesPayload);
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/redlines');
  });
});

describe('错误归一三层', () => {
  it('fetch reject（断链）→ QcError.code = NETWORK', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

    const err = await fetchSamples().then(
      () => {
        throw new Error('应抛 QcError 而非 resolve');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QcError);
    expect((err as QcError).code).toBe('NETWORK');
  });

  it('非 2xx 解析 {error:{code,message}} → 同 code（UNKNOWN_SAMPLE）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          error: { code: 'UNKNOWN_SAMPLE', message: 'unknown sampleId: statue-x' },
        }),
      })),
    );

    const err = await postQcSample('statue-x').then(
      () => {
        throw new Error('应抛 QcError 而非 resolve');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QcError);
    expect((err as QcError).code).toBe('UNKNOWN_SAMPLE');
    expect((err as QcError).message).toBe('unknown sampleId: statue-x');
  });

  it('非 2xx 且响应体非 JSON → HTTP 状态码兜底形状', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      })),
    );

    const err = await postQcSample('statue-a').then(
      () => {
        throw new Error('应抛 QcError 而非 resolve');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QcError);
    expect((err as QcError).code).toBe('HTTP_502');
  });
});

describe('postQcSample', () => {
  it('POST /api/qc-sample body {sampleId}（JSON），2xx 返回 QcReport', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okJson(reportPayload));
    vi.stubGlobal('fetch', fetchMock);

    const report = await postQcSample('statue-b');
    expect(report).toEqual(reportPayload);
    expect(fetchMock).toHaveBeenCalledWith('/api/qc-sample', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sampleId: 'statue-b' }),
    });
  });

  it('init 透传：AbortSignal 原样进入 fetch 调用', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okJson(reportPayload));
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    await postQcSample('statue-b', { signal: controller.signal });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.signal).toBe(controller.signal);
  });
});

describe('postQcFile', () => {
  it('POST /api/qc multipart FormData（file 字段），2xx 返回 QcReport', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okJson(reportPayload));
    vi.stubGlobal('fetch', fetchMock);

    const file = new File([new Uint8Array([1, 2, 3])], 'statue-b.glb', { type: 'model/gltf-binary' });
    const report = await postQcFile(file);
    expect(report).toEqual(reportPayload);

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('/api/qc');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    // FormData.get 回结构化克隆副本（非同引用）——验字段身份而非引用
    const entry = form.get('file');
    expect(entry).toBeInstanceOf(File);
    expect((entry as File).name).toBe('statue-b.glb');
    // Content-Type 由浏览器带 boundary 生成——客户端禁手动设置，否则 multipart 拍不出 boundary
    const headers = init.headers as Record<string, string> | undefined;
    expect(headers?.['Content-Type']).toBeUndefined();
  });

  it('非 GLB 400（NOT_A_GLB）→ QcError.code = NOT_A_GLB', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          error: { code: 'NOT_A_GLB', message: 'not a glb' },
        }),
      })),
    );

    const file = new File([new Uint8Array([1, 2, 3])], 'note.txt', { type: 'text/plain' });
    const err = await postQcFile(file).then(
      () => {
        throw new Error('应抛 QcError 而非 resolve');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QcError);
    expect((err as QcError).code).toBe('NOT_A_GLB');
  });

  it('init 透传：AbortSignal 原样进入 fetch 调用', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okJson(reportPayload));
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    const file = new File([new Uint8Array([1])], 'a.glb', { type: 'model/gltf-binary' });
    await postQcFile(file, { signal: controller.signal });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.signal).toBe(controller.signal);
  });
});
