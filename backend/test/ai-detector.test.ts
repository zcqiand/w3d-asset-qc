import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyDefects, type LlmConfig } from '../src/ai/detector.js';
import { analyzeGeometry } from '../src/glb/geometry.js';
import { parseGlb } from '../src/glb/parse.js';
import { loadRedlines, type RedlineConfig } from '../src/qc/redlines.js';
import { checkAsset } from '../src/qc/ruleEngine.js';
import type { AiReadings, RuleItem } from '../src/qc/types.js';
import { buildSample } from '../src/samples/generate.js';

// LLM 缺陷归类检测器契约（Task 8，ch15 缺陷谱四类封闭）：
// fetch 注入 stub，零真网；无 key 同步降级（读数保留）；
// <think>…</think> 先剥再解析（MiniMax-M3 指纹前置）；
// 坏 JSON / HTTP 非 2xx / 网络异常 / 超时一律 fail-soft 降级不 throw；
// 越界 category 丢弃不炸，谱内条目照常落位。

const READINGS: AiReadings = {
  triangleCount: 80012,
  boundaryEdges: 4,
  nonManifoldEdges: 12,
  textureCount: 1,
};

const ITEMS: RuleItem[] = [
  { item: '面数', verdict: 'block', reading: '80012 面', detail: '超 block 阈值' },
  { item: '命名', verdict: 'pass', reading: '按 pattern 全部合规（文件名/节点）', detail: '无违例' },
];

const FULL_CONFIG: LlmConfig = {
  baseUrl: 'https://llm.example.test/v1',
  apiKey: 'test-key-123',
  model: 'test-model',
};

// ---------- stub fetch 工厂（记录请求，回固定 payload） ----------

interface CapturedRequest {
  url: string;
  init: RequestInit;
}

function stubFetch(
  status: number,
  payload: string,
): { fetchImpl: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init: init ?? {} });
    return new Response(payload, { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, requests };
}

/** OpenAI 兼容信封：choices[0].message.content 承载模型文本 */
function envelope(content: string): string {
  return JSON.stringify({ choices: [{ message: { content } }] });
}

/** 断言降级形状 + fetch 从未被调用（无 key/缺配置不得触网） */
function refusingFetch(): typeof fetch {
  return () => {
    throw new Error('degraded path must not call fetch');
  };
}

// ---------- 无 key / 缺配置：同步降级 ----------

describe('classifyDefects 无 key 降级', () => {
  it('缺 apiKey → available:false + 未配置 LLM_API_KEY，读数原样保留，零网络', async () => {
    const section = await classifyDefects(READINGS, ITEMS, {}, refusingFetch());
    expect(section).toEqual({
      available: false,
      readings: READINGS,
      defects: [],
      unavailabilityReason: '未配置 LLM_API_KEY',
    });
  });

  it('apiKey 空串同降级（禁空值当有效 key）', async () => {
    const section = await classifyDefects(READINGS, ITEMS, { apiKey: '' }, refusingFetch());
    expect(section.available).toBe(false);
    expect(section.unavailabilityReason).toBe('未配置 LLM_API_KEY');
  });

  it('有 key 缺 baseUrl → 降级注明缺 LLM_BASE_URL（env 可选缺省=降级非报错）', async () => {
    const section = await classifyDefects(READINGS, ITEMS, { apiKey: 'k' }, refusingFetch());
    expect(section.available).toBe(false);
    expect(section.unavailabilityReason).toBe('未配置 LLM_BASE_URL');
    expect(section.readings).toEqual(READINGS);
  });
});

// ---------- 正常路径：合法 JSON 落位 ----------

describe('classifyDefects 正常归类', () => {
  it('stub 回合法 JSON → available:true，defects/advice 落位，readings 回显', async () => {
    const content = JSON.stringify({
      defects: [
        { category: '非流形', note: '检测到 12 条非流形边' },
        { category: '面数超标', note: '面数 80012 超 block 阈值' },
      ],
      advice: '删重叠补片并减面后重导出',
    });
    const { fetchImpl, requests } = stubFetch(200, envelope(content));

    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);

    expect(section).toEqual({
      available: true,
      readings: READINGS,
      defects: [
        { category: '非流形', note: '检测到 12 条非流形边' },
        { category: '面数超标', note: '面数 80012 超 block 阈值' },
      ],
      advice: '删重叠补片并减面后重导出',
    });

    // 请求形状：POST {baseUrl}/chat/completions，Bearer 鉴权，带超时 signal
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe('https://llm.example.test/v1/chat/completions');
    expect(req.init.method).toBe('POST');
    const headers = req.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer test-key-123');
    expect(headers['content-type']).toContain('application/json');
    expect(req.init.signal).toBeInstanceOf(AbortSignal);

    // 消息体内附读数与规则判定摘要（模型可判定的事实面）
    const body = JSON.parse(req.init.body as string) as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('test-model');
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]!.role).toBe('system');
    const userContent = body.messages[1]!.content;
    expect(userContent).toContain('"triangleCount":80012');
    expect(userContent).toContain('"nonManifoldEdges":12');
    expect(userContent).toContain('"item":"面数"');
    expect(userContent).toContain('"verdict":"block"');
  });

  it('advice 缺席 → available:true 且不带 advice 字段（可选项不硬造）', async () => {
    const content = JSON.stringify({ defects: [{ category: '破面', note: '边界边悬空' }] });
    const { fetchImpl } = stubFetch(200, envelope(content));
    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section.available).toBe(true);
    expect(section.defects).toEqual([{ category: '破面', note: '边界边悬空' }]);
    expect(section.advice).toBeUndefined();
    expect(section.unavailabilityReason).toBeUndefined();
  });
});

// ---------- MiniMax-M3 指纹：<think> 内联思维链剥离 ----------

describe('classifyDefects think 剥离', () => {
  it('content 前置 <think>…</think> → 剥离后照常解析落位', async () => {
    const payload =
      '{"defects":[{"category":"贴图缺失","note":"贴图引用为空"}],"advice":"补挂贴图后重导出"}';
    const content = `<think>用户给了读数，我先想想……结论是缺贴图。</think>\n${payload}`;
    const { fetchImpl } = stubFetch(200, envelope(content));

    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section).toEqual({
      available: true,
      readings: READINGS,
      defects: [{ category: '贴图缺失', note: '贴图引用为空' }],
      advice: '补挂贴图后重导出',
    });
  });
});

// ---------- fail-soft：坏 JSON / HTTP 非 2xx / 网络异常 ----------

describe('classifyDefects fail-soft 降级', () => {
  it('content 坏 JSON → 降级，readings 原样，注明解析失败', async () => {
    const { fetchImpl } = stubFetch(200, envelope('这不是 JSON {{{'));
    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section.available).toBe(false);
    expect(section.readings).toEqual(READINGS);
    expect(section.defects).toEqual([]);
    expect(section.unavailabilityReason).toBeDefined();
  });

  it('信封非 JSON → 降级不 throw', async () => {
    const { fetchImpl } = stubFetch(200, '<html>gateway error</html>');
    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section.available).toBe(false);
    expect(section.readings).toEqual(READINGS);
    expect(section.unavailabilityReason).toBeDefined();
  });

  it('HTTP 500 → 降级注明 HTTP 状态，不 throw 不 500', async () => {
    const { fetchImpl } = stubFetch(500, 'server boom');
    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section.available).toBe(false);
    expect(section.unavailabilityReason).toBe('LLM 响应 HTTP 500');
    expect(section.readings).toEqual(READINGS);
  });

  it('fetch 抛网络异常 → 降级不 throw', async () => {
    const fetchImpl: typeof fetch = () => Promise.reject(new Error('ECONNREFUSED'));
    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section.available).toBe(false);
    expect(section.readings).toEqual(READINGS);
    expect(section.defects).toEqual([]);
    expect(section.unavailabilityReason).toContain('ECONNREFUSED');
  });
});

// ---------- 越界 category：丢弃不炸，谱内条目保留 ----------

describe('classifyDefects 越界丢弃', () => {
  it('LLM 回谱外 category → 该项丢弃，谱内两项保留（顺序不变）', async () => {
    const content = JSON.stringify({
      defects: [
        { category: '破面', note: '边界边悬空' },
        { category: '外星缺陷', note: '谱外类别必须被丢弃' },
        { category: '贴图缺失', note: '贴图引用为空' },
      ],
      advice: '先修破面',
    });
    const { fetchImpl } = stubFetch(200, envelope(content));
    const section = await classifyDefects(READINGS, ITEMS, FULL_CONFIG, fetchImpl);
    expect(section.available).toBe(true);
    expect(section.defects).toEqual([
      { category: '破面', note: '边界边悬空' },
      { category: '贴图缺失', note: '贴图引用为空' },
    ]);
  });
});

// ---------- 真样本管道集成：prop-ruin-c 读数进提示词，stub 回谱内缺陷 ----------

describe('classifyDefects 真样本集成', () => {
  it('prop-ruin-c 真读数+真规则判定进提示词，stub 谱内缺陷照常落位', async () => {
    const REAL_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'redlines.json');
    const redlines: RedlineConfig = loadRedlines(REAL_PATH);
    const glb = parseGlb(buildSample('prop-ruin-c'));
    const readings = analyzeGeometry(glb);
    const { items } = checkAsset(glb, 'prop-ruin-c.glb', redlines);

    const content = JSON.stringify({
      defects: [
        { category: '非流形', note: `非流形边 ${readings.nonManifoldEdges} 条，疑补片叠边` },
        { category: '面数超标', note: `面数 ${readings.triangleCount} 超 block 阈值` },
      ],
      advice: '删补片并重拓扑减面',
    });
    const { fetchImpl, requests } = stubFetch(200, envelope(content));

    const section = await classifyDefects(readings, items, FULL_CONFIG, fetchImpl);

    expect(section.available).toBe(true);
    expect(section.readings).toEqual(readings); // 管道读数原样回显
    expect(section.defects).toEqual([
      { category: '非流形', note: `非流形边 ${readings.nonManifoldEdges} 条，疑补片叠边` },
      { category: '面数超标', note: `面数 ${readings.triangleCount} 超 block 阈值` },
    ]);

    // 提示词携带真样本读数与四项规则判定摘要
    const body = JSON.parse(requests[0]!.init.body as string) as {
      messages: { content: string }[];
    };
    const userContent = body.messages[1]!.content;
    expect(userContent).toContain(`"nonManifoldEdges":${readings.nonManifoldEdges}`);
    expect(userContent).toContain('"item":"贴图尺寸"');
    expect(userContent).toContain('"item":"材质完整性"');
  });
});
