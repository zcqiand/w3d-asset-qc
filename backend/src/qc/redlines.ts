import { readFileSync } from 'node:fs';
import type { Verdict } from './types.js';

// 红线值唯一权威纪律：数值/正则/裁决词只落 backend/data/redlines.json（ch11 表 11-1，
// 全书唯一权威口径），本文件只持校验与类型，零硬编码阈值——
// 业务判定函数（Task 5 规则引擎等）必须从 RedlineConfig 读值，禁回写字面量。
// loadRedlines 在启动期做结构校验（fail-fast，镜像 terrain 的 loadPresets）：
// 缺项/多项/坏 pattern/类型错一律 throw，坏数据宁可启动失败，不许带病运行。

export interface FaceCountRedline {
  id: '面数';
  warn: number;
  block: number;
  unit: string;
  basis: string;
}

/**
 * 引擎命名扫描四域封闭清单（终审波收口）：ruleEngine.checkNaming 消费同一集合
 * ——校验与消费单源，表外 scope 启动即 fail（此前只查非空串，坏值拖到请求期 500）。
 */
export const NAMING_SCOPES = ['文件名', '节点', '网格', '材质'] as const;
export type NamingScope = (typeof NAMING_SCOPES)[number];

export interface NamingRedline {
  id: '命名';
  pattern: string;
  scope: NamingScope[];
  verdictOnViolation: Verdict;
  basis: string;
}

export interface TextureSizeRedline {
  id: '贴图尺寸';
  maxEdgeBlock: number;
  nonPowerOfTwoVerdict: Verdict;
  /** 不可读贴图（外部 uri/坏字节/bin 缺失）的裁决词（2026-12-08 人裁：warn 化不静默放行） */
  unreadableTextureVerdict: Verdict;
  basis: string;
}

export interface MaterialIntegrityRedline {
  id: '材质完整性';
  requirement: string;
  verdictOnViolation: Verdict;
  basis: string;
}

export type RedlineItem =
  | FaceCountRedline
  | NamingRedline
  | TextureSizeRedline
  | MaterialIntegrityRedline;

export interface RedlineConfig {
  source: string;
  items: RedlineItem[];
}

/** 四项封闭清单，表外不设第 5 项；插入序即校验序 */
const EXPECTED_IDS = ['面数', '命名', '贴图尺寸', '材质完整性'] as const;

const ALLOWED_KEYS: Record<(typeof EXPECTED_IDS)[number], readonly string[]> = {
  面数: ['id', 'warn', 'block', 'unit', 'basis'],
  命名: ['id', 'pattern', 'scope', 'verdictOnViolation', 'basis'],
  贴图尺寸: ['id', 'maxEdgeBlock', 'nonPowerOfTwoVerdict', 'unreadableTextureVerdict', 'basis'],
  材质完整性: ['id', 'requirement', 'verdictOnViolation', 'basis'],
};

function fail(message: string): never {
  throw new Error(`redlines.json invalid: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value === '') {
    fail(`${ctx}.${key} must be a non-empty string, got: ${String(value)}`);
  }
  return value;
}

function requirePositiveNumber(obj: Record<string, unknown>, key: string, ctx: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    fail(`${ctx}.${key} must be a positive finite number, got: ${String(value)}`);
  }
  return value;
}

function requireStringArray(obj: Record<string, unknown>, key: string, ctx: string): string[] {
  const value = obj[key];
  if (!Array.isArray(value) || value.length === 0) {
    fail(`${ctx}.${key} must be a non-empty array`);
  }
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') {
      fail(`${ctx}.${key} entries must be non-empty strings, got: ${String(entry)}`);
    }
  }
  return value;
}

function requireVerdict(obj: Record<string, unknown>, key: string, ctx: string): Verdict {
  const value = obj[key];
  if (value !== 'warn' && value !== 'block') {
    fail(`${ctx}.${key} must be 'warn' | 'block', got: ${String(value)}`);
  }
  return value;
}

/** 三态裁决词（含 pass）——不可读贴图 warn 化字段用（终审波 2026-12-08 人裁） */
function requireVerdictWithPass(obj: Record<string, unknown>, key: string, ctx: string): Verdict {
  const value = obj[key];
  if (value !== 'pass' && value !== 'warn' && value !== 'block') {
    fail(`${ctx}.${key} must be 'pass' | 'warn' | 'block', got: ${String(value)}`);
  }
  return value;
}

/** 命名 scope：非空串且必须落在引擎支持域封闭清单内（表外值启动即 fail） */
function requireNamingScope(obj: Record<string, unknown>, key: string, ctx: string): NamingScope[] {
  const value = requireStringArray(obj, key, ctx);
  for (const entry of value) {
    if (!(NAMING_SCOPES as readonly string[]).includes(entry)) {
      fail(`${ctx}.${key} entry '${entry}' not in engine-supported scopes: ${NAMING_SCOPES.join('/')}`);
    }
  }
  return value as NamingScope[];
}

function requireValidRegex(obj: Record<string, unknown>, key: string, ctx: string): string {
  const pattern = requireString(obj, key, ctx);
  try {
    new RegExp(pattern);
  } catch (err) {
    fail(`${ctx}.${key} is not a valid regex (${pattern}): ${err instanceof Error ? err.message : String(err)}`);
  }
  return pattern;
}

function checkUnknownKeys(obj: Record<string, unknown>, ctx: string, id: RedlineId): void {
  const allowed = new Set<string>(ALLOWED_KEYS[id]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      fail(`${ctx} has unknown key: ${key}`);
    }
  }
}

type RedlineId = (typeof EXPECTED_IDS)[number];

function validateItem(entry: unknown, index: number): RedlineItem {
  const ctx = `items[${index}]`;
  if (!isRecord(entry)) {
    fail(`${ctx} must be an object`);
  }
  const expected = EXPECTED_IDS[index];
  if (expected === undefined) {
    fail(`items must contain exactly ${EXPECTED_IDS.length} items (closed list), got extra: ${String(entry.id)}`);
  }
  if (entry.id !== expected) {
    fail(`${ctx}.id must be '${expected}' in order, got: ${String(entry.id)}`);
  }
  checkUnknownKeys(entry, ctx, expected);

  switch (expected) {
    case '面数': {
      const warn = requirePositiveNumber(entry, 'warn', ctx);
      const block = requirePositiveNumber(entry, 'block', ctx);
      if (warn > block) {
        fail(`${ctx} warn must be ≤ block (got warn ${warn} > block ${block})`);
      }
      requireString(entry, 'unit', ctx);
      requireString(entry, 'basis', ctx);
      return entry as unknown as FaceCountRedline;
    }
    case '命名': {
      requireValidRegex(entry, 'pattern', ctx);
      requireNamingScope(entry, 'scope', ctx);
      requireVerdict(entry, 'verdictOnViolation', ctx);
      requireString(entry, 'basis', ctx);
      return entry as unknown as NamingRedline;
    }
    case '贴图尺寸': {
      requirePositiveNumber(entry, 'maxEdgeBlock', ctx);
      requireVerdict(entry, 'nonPowerOfTwoVerdict', ctx);
      requireVerdictWithPass(entry, 'unreadableTextureVerdict', ctx);
      requireString(entry, 'basis', ctx);
      return entry as unknown as TextureSizeRedline;
    }
    case '材质完整性': {
      requireString(entry, 'requirement', ctx);
      requireVerdict(entry, 'verdictOnViolation', ctx);
      requireString(entry, 'basis', ctx);
      return entry as unknown as MaterialIntegrityRedline;
    }
  }
}

/**
 * 从 JSON 文件加载并校验红线表。顶层 { source, items }，items 为四项封闭清单
 * （面数/命名/贴图尺寸/材质完整性，顺序即 EXPECTED_IDS）。结构非法即 throw
 * （fail-fast at startup），返回类型化 RedlineConfig 供规则引擎消费。
 */
export function loadRedlines(filePath: string): RedlineConfig {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    fail(`cannot read ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err) {
    fail(`cannot parse ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed)) {
    fail('top level must be an object');
  }

  const source = requireString(parsed, 'source', 'root');
  const items = parsed.items;
  if (!Array.isArray(items)) {
    fail('root.items must be an array');
  }

  return {
    source,
    items: items.map((entry, index) => validateItem(entry, index)),
  };
}
