import type { QcReport, SampleRow } from '../api/qcClient.js';
import { escapeHtml } from './escape.js';
import { renderMarkdownReport, renderRedlineTable, renderReport } from './reportView.js';
import type { RedlineBasisRow } from './reportView.js';

// 质检台面板（DOM 层）：拖放上传区 + 三档样本按钮 + 状态行 + 报告容器 + 下载钮 +
// 红线表容器。HTML 装配全部来自 reportView 纯函数（可测层），本文件只管事件接线
// 与 DOM 写入——与案例二 terrainPanel 同分工。交互元素全挂 data-fn 锚：
// qc-drop / qc-file-input / qc-samples（每钮 data-sample-id）/ qc-status /
// qc-report / qc-download / qc-download-md / redline-table——测试与回归锚，勿改字符串。
// 下载层不在判定链（允许 Blob + a[download] + 时间戳式命名不引入，文件名取报告文件名）。

export interface QcPanelHooks {
  /** 样本按钮点击：上报 sampleId，防重/取消/验号全在调用方编排层。 */
  onSample(sampleId: string): void;
  /** 拖放或文件选择命中一个 .glb：上报 File 对象，读取/上传归调用方。 */
  onFile(file: File): void;
}

export interface QcPanel {
  /** 状态行文案（escapeHtml 转义内插）；isError=true 加错误配色。 */
  setStatus(message: string, isError?: boolean): void;
  /** 三档样本按钮就位（id/tier 来自 /api/samples payload，真值不落本地副本）。 */
  setSamples(samples: SampleRow[]): void;
  /** 红线表就位（/api/redlines 全文直出，形状裁决在 renderRedlineTable）。 */
  setRedlines(redlines: unknown): void;
  /** 报告落盘：渲染进 qc-report 并解锁 JSON/Markdown 下载钮。 */
  showReport(report: QcReport, basisRows?: readonly RedlineBasisRow[]): void;
  /** 质检在途态：禁用拖放区与样本按钮，防在途期再触发（序号守卫兜底双保险）。 */
  setBusy(busy: boolean): void;
}

/** 下载文件名只留安全字符（报告 file 来自服务端，禁原样进文件系统）。 */
function safeFileName(base: string, ext: string): string {
  return `${base.replace(/[^\w.-]+/g, '_') || 'qc-report'}-qc-report.${ext}`;
}

function triggerDownload(content: string, mime: string, fileName: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function createQcPanel(root: HTMLElement, hooks: QcPanelHooks): QcPanel {
  // data-fn 锚是交互契约，勿改字符串
  root.innerHTML = `
    <section class="panel-group">
      <h3 class="panel-group-title">上传质检</h3>
      <label class="qc-drop" data-fn="qc-drop">
        <span class="qc-drop-text">拖放 .glb 到此处，或点击选择文件</span>
        <input class="qc-file-input" data-fn="qc-file-input" type="file" accept=".glb" />
      </label>
    </section>
    <section class="panel-group">
      <h3 class="panel-group-title">三档样本</h3>
      <div class="qc-samples" data-fn="qc-samples"></div>
    </section>
    <p class="panel-status" data-fn="qc-status"></p>
    <section class="panel-group">
      <h3 class="panel-group-title">质检报告</h3>
      <div class="qc-download-row">
        <button type="button" class="qc-download" data-fn="qc-download" disabled>下载 JSON</button>
        <button type="button" class="qc-download" data-fn="qc-download-md" disabled>下载 Markdown</button>
      </div>
      <div class="qc-report" data-fn="qc-report">
        <p class="qc-report-empty">尚无报告——上传文件或点样本按钮开始质检</p>
      </div>
    </section>
    <section class="panel-group">
      <h3 class="panel-group-title">红线表</h3>
      <div class="redline-table" data-fn="redline-table"></div>
    </section>`;

  const dropZoneOrNull = root.querySelector<HTMLLabelElement>('[data-fn="qc-drop"]');
  const fileInputOrNull = root.querySelector<HTMLInputElement>('[data-fn="qc-file-input"]');
  const samplesOrNull = root.querySelector<HTMLDivElement>('[data-fn="qc-samples"]');
  const statusOrNull = root.querySelector<HTMLParagraphElement>('[data-fn="qc-status"]');
  const reportOrNull = root.querySelector<HTMLDivElement>('[data-fn="qc-report"]');
  const downloadJsonOrNull = root.querySelector<HTMLButtonElement>('[data-fn="qc-download"]');
  const downloadMdOrNull = root.querySelector<HTMLButtonElement>('[data-fn="qc-download-md"]');
  const redlineTableOrNull = root.querySelector<HTMLDivElement>('[data-fn="redline-table"]');
  if (
    dropZoneOrNull === null ||
    fileInputOrNull === null ||
    samplesOrNull === null ||
    statusOrNull === null ||
    reportOrNull === null ||
    downloadJsonOrNull === null ||
    downloadMdOrNull === null ||
    redlineTableOrNull === null
  ) {
    throw new Error('面板构建失败：骨架元素缺失');
  }
  // 起别名钉死非空型供闭包使用（同 main.ts 的 #app 判空手法，不用非空断言）
  const dropZone: HTMLLabelElement = dropZoneOrNull;
  const fileInput: HTMLInputElement = fileInputOrNull;
  const samplesBox: HTMLDivElement = samplesOrNull;
  const statusField: HTMLParagraphElement = statusOrNull;
  const reportBox: HTMLDivElement = reportOrNull;
  const downloadJsonButton: HTMLButtonElement = downloadJsonOrNull;
  const downloadMdButton: HTMLButtonElement = downloadMdOrNull;
  const redlineTableBox: HTMLDivElement = redlineTableOrNull;

  // 最新报告（下载钮数据源；无报告前下载钮禁用）
  let latestReport: QcReport | null = null;

  function download(format: 'json' | 'md'): void {
    const report = latestReport;
    if (report === null) return;
    if (format === 'json') {
      triggerDownload(
        JSON.stringify(report, null, 2),
        'application/json',
        safeFileName(report.file, 'json'),
      );
    } else {
      triggerDownload(
        renderMarkdownReport(report),
        'text/markdown',
        safeFileName(report.file, 'md'),
      );
    }
  }

  downloadJsonButton.addEventListener('click', () => download('json'));
  downloadMdButton.addEventListener('click', () => download('md'));

  // 拖放：dragover 必 preventDefault 否则浏览器直接打开文件；drop 命中首个文件上报
  dropZone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropZone.classList.add('is-dragover');
  });
  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('is-dragover');
  });
  dropZone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropZone.classList.remove('is-dragover');
    const file = event.dataTransfer?.files[0];
    if (file !== undefined) {
      hooks.onFile(file);
    }
  });
  // 文件选择：同一文件重复选择也要能重触发，故消费后清空 input.value
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file !== undefined) {
      hooks.onFile(file);
    }
    fileInput.value = '';
  });

  // 样本按钮容器事件委托：容器固定、按钮集随 payload 重建，委托一处挂接
  samplesBox.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-sample-id]');
    if (button !== null) {
      hooks.onSample(button.dataset.sampleId ?? '');
    }
  });

  return {
    setStatus(message: string, isError: boolean = false): void {
      // 服务端错误消息可能带任意文本：innerHTML 内插前统一转义
      statusField.innerHTML = escapeHtml(message);
      statusField.classList.toggle('is-error', isError);
    },
    setSamples(samples: SampleRow[]): void {
      samplesBox.innerHTML = samples
        .map(
          (sample) =>
            `<button type="button" class="qc-sample-btn" data-sample-id="${escapeHtml(sample.id)}">` +
            `${escapeHtml(sample.tier)} · ${escapeHtml(sample.id)}</button>`,
        )
        .join('');
    },
    setRedlines(redlines: unknown): void {
      redlineTableBox.innerHTML = renderRedlineTable(redlines);
    },
    showReport(report: QcReport, basisRows?: readonly RedlineBasisRow[]): void {
      latestReport = report;
      reportBox.innerHTML = renderReport(report, basisRows);
      downloadJsonButton.disabled = false;
      downloadMdButton.disabled = false;
    },
    setBusy(busy: boolean): void {
      dropZone.classList.toggle('is-busy', busy);
      fileInput.disabled = busy;
      for (const button of samplesBox.querySelectorAll<HTMLButtonElement>('[data-sample-id]')) {
        button.disabled = busy;
      }
    },
  };
}
