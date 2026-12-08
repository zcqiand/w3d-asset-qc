// 报告呈现纯函数层：QcReport / 红线表 → HTML / Markdown 字符串。
// 零 DOM 零三方依赖，vitest node 环境可测——DOM 写入归 qcPanel，下载 Blob 归 qcPanel。
//
// 呈现顺序钉死（ch11 口径）：汇总判级 → 规则引擎逐项（读数/详情/依据）→
// AI 引擎（读数 + 缺陷 + 建议 + 「AI 结论仅供参考，不阻断入库」注记；
// 不可用时显示 unavailabilityReason，读数照出——契约必填字段本就恒在）。
// 所有服务端字符串内插前一律 escapeHtml（escape.ts 统一防线）。

import type { QcReport, Verdict } from '../api/qcClient.js';
import { escapeHtml } from './escape.js';

/** 红线表逐项依据行（报告规则区引用；自 /api/redlines 直出 JSON 提取） */
export interface RedlineBasisRow {
  id: string;
  basis: string;
}

const VERDICT_CLASS: Record<Verdict, string> = {
  pass: 'badge-pass',
  warn: 'badge-warn',
  block: 'badge-block',
};

const VERDICT_LABEL: Record<Verdict, string> = {
  pass: '通过',
  warn: '警告',
  block: '阻断',
};

/** 判级徽章类名（三档互异，block 主导——视觉权重见 style.css .badge-block）。 */
export function verdictBadgeClass(verdict: Verdict): string {
  return VERDICT_CLASS[verdict];
}

/** 判级中文标签（状态行/下载文件名用）。 */
export function verdictLabel(verdict: Verdict): string {
  return VERDICT_LABEL[verdict];
}

function badge(verdict: Verdict): string {
  return `<span class="badge ${verdictBadgeClass(verdict)}">${VERDICT_LABEL[verdict]}</span>`;
}

// ---------- 报告 HTML ----------

export function renderReport(report: QcReport, redlines?: readonly RedlineBasisRow[]): string {
  const basisById = new Map((redlines ?? []).map((row) => [row.id, row.basis]));

  // 区块一：汇总判级
  const summary = `
    <h4 class="report-section-title">汇总判级</h4>
    <div class="report-summary">
      <div class="report-file"><span class="report-file-label">文件</span><strong>${escapeHtml(report.file)}</strong></div>
      <div class="report-verdict">${badge(report.fileVerdict)}</div>
      <div class="report-counts">警告项 ${report.summary.warnCount} · 阻断项 ${report.summary.blockCount}</div>
    </div>`;

  // 区块二：规则引擎逐项（reading/detail/basis，basis 在红线表就位时附注）
  const ruleItems = report.ruleEngine.items
    .map((item) => {
      const basis = basisById.get(item.item);
      const basisLine =
        basis !== undefined
          ? `<div class="rule-item-basis">依据：${escapeHtml(basis)}</div>`
          : '';
      return `
      <li class="rule-item is-${item.verdict}">
        <div class="rule-item-head"><strong>${escapeHtml(item.item)}</strong>${badge(item.verdict)}</div>
        <div class="rule-item-reading">读数：${escapeHtml(item.reading)}</div>
        <div class="rule-item-detail">详情：${escapeHtml(item.detail)}</div>${basisLine}
      </li>`;
    })
    .join('');
  const rules = `
    <h4 class="report-section-title">规则引擎逐项</h4>
    <ul class="rule-items">${ruleItems}</ul>`;

  // 区块三：AI 引擎（不可用时先出不可用原因；读数照出）
  const ai = report.aiEngine;
  const unavailableLine =
    ai.available
      ? ''
      : `<p class="ai-unavailable">AI 引擎不可用：${escapeHtml(ai.unavailabilityReason ?? '原因未提供')}</p>`;
  const defectLines =
    ai.defects.length === 0
      ? '<li class="ai-defect ai-defect-empty">未检出缺陷</li>'
      : ai.defects
          .map(
            (defect) =>
              `<li class="ai-defect"><span class="ai-defect-category">${escapeHtml(defect.category)}</span>${escapeHtml(defect.note)}</li>`,
          )
          .join('');
  const adviceLine =
    typeof ai.advice === 'string' && ai.advice !== ''
      ? `<div class="ai-advice">建议：${escapeHtml(ai.advice)}</div>`
      : '';
  const aiSection = `
    <h4 class="report-section-title">AI 引擎</h4>
    ${unavailableLine}
    <ul class="ai-readings">
      <li>三角面 ${ai.readings.triangleCount}</li>
      <li>边界边 ${ai.readings.boundaryEdges}</li>
      <li>非流形边 ${ai.readings.nonManifoldEdges}</li>
      <li>贴图 ${ai.readings.textureCount} 张</li>
    </ul>
    <ul class="ai-defects">${defectLines}</ul>
    ${adviceLine}
    <p class="ai-note">AI 结论仅供参考，不阻断入库</p>`;

  return `<section class="report">${summary}${rules}${aiSection}</section>`;
}

// ---------- 下载层：Markdown 装配 ----------

export function renderMarkdownReport(report: QcReport): string {
  const lines: string[] = [];
  lines.push(`# 质检报告：${report.file}`);
  lines.push('');
  lines.push(`- 判级：${VERDICT_LABEL[report.fileVerdict]}（${report.fileVerdict}）`);
  lines.push(`- 警告项 ${report.summary.warnCount} · 阻断项 ${report.summary.blockCount}`);
  lines.push('');
  lines.push('## 规则引擎逐项');
  for (const item of report.ruleEngine.items) {
    lines.push('');
    lines.push(`### ${item.item} —— ${VERDICT_LABEL[item.verdict]}`);
    lines.push(`- 读数：${item.reading}`);
    lines.push(`- 详情：${item.detail}`);
  }
  lines.push('');
  lines.push('## AI 引擎');
  const ai = report.aiEngine;
  if (!ai.available) {
    lines.push(`- 不可用原因：${ai.unavailabilityReason ?? '原因未提供'}`);
  }
  lines.push(
    `- 读数：三角面 ${ai.readings.triangleCount} · 边界边 ${ai.readings.boundaryEdges} · 非流形边 ${ai.readings.nonManifoldEdges} · 贴图 ${ai.readings.textureCount} 张`,
  );
  if (ai.defects.length > 0) {
    lines.push('- 缺陷：');
    for (const defect of ai.defects) {
      lines.push(`  - [${defect.category}] ${defect.note}`);
    }
  } else {
    lines.push('- 缺陷：未检出');
  }
  if (typeof ai.advice === 'string' && ai.advice !== '') {
    lines.push(`- 建议：${ai.advice}`);
  }
  lines.push('');
  lines.push('> AI 结论仅供参考，不阻断入库');
  lines.push('');
  return lines.join('\n');
}

// ---------- 红线表（/api/redlines 全文直出 → 呈现层形状裁决） ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TABLE_ERROR = '<p class="redline-table-error">红线表数据不可用（响应形状不符）</p>';

/**
 * 形状裁决：顶层 {source, items[]}、每项含非空 id 与 basis 字符串才出表，
 * 其余形状（含 items 缺席/非数组/条目非对象）一律降级为提示文案——
 * 后端全文直出无 response schema，坏形状宁降级不注入。
 */
export function renderRedlineTable(redlines: unknown): string {
  if (!isRecord(redlines) || !Array.isArray(redlines.items)) {
    return TABLE_ERROR;
  }
  const rows: Array<{ id: string; summary: string; basis: string }> = [];
  for (const entry of redlines.items) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id === '' || typeof entry.basis !== 'string') {
      return TABLE_ERROR;
    }
    const facts: string[] = [];
    if (typeof entry.warn === 'number' && typeof entry.block === 'number') {
      const unit = typeof entry.unit === 'string' ? entry.unit : '';
      facts.push(`warn ≤ ${entry.warn}${unit} / block > ${entry.block}${unit}`);
    }
    if (typeof entry.pattern === 'string') {
      const scope = Array.isArray(entry.scope) ? entry.scope.filter((s): s is string => typeof s === 'string') : [];
      facts.push(`pattern ${entry.pattern}${scope.length > 0 ? `（范围：${scope.join('/')}）` : ''}`);
    }
    if (typeof entry.maxEdgeBlock === 'number') {
      facts.push(`单边上限 ${entry.maxEdgeBlock}`);
    }
    if (typeof entry.requirement === 'string') {
      facts.push(entry.requirement);
    }
    rows.push({ id: entry.id, summary: facts.join(' · '), basis: entry.basis });
  }

  const sourceLine =
    typeof redlines.source === 'string' && redlines.source !== ''
      ? `<p class="redline-source">口径来源：${escapeHtml(redlines.source)}</p>`
      : '';
  const body = rows
    .map(
      (row) => `
      <tr class="redline-row">
        <th scope="row">${escapeHtml(row.id)}</th>
        <td>${escapeHtml(row.summary)}</td>
        <td class="redline-basis">${escapeHtml(row.basis)}</td>
      </tr>`,
    )
    .join('');
  return `${sourceLine}
    <table class="redline-table-inner">
      <thead><tr><th>红线项</th><th>阈值/要求</th><th>依据</th></tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

/**
 * 报告规则区引用的 basis 行提取（同一套形状裁决：形状不符返回空数组，
 * 报告侧只是缺 basis 附注，不致命）。
 */
export function basisRowsFromRedlines(redlines: unknown): RedlineBasisRow[] {
  if (!isRecord(redlines) || !Array.isArray(redlines.items)) {
    return [];
  }
  const rows: RedlineBasisRow[] = [];
  for (const entry of redlines.items) {
    if (isRecord(entry) && typeof entry.id === 'string' && entry.id !== '' && typeof entry.basis === 'string') {
      rows.push({ id: entry.id, basis: entry.basis });
    }
  }
  return rows;
}
