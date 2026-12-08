import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadRedlines,
  type FaceCountRedline,
  type MaterialIntegrityRedline,
  type NamingRedline,
  type TextureSizeRedline,
} from '../src/qc/redlines.js';
import type { QcReport } from '../src/qc/types.js';

// 红线数据契约（ch11 表 11-1，全书唯一权威口径）：
// 数值/正则/裁决词逐项断言只在本测试面钉死（TS 实现侧零硬编码阈值）；
// loadRedlines 只负责结构校验 fail-fast——缺项/多项/坏 pattern 即 throw。

const REAL_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'redlines.json');

const FACE = { id: '面数', warn: 30000, block: 50000, unit: '三角面', basis: 'test basis' } as const;
const NAMING = {
  id: '命名',
  pattern: '^[a-z0-9][a-z0-9-]*$',
  scope: ['文件名', '节点', '网格', '材质'],
  verdictOnViolation: 'block',
  basis: 'test basis',
} as const;
const TEXTURE = {
  id: '贴图尺寸',
  maxEdgeBlock: 2048,
  nonPowerOfTwoVerdict: 'warn',
  unreadableTextureVerdict: 'warn',
  basis: 'test basis',
} as const;
const MATERIAL = {
  id: '材质完整性',
  requirement: '每个网格图元须挂接有效材质，且基础色通道有值',
  verdictOnViolation: 'block',
  basis: 'test basis',
} as const;

const tempDirs: string[] = [];

function writeTempConfig(items: readonly object[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'redlines-'));
  tempDirs.push(dir);
  const file = join(dir, 'redlines.json');
  writeFileSync(file, JSON.stringify({ source: 'test', items }), 'utf8');
  return file;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('loadRedlines（真实 redlines.json 数据契约）', () => {
  it('items 恰为四项且顺序 = 面数/命名/贴图尺寸/材质完整性', () => {
    const cfg = loadRedlines(REAL_PATH);

    expect(cfg.source).toBe('ch11 表 11-1（全书唯一权威口径）');
    expect(cfg.items.map((item) => item.id)).toEqual(['面数', '命名', '贴图尺寸', '材质完整性']);
  });

  it('面数：warn=30000 / block=50000 / unit=三角面（阈值逐字 = ch11 表 11-1）', () => {
    const cfg = loadRedlines(REAL_PATH);
    const face = cfg.items.find((item): item is FaceCountRedline => item.id === '面数');

    expect(face).toBeDefined();
    expect(face?.warn).toBe(30000);
    expect(face?.block).toBe(50000);
    expect(face?.unit).toBe('三角面');
    expect(typeof face?.basis).toBe('string');
    expect(face?.basis.length).toBeGreaterThan(0);
  });

  it('命名：pattern/scope 四域/verdictOnViolation=block', () => {
    const cfg = loadRedlines(REAL_PATH);
    const naming = cfg.items.find((item): item is NamingRedline => item.id === '命名');

    expect(naming).toBeDefined();
    expect(naming?.pattern).toBe('^[a-z0-9][a-z0-9-]*$');
    expect(naming?.scope).toEqual(['文件名', '节点', '网格', '材质']);
    expect(naming?.verdictOnViolation).toBe('block');
  });

  it('贴图尺寸：maxEdgeBlock=2048 / nonPowerOfTwoVerdict=warn / unreadableTextureVerdict=warn', () => {
    const cfg = loadRedlines(REAL_PATH);
    const texture = cfg.items.find((item): item is TextureSizeRedline => item.id === '贴图尺寸');

    expect(texture).toBeDefined();
    expect(texture?.maxEdgeBlock).toBe(2048);
    expect(texture?.nonPowerOfTwoVerdict).toBe('warn');
    // 不可读贴图 warn 化（终审波 2026-12-08 人裁）：裁决词只落本表，引擎零内嵌
    expect(texture?.unreadableTextureVerdict).toBe('warn');
    expect(texture?.basis).toContain('2026-12-08');
  });

  it('材质完整性：requirement + verdictOnViolation=block', () => {
    const cfg = loadRedlines(REAL_PATH);
    const material = cfg.items.find(
      (item): item is MaterialIntegrityRedline => item.id === '材质完整性',
    );

    expect(material).toBeDefined();
    expect(material?.requirement).toBe('每个网格图元须挂接有效材质，且基础色通道有值');
    expect(material?.verdictOnViolation).toBe('block');
  });
});

describe('loadRedlines 校验 fail-fast（坏数据宁可启动失败）', () => {
  it('缺项（少 命名）→ throw', () => {
    const path = writeTempConfig([FACE, TEXTURE, MATERIAL]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('多项（第 5 项）→ throw', () => {
    const path = writeTempConfig([FACE, NAMING, TEXTURE, MATERIAL, { id: '额外项', warn: 1 }]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('坏 pattern（非法正则）→ throw', () => {
    const path = writeTempConfig([FACE, { ...NAMING, pattern: '(unclosed' }, TEXTURE, MATERIAL]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('数值字段类型错（面数 warn 非数值）→ throw', () => {
    const path = writeTempConfig([
      { ...FACE, warn: '30000' },
      NAMING,
      TEXTURE,
      MATERIAL,
    ]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('面数阈值倒挂（warn > block）→ throw（启动期校验，不等到请求期 500）', () => {
    const path = writeTempConfig([
      { ...FACE, warn: 50000, block: 30000 },
      NAMING,
      TEXTURE,
      MATERIAL,
    ]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('命名 scope 表外值（引擎不支持的域）→ throw（与 ruleEngine.checkNaming 消费集同源）', () => {
    const path = writeTempConfig([
      FACE,
      { ...NAMING, scope: ['文件名', '边'] },
      TEXTURE,
      MATERIAL,
    ]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('贴图尺寸缺 unreadableTextureVerdict → throw（裁决词只落表，禁引擎静默兜底）', () => {
    const { unreadableTextureVerdict: _omitted, ...textureWithout } = TEXTURE;
    const path = writeTempConfig([FACE, NAMING, textureWithout, MATERIAL]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('贴图尺寸 unreadableTextureVerdict 非法值（不在 pass|warn|block）→ throw', () => {
    const path = writeTempConfig([
      FACE,
      NAMING,
      { ...TEXTURE, unreadableTextureVerdict: 'skip' },
      MATERIAL,
    ]);
    expect(() => loadRedlines(path)).toThrow(/redlines\.json invalid/);
  });

  it('文件不存在 → throw', () => {
    expect(() => loadRedlines(join(tmpdir(), 'redlines-nonexistent-nope.json'))).toThrow(
      /redlines\.json invalid/,
    );
  });
});

describe('types.ts 全仓共享词汇', () => {
  it('QcReport 可被 import 且字段形状可赋值（编译期契约）', () => {
    const report: QcReport = {
      file: 'demo-box.gltf',
      fileVerdict: 'warn',
      ruleEngine: {
        items: [
          { item: '面数', verdict: 'pass', reading: '12000', detail: '低于 warn 阈值' },
          { item: '命名', verdict: 'warn', reading: 'Box001', detail: '含大写与下划线' },
          { item: '贴图尺寸', verdict: 'pass', reading: '1024x1024', detail: '2 的幂且低于上限' },
          { item: '材质完整性', verdict: 'pass', reading: '4/4', detail: '全部挂接' },
        ],
      },
      aiEngine: {
        available: true,
        readings: { triangleCount: 12000, boundaryEdges: 0, nonManifoldEdges: 0, textureCount: 2 },
        defects: [{ category: '非流形', note: '顶点焊接处 2 条非流形边' }],
        advice: '焊接顶点后复检',
      },
      summary: { warnCount: 1, blockCount: 0 },
    };

    expect(report.fileVerdict).toBe('warn');
    expect(report.ruleEngine.items).toHaveLength(4);
    expect(report.aiEngine.available).toBe(true);
    expect(report.aiEngine.defects[0]?.category).toBe('非流形');
    expect(report.summary).toEqual({ warnCount: 1, blockCount: 0 });
  });
});
