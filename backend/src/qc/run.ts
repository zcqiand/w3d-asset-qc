import { parseGlb } from '../glb/parse.js';
import { analyzeGeometry } from '../glb/geometry.js';
import { checkAsset } from './ruleEngine.js';
import type { RedlineConfig } from './redlines.js';
import { classifyDefects, type LlmConfig } from '../ai/detector.js';
import type { QcReport } from './types.js';

// runQc 总装管线（Task 9）：parseGlb → checkAsset + analyzeGeometry →
// classifyDefects → QcReport 组装（summary 计数由规则引擎四项裁决聚合）。
// 依赖全部注入（红线表/LLM 配置/fetchImpl），本文件零 I/O 零 env 读取——
// GlbError（NOT_A_GLB / GLB_MALFORMED）向上传播，由路由层统一映射 400，
// runQc 自身不吞不兜（erroneous 容器宁可 400 不 500）。

/** runQc 注入依赖：红线表（启动期已校验）+ LLM 配置（缺 key 由 detector 降级）+ 测试注 fetch */
export interface RunQcDeps {
  redlines: RedlineConfig;
  llm: LlmConfig;
  fetchImpl?: typeof fetch;
}

/**
 * 总装：GLB 字节 + 归一化文件名 → QcReport。
 * parse / analyzeGeometry 抛 GlbError 原样上抛（路由层 400 映射）；
 * aiEngine 无 key 同步降级（detector fail-soft），读数与规则判定照常产出。
 */
export async function runQc(buf: Buffer, fileName: string, deps: RunQcDeps): Promise<QcReport> {
  const glb = parseGlb(buf);
  const check = checkAsset(glb, fileName, deps.redlines);
  const readings = analyzeGeometry(glb);
  const aiEngine = await classifyDefects(readings, check.items, deps.llm, deps.fetchImpl ?? fetch);

  let warnCount = 0;
  let blockCount = 0;
  for (const item of check.items) {
    if (item.verdict === 'warn') warnCount += 1;
    else if (item.verdict === 'block') blockCount += 1;
  }

  return {
    file: fileName,
    fileVerdict: check.fileVerdict,
    ruleEngine: { items: check.items },
    aiEngine,
    summary: { warnCount, blockCount },
  };
}
