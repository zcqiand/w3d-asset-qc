import type { AiDefect, AiReadings, AiSection, RuleItem } from '../qc/types.js';

// LLM 缺陷归类检测器（Task 8，ch15 缺陷谱四类封闭）：
// 消费几何读数 + 规则判定摘要，POST OpenAI 兼容 /chat/completions（家族三兄弟先例），
// 要求回严格 JSON {defects:[{category,note}],advice}。
// fail-soft 纪律：无 apiKey / 缺 baseUrl / 缺 model（env 可选，缺省=降级非报错）、
// HTTP 非 2xx、网络异常、超时（AbortSignal.timeout 30s，家族先例）、坏 JSON、
// 输出结构不合规——一律降级（available:false + unavailabilityReason，读数保留），
// 不 throw 不 500。CI 无 key 天然绿（零真网）。
// LLM 输出不可信：先剥 <think>…</think>（MiniMax-M3 内联思维链指纹）再 JSON.parse；
// category 越出缺陷谱四类的条目丢弃不炸。
// 建议层非确定性：报告文案注明，不作确定性断言。

export interface LlmConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

/** ch15 缺陷谱四类（封闭清单，与 AiDefect category 联合类型逐字一致） */
const SPECTRUM: readonly AiDefect['category'][] = ['破面', '非流形', '面数超标', '贴图缺失'];

const TIMEOUT_MS = 30_000;

const SYSTEM_PROMPT =
  '你是 3D 资产质检缺陷归类器。根据几何读数与规则判定摘要，' +
  '输出严格 JSON，禁止任何其他文字：' +
  '{"defects":[{"category":"破面|非流形|面数超标|贴图缺失","note":"缺陷说明"}],"advice":"修复建议"}。' +
  'category 只允许这四个值。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** fail-soft 降级形状：读数保留，缺陷清空，原因注明 */
function degrade(readings: AiReadings, reason: string): AiSection {
  return { available: false, readings, defects: [], unavailabilityReason: reason };
}

/** MiniMax-M3 指纹：剥内联思维链 <think>…</think>（全局，多处也剥） */
function stripThink(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** 容错面：剥 markdown 代码围栏（部分网关习惯包 ```json …```） */
function stripFence(content: string): string {
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(content);
  return (m?.[1] ?? content).trim();
}

/** 谱内 + note 为字符串才收（LLM 输出不可信，缺一丢弃） */
function sanitizeDefects(raw: unknown): AiDefect[] {
  if (!Array.isArray(raw)) return [];
  const defects: AiDefect[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const { category, note } = entry;
    if (typeof category !== 'string' || !(SPECTRUM as readonly string[]).includes(category)) continue;
    if (typeof note !== 'string') continue;
    defects.push({ category: category as AiDefect['category'], note });
  }
  return defects;
}

/**
 * 缺陷归类 + 修复建议：读数 + 规则判定 + LLM 配置 → AiSection。
 * 无 key 同步降级（available:false + '未配置 LLM_API_KEY'，读数保留）；
 * 有 key POST {baseUrl}/chat/completions，消息内附读数与规则判定摘要；
 * 任何失败路径降级不 throw。fetchImpl 可注入（测试 stub，零真网）。
 */
export async function classifyDefects(
  readings: AiReadings,
  items: RuleItem[],
  llm: LlmConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<AiSection> {
  if (llm.apiKey === undefined || llm.apiKey === '') {
    return degrade(readings, '未配置 LLM_API_KEY');
  }
  if (llm.baseUrl === undefined || llm.baseUrl === '') {
    return degrade(readings, '未配置 LLM_BASE_URL');
  }
  if (llm.model === undefined || llm.model === '') {
    return degrade(readings, '未配置 LLM_MODEL');
  }

  const url = `${llm.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  // 规则判定摘要：item/verdict/reading 三轴（detail 冗长不入提示词）
  const summary = items.map(({ item, verdict, reading }) => ({ item, verdict, reading }));
  const body = JSON.stringify({
    model: llm.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify({ readings, ruleItems: summary }) },
    ],
  });

  let payload: string;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${llm.apiKey}`,
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      return degrade(readings, `LLM 响应 HTTP ${res.status}`);
    }
    payload = await res.text();
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return degrade(readings, `LLM 请求超时（${TIMEOUT_MS / 1000}s）`);
    }
    return degrade(readings, `LLM 请求失败：${err instanceof Error ? err.message : String(err)}`);
  }

  let content: unknown;
  try {
    const wire = JSON.parse(payload) as { choices?: { message?: { content?: unknown } }[] };
    content = wire.choices?.[0]?.message?.content;
  } catch {
    return degrade(readings, 'LLM 响应非 JSON');
  }
  if (typeof content !== 'string') {
    return degrade(readings, 'LLM 响应缺 choices[0].message.content');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(stripThink(content)));
  } catch {
    return degrade(readings, 'LLM 输出解析失败（非 JSON）');
  }
  if (!isRecord(parsed)) {
    return degrade(readings, 'LLM 输出不是 JSON 对象');
  }

  const defects = sanitizeDefects(parsed.defects);
  const advice = typeof parsed.advice === 'string' && parsed.advice !== '' ? parsed.advice : undefined;
  return advice === undefined
    ? { available: true, readings, defects }
    : { available: true, readings, defects, advice };
}
