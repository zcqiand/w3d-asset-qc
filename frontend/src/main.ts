import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createRenderer } from './render/rendererFactory.js';
import { QcError, fetchRedlines, fetchSamples, postQcFile, postQcSample } from './api/qcClient.js';
import type { QcReport, SampleRow } from './api/qcClient.js';
import { loadGlbPreview } from './scene/assetViewer.js';
import type { PreviewRig } from './scene/assetViewer.js';
import { createQcPanel } from './ui/qcPanel.js';
import type { QcPanel } from './ui/qcPanel.js';
import { createGenerationGuard } from './ui/qcGuard.js';
import { basisRowsFromRedlines, verdictLabel } from './ui/reportView.js';

// ---- 挂载点（显式判空，不用非空断言；起别名钉死非空型供函数体使用）----
const appOrNull = document.querySelector<HTMLDivElement>('#app');
if (appOrNull === null) {
  throw new Error('初始化失败：index.html 缺少 #app 挂载点');
}
const app: HTMLDivElement = appOrNull;
const panelRootOrNull = document.querySelector<HTMLDivElement>('#panel');
if (panelRootOrNull === null) {
  throw new Error('初始化失败：index.html 缺少 #panel 面板容器');
}
const panelRoot: HTMLDivElement = panelRootOrNull;

// ---- 重入状态：失败重试会整场重建，先回收上一场的渲染资源与循环 ----
let activeRenderer: THREE.WebGLRenderer | null = null;
let activeScene: THREE.Scene | null = null;
let activeCamera: THREE.PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;
let frameHandle = 0;
let onResize: (() => void) | null = null;
let activeRig: PreviewRig | null = null; // GLB 预览装载产物——替换/卸载必须 dispose（assetViewer 契约）
let starting = false; // boot 世代守卫：启动流在途（fetch 样本/红线表）时重复触发直接忽略

function teardownPreviousView(): void {
  if (frameHandle !== 0) {
    cancelAnimationFrame(frameHandle);
    frameHandle = 0;
  }
  if (onResize !== null) {
    window.removeEventListener('resize', onResize);
    onResize = null;
  }
  if (controls !== null) {
    controls.dispose();
    controls = null;
  }
  if (activeRenderer !== null) {
    activeRenderer.dispose();
    activeRenderer.forceContextLoss(); // 整场丢弃：显式释放 WebGL 上下文防句柄累积
    activeRenderer = null;
  }
  disposePreviewRig();
  activeScene = null;
  activeCamera = null;
}

/** 预览释放责任收口（assetViewer 契约：调用方在替换/卸载时必须 dispose）。 */
function disposePreviewRig(): void {
  if (activeRig !== null) {
    activeRig.dispose();
    activeRig = null;
  }
}

function fatalMessage(err: unknown): string {
  if (err instanceof QcError) {
    // 5xx（含 vite proxy 断链 502）与 NETWORK 同话术：服务侧问题
    const serviceDown = err.code === 'NETWORK' || /^HTTP_5\d\d$/.test(err.code);
    if (serviceDown) return '服务暂不可用，请稍后重试';
    if (err.code === 'NOT_A_GLB') return '仅支持 GLB（glTF 二进制）文件';
    return err.message;
  }
  return '加载失败，请检查网络后重试';
}

/** 全页错误态：启动流（红线表/样本拉取、视图装配）失败时整页降级，「重试」重新走完整启动流。 */
function showFatalError(message: string): void {
  teardownPreviousView();
  app.innerHTML = '';
  panelRoot.innerHTML = ''; // 旧面板事件随旧场一并丢弃，重试后重建
  const overlay = document.createElement('div');
  overlay.className = 'fatal-error';
  const text = document.createElement('p');
  text.className = 'fatal-error-text';
  text.textContent = message;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'fatal-error-retry';
  retry.textContent = '重试';
  retry.addEventListener('click', () => {
    void start().catch(logFatal);
  });
  overlay.append(text, retry);
  app.appendChild(overlay);
}

async function start(): Promise<void> {
  if (starting) return; // 上一场启动流仍在挂起：本次点击忽略（boot 世代守卫）
  starting = true;
  try {
    await bootOnce();
  } finally {
    starting = false;
  }
}

/** 预览占位/失败提示（app 视口内的浮层文案；空文案=隐藏）。 */
function showPreviewPlaceholder(message: string): void {
  const existing = app.querySelector<HTMLDivElement>('.qc-preview-placeholder');
  if (message === '') {
    existing?.remove();
    return;
  }
  if (existing !== null) {
    existing.textContent = message;
    return;
  }
  const note = document.createElement('div');
  note.className = 'qc-preview-placeholder';
  note.textContent = message;
  app.appendChild(note);
}

/** 预览取景：装载产物包围盒定目标点，相机斜上方俯瞰（案例二 ch7 同法）。 */
function framePreviewCamera(root: THREE.Object3D): void {
  const camera = activeCamera;
  const orbit = controls;
  if (camera === null || orbit === null) return;
  const bbox = new THREE.Box3().setFromObject(root);
  const center = bbox.getCenter(new THREE.Vector3());
  const size = bbox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.001); // 空包围盒退化不除零
  const distance = maxDim * 1.4;
  camera.position.set(
    center.x + distance * 0.55,
    center.y + distance * 0.6,
    center.z + distance * 0.75,
  );
  orbit.target.copy(center);
  orbit.maxDistance = distance * 4;
  orbit.minDistance = distance * 0.3;
  orbit.update();
}

async function bootOnce(): Promise<void> {
  teardownPreviousView();
  app.innerHTML = '';

  // ---- 拉红线表 + 样本清单：失败即全页错误态（唯一数据源，不落本地兜底形状）----
  let redlines: unknown;
  let samples: SampleRow[];
  try {
    [redlines, samples] = await Promise.all([fetchRedlines(), fetchSamples()]);
  } catch (err) {
    showFatalError(fatalMessage(err));
    return;
  }
  if (samples.length === 0) {
    showFatalError('服务未返回任何样本');
    return;
  }

  // ---- 视图装配：createRenderer（WebGL 被禁等）任何异常都不许静默白屏，
  //      全部收口到全页错误态（showFatalError 自带 teardown 回收半建好的场景）----
  try {
    mountView();
  } catch (err) {
    showFatalError(fatalMessage(err));
    return;
  }

  // ---- 面板就位：独立容器（#panel），整场重建（app.innerHTML = ''）不清掉它 ----
  panelRoot.innerHTML = '';
  const panel: QcPanel = createQcPanel(panelRoot, {
    onSample: (sampleId) => void runQc({ kind: 'sample', sampleId }),
    onFile: (file) => void runQc({ kind: 'file', file }),
  });
  panel.setSamples(samples);
  panel.setRedlines(redlines);
  const basisRows = basisRowsFromRedlines(redlines); // 报告规则区逐项附依据

  // ---- 双击防重三层护法（案例二 regenGuard 同款）：① 世代序号丢弃晚到旧响应 →
  //      ② AbortController 掐在途 → ③ setBusy 禁用触发面兜底。判定只看序号不看
  //      错误类型（qcClient 把 abort 归一成 QcError('NETWORK')，错误层不可区分）----
  const generation = createGenerationGuard();
  let inflight: AbortController | null = null;
  // 经闭包转接 abort：闭包内 inflight 取声明联合型，不吃 bootOnce 主流程的
  // null 收窄（`inflight?.abort()` 直写在主流程会被收窄成 never，tsc 拒编译）
  function abortInflight(): void {
    inflight?.abort();
  }

  type QcRequest = { kind: 'sample'; sampleId: string } | { kind: 'file'; file: File };

  async function runQc(request: QcRequest): Promise<void> {
    const myId = generation.begin(); // 作废先前世代（含它们晚到的响应）
    abortInflight();
    const controller = new AbortController();
    inflight = controller;

    panel.setBusy(true);
    panel.setStatus('质检中…');
    try {
      const report =
        request.kind === 'file'
          ? await postQcFile(request.file, { signal: controller.signal })
          : await postQcSample(request.sampleId, { signal: controller.signal });
      if (!generation.isCurrent(myId)) return; // 旧响应：静默丢弃，不写状态不重建
      inflight = null;
      panel.setBusy(false);
      await applyReport(report, request);
    } catch (err) {
      if (!generation.isCurrent(myId)) return; // 被自己 abort/被更新世代作废：禁 catch 判定
      inflight = null;
      panel.setBusy(false);
      panel.setStatus(fatalMessage(err), true);
    }
  }

  /**
   * 报告落盘 + 三维预览。预览挂载走自己的世代号：预览装载在途时用户再触发
   * 质检，晚到的旧预览按序号 dispose 丢弃，绝不挂进新场（不释放会累积 GPU 资源）。
   * 样本通道：样本字节在后端（无文件下载端点），无预览可挂——清旧预览出占位说明。
   */
  async function applyReport(report: QcReport, request: QcRequest): Promise<void> {
    panel.showReport(report, basisRows);
    disposePreviewRig();

    if (request.kind !== 'file') {
      showPreviewPlaceholder('样本质检无三维预览——上传 .glb 文件可查看三维预览');
      panel.setStatus(`已出报告 · ${report.file} · ${verdictLabel(report.fileVerdict)}`);
      return;
    }

    showPreviewPlaceholder('');
    const previewId = generation.begin();
    try {
      const arrayBuffer = await request.file.arrayBuffer();
      const scene = activeScene;
      if (scene === null) throw new Error('视图未就绪');
      const rig = await loadGlbPreview(scene, arrayBuffer);
      if (!generation.isCurrent(previewId)) {
        rig.dispose(); // 旧预览晚到：释放后丢弃，不挂场
        return;
      }
      disposePreviewRig(); // 竞态兜底（applyReport 开头已清，此处防未来改动引入漏点）
      activeRig = rig;
      framePreviewCamera(rig.root);
      panel.setStatus(`已出报告 · 预览就绪 · ${report.file} · ${verdictLabel(report.fileVerdict)}`);
    } catch (err) {
      if (!generation.isCurrent(previewId)) return; // 被更新世代作废：错误态归在途请求管
      const message = err instanceof Error ? err.message : String(err);
      showPreviewPlaceholder(`三维预览失败：${message}`);
      // 预览失败不掩盖报告本身：状态行标错但报告已落盘可下载
      panel.setStatus(`已出报告 · 预览失败 · ${report.file}`, true);
    }
  }
}

function mountView(): void {
  // ---- 渲染器（唯一创建口：rendererFactory 接缝，WebGPU 双轨回填只动那一个文件）----
  const canvas = document.createElement('canvas');
  canvas.className = 'qc-viewport';
  app.appendChild(canvas);
  const renderer = createRenderer(canvas); // WebGL-less 环境此处 throw → bootOnce 收口全页错误态
  activeRenderer = renderer;
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(window.devicePixelRatio);

  // ---- 场景与相机 ----
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#14141f');
  activeScene = scene;

  const camera = new THREE.PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    0.1,
    200,
  );
  camera.position.set(1.6, 1.3, 1.9); // 默认取景（预览装载后按包围盒重取景）
  camera.lookAt(0, 0, 0);
  activeCamera = camera;

  // ---- 灯光：环境光打底 + 主平行光 + 冷色补光，资产轮廓与材质立得起来 ----
  scene.add(new THREE.AmbientLight('#ffffff', 0.55));
  const keyLight = new THREE.DirectionalLight('#fff4e6', 1.4);
  keyLight.position.set(4, 6, 3);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight('#a8c4ff', 0.35);
  fillLight.position.set(-4, 3, -3);
  scene.add(fillLight);

  // ---- OrbitControls：左键旋转 / 右键平移 / 滚轮缩放，阻尼让手感不生硬 ----
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  orbit.update();
  controls = orbit;

  // ---- resize 回路（重入时先摘旧监听）----
  onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);

  // ---- requestAnimationFrame 渲染循环：damping 需要每帧 controls.update ----
  function tick(): void {
    orbit.update();
    renderer.render(scene, camera);
    frameHandle = requestAnimationFrame(tick);
  }
  frameHandle = requestAnimationFrame(tick);
}

/** start() 理论上不再 reject（bootOnce 已全程收口）；此处兜底防未处理 rejection。 */
function logFatal(err: unknown): void {
  console.error('start() 异常：', err);
}

void start().catch(logFatal);
