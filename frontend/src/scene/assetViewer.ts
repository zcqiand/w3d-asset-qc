import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * GLB 预览视图——质检台上传后的三维预览（书四 ch27 案例）。
 *
 * GLTFLoader.parse 直接吃 ArrayBuffer（上传文件已是内存字节，不走网络再取），
 * 解析产物居中缩放后挂入 scene。WebGL 场景不写 jsdom 假测试（仓铁律）——
 * 本文件验收 = `tsc && vite build` 编译通过。
 */

/** 预览装载产物：root 已挂入 scene（居中缩放完毕），调用方拥有释放责任。 */
export interface PreviewRig {
  /** 预览根节点（Group 包一层的原始 gltf.scene）——相机取景/交互以此为准 */
  readonly root: THREE.Object3D;
  /** 释放本 rig：移出父节点 + 释放 loader 产出的 geometry/material/texture */
  dispose(): void;
}

/**
 * dispose 责任契约：调用方（main/ui 接线方）在**替换预览或卸载页面**时必须调用
 * dispose()——每次上传都装载一份新 GLB，不释放会随上传次数累积 GPU 资源（显存
 * /纹理/缓冲句柄泄漏）。释放范围 = loader 产出的 geometry、material 及材质携带的
 * 全部 texture；scene 与 renderer 不归本函数管（页面级资源，调用方生命周期）。
 */
function disposePreview(root: THREE.Object3D): void {
  root.removeFromParent();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry !== undefined) {
      mesh.geometry.dispose();
    }
    const material = mesh.material;
    const materials = Array.isArray(material) ? material : material !== undefined ? [material] : [];
    for (const mat of materials) {
      // 材质键值里凡带 isTexture 标记的一律释放（map/normalMap/roughnessMap/…全族），
      // 不逐键枚举——GLTF 材质纹理槽位随扩展增长，枚举法会漏新槽位
      for (const value of Object.values(mat)) {
        if ((value as THREE.Texture).isTexture === true) {
          (value as THREE.Texture).dispose();
        }
      }
      mat.dispose();
    }
  });
}

/**
 * 装载 GLB 预览：parse 内存字节 → 居中（包围盒中心移到原点）缩放（最长边归一 1）
 * → 挂入 scene → 回 PreviewRig。GLTFLoader.parse 是回调式异步接口，同步签名承载
 * 不了产物，故本函数返回 Promise——resolve 值即 PreviewRig；解析失败（非 GLB/
 * 结构损坏）reject Error（HTTP 语义归后端 /api/qc，预览失败不抛 QcError）。
 */
export function loadGlbPreview(scene: THREE.Scene, arrayBuffer: ArrayBuffer): Promise<PreviewRig> {
  return new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.parse(
      arrayBuffer,
      '',
      (gltf) => {
        const model = gltf.scene;
        // 居中缩放：预览取景与资产原始尺寸解耦——任何模型进台都占同一视觉体量
        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);
        const scale = maxDim > 0 ? 1 / maxDim : 1;
        model.scale.setScalar(scale);
        model.position.copy(center).multiplyScalar(-scale);
        // Group 包一层：rig.root 永远是干净挂点，缩放/位移不污染 gltf.scene 原始变换
        const group = new THREE.Group();
        group.add(model);
        scene.add(group);
        resolve({ root: group, dispose: () => disposePreview(group) });
      },
      (err) => {
        const message = err instanceof ErrorEvent ? err.message : String(err);
        reject(new Error(`GLB 预览解析失败：${message}`));
      },
    );
  });
}
