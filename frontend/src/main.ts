import { createRenderer } from './render/rendererFactory.js';

// Task 10 阶段性挂载点：只验 rendererFactory 接缝可建（WebGL 唯一创建口）。
// 上传/质检 UI 与 assetViewer 场景接线归 Task 11——届时在此起相机/灯光/渲染循环。
const appOrNull = document.querySelector<HTMLDivElement>('#app');
if (appOrNull === null) {
  throw new Error('初始化失败：index.html 缺少 #app 挂载点');
}
const app: HTMLDivElement = appOrNull;

const canvas = document.createElement('canvas');
canvas.className = 'qc-viewport';
app.appendChild(canvas);
const renderer = createRenderer(canvas);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);
