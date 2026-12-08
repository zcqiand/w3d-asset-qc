import { describe, it, expect } from 'vitest';
import { renderReport, renderMarkdownReport, renderRedlineTable, verdictBadgeClass } from './reportView';
import type { QcReport } from '../api/qcClient';

// 固定 QcReport 快照钉（ch27 报告面：汇总判级 → 规则引擎逐项 → AI 引擎）
const baseReport: QcReport = {
  file: 'prop-statue-b',
  fileVerdict: 'warn',
  ruleEngine: {
    items: [
      { item: '面数', verdict: 'warn', reading: '34848 三角面', detail: '超 warn 阈值 30000，未超 block 阈值 50000' },
      { item: '命名', verdict: 'pass', reading: '按 pattern 全部合规', detail: '无违例（pattern: ^[a-z0-9][a-z0-9-]*$）' },
    ],
  },
  aiEngine: {
    available: true,
    readings: { triangleCount: 34848, boundaryEdges: 2, nonManifoldEdges: 1, textureCount: 2 },
    defects: [{ category: '破面', note: '边界边 2 处，建议检查接缝顶点' }],
    advice: '修复边界边后重检',
  },
  summary: { warnCount: 1, blockCount: 0 },
};

const basisRows = [
  { id: '面数', basis: '三档样本实测划界（表 11-1 取值依据）' },
  { id: '命名', basis: '命名只有合与不合两态' },
];

describe('verdictBadgeClass', () => {
  it('pass/warn/block 三档徽章类名两两互异（视觉可区分，block 主导）', () => {
    const classes = [verdictBadgeClass('pass'), verdictBadgeClass('warn'), verdictBadgeClass('block')];
    expect(new Set(classes).size).toBe(3);
    expect(classes.every((c) => c.startsWith('badge-'))).toBe(true);
  });
});

describe('renderReport —— 呈现顺序（ch11 口径：汇总判级 → 规则引擎逐项 → AI 引擎）', () => {
  it('三大区块按序出现', () => {
    const html = renderReport(baseReport, basisRows);
    const idxSummary = html.indexOf('汇总');
    const idxRules = html.indexOf('规则引擎');
    const idxAi = html.indexOf('AI 引擎');
    expect(idxSummary).toBeGreaterThan(-1);
    expect(idxRules).toBeGreaterThan(idxSummary);
    expect(idxAi).toBeGreaterThan(idxRules);
  });

  it('汇总判级：文件名 + fileVerdict 徽章 + warn/block 计数', () => {
    const html = renderReport(baseReport);
    expect(html).toContain('prop-statue-b');
    expect(html).toContain('badge-warn');
    expect(html).toContain('1');
    expect(html).toContain('0');
  });

  it('规则引擎逐项：item/verdict/reading/detail 全出', () => {
    const html = renderReport(baseReport);
    expect(html).toContain('面数');
    expect(html).toContain('34848 三角面');
    expect(html).toContain('超 warn 阈值 30000，未超 block 阈值 50000');
    expect(html).toContain('命名');
    expect(html).toContain('badge-pass');
  });

  it('提供红线表时逐项附 basis；不提供时不出现 basis 区', () => {
    const withBasis = renderReport(baseReport, basisRows);
    expect(withBasis).toContain('表 11-1 取值依据');

    const withoutBasis = renderReport(baseReport);
    expect(withoutBasis).not.toContain('表 11-1 取值依据');
  });

  it('AI 引擎：读数 + 缺陷 + 建议 + 「仅供参考不阻断」注记全出', () => {
    const html = renderReport(baseReport);
    expect(html).toContain('34848'); // 读数
    expect(html).toContain('破面'); // 缺陷 category
    expect(html).toContain('边界边 2 处，建议检查接缝顶点'); // 缺陷 note
    expect(html).toContain('修复边界边后重检'); // advice
    expect(html).toContain('仅供参考，不阻断入库');
  });

  it('AI 不可用：显示 unavailabilityReason，读数照出', () => {
    const unavailable: QcReport = {
      ...baseReport,
      aiEngine: {
        available: false,
        readings: { triangleCount: 34848, boundaryEdges: 2, nonManifoldEdges: 1, textureCount: 2 },
        defects: [],
        unavailabilityReason: '未配置 LLM_API_KEY，AI 引擎降级跳过',
      },
    };
    const html = renderReport(unavailable);
    expect(html).toContain('未配置 LLM_API_KEY，AI 引擎降级跳过');
    expect(html).toContain('34848'); // 读数照出
    expect(html).toContain('仅供参考，不阻断入库');
  });

  it('转义防线：detail/缺陷 note/advice 内恶意串不出标签', () => {
    const malicious: QcReport = {
      ...baseReport,
      ruleEngine: {
        items: [
          {
            item: '命名',
            verdict: 'block',
            reading: '1 处命名违例',
            detail: '<img src=x onerror=alert(1)>',
          },
        ],
      },
      aiEngine: {
        available: true,
        readings: { triangleCount: 1, boundaryEdges: 0, nonManifoldEdges: 0, textureCount: 0 },
        defects: [{ category: '破面', note: '<script>alert(1)</script>' }],
        advice: '<b>加粗建议</b>',
      },
    };
    const html = renderReport(malicious);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<b>加粗');
    // 转义后文本仍在（不吞内容）
    expect(html).toContain('&lt;img src=x');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('renderMarkdownReport —— 下载层纯函数（JSON 之外的 Markdown 形状）', () => {
  it('含文件名/判级/规则逐项/AI 区块/免责注记', () => {
    const md = renderMarkdownReport(baseReport);
    expect(md).toContain('质检报告');
    expect(md).toContain('prop-statue-b');
    expect(md).toContain('面数');
    expect(md).toContain('34848 三角面');
    expect(md).toContain('破面');
    expect(md).toContain('仅供参考，不阻断入库');
  });

  it('AI 不可用时 Markdown 携带不可用原因', () => {
    const unavailable: QcReport = {
      ...baseReport,
      aiEngine: {
        available: false,
        readings: { triangleCount: 0, boundaryEdges: 0, nonManifoldEdges: 0, textureCount: 0 },
        defects: [],
        unavailabilityReason: 'LLM 未配置',
      },
    };
    expect(renderMarkdownReport(unavailable)).toContain('LLM 未配置');
  });
});

describe('renderRedlineTable —— /api/redlines 全文直出的呈现层形状裁决', () => {
  const validPayload = {
    source: 'ch11 表 11-1（全书唯一权威口径）',
    items: [
      { id: '面数', warn: 30000, block: 50000, unit: '三角面', basis: '三档样本实测划界' },
      {
        id: '命名',
        pattern: '^[a-z0-9][a-z0-9-]*$',
        scope: ['文件名', '节点'],
        verdictOnViolation: 'block',
        basis: '小写连字符是工具链通行惯例',
      },
    ],
  };

  it('合法 payload：source + 各项 id/阈值/basis 出表', () => {
    const html = renderRedlineTable(validPayload);
    expect(html).toContain('ch11 表 11-1');
    expect(html).toContain('面数');
    expect(html).toContain('30000');
    expect(html).toContain('三档样本实测划界');
    expect(html).toContain('小写连字符是工具链通行惯例');
  });

  it('basis 恶意串转义：不出标签、文本保留', () => {
    const hostile = {
      source: 'x',
      items: [{ id: '面数', warn: 1, block: 2, unit: '面', basis: '<img src=x onerror=alert(1)>' }],
    };
    const html = renderRedlineTable(hostile);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x');
  });

  it('非法形状（非对象 / 缺 items / items 非数组）→ 降级提示文案', () => {
    expect(renderRedlineTable(null)).toContain('红线表数据不可用');
    expect(renderRedlineTable('nope')).toContain('红线表数据不可用');
    expect(renderRedlineTable({ source: 'x' })).toContain('红线表数据不可用');
    expect(renderRedlineTable({ source: 'x', items: 'nope' })).toContain('红线表数据不可用');
    expect(renderRedlineTable({ source: 'x', items: [42] })).toContain('红线表数据不可用');
  });
});
