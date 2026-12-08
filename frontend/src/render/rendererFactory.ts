import * as THREE from 'three';

/**
 * 渲染器工厂接缝——全仓唯一创建 renderer 的入口。
 *
 * WebGPU 双轨回填点（书三 ch22）：届时只动本文件——在此新增
 * `createWebGPURenderer(canvas)` 并按能力检测分流返回，调用方
 * （main.ts 等）拿到的是统一渲染接口，零改动迁移。
 * 因此本文件之外禁止出现 `new THREE.WebGLRenderer(...)`。
 */
export function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  // sRGB 输出：材质里写的十六进制色即所见色，不经过渲染器二次伽马偏移
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  return renderer;
}
