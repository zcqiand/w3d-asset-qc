// QC 报告全仓共享词汇（Task 3 落定，Task 5 规则引擎 / Task 8 LLM / Task 9 路由照此消费）。
// 字段名与类型为全仓契约，逐字为准，不得增删改。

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
