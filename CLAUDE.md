# CLAUDE.md — w3d-asset-qc

xr-know-023 书配套案例仓（书三 agent 家族形状：不受 suite 门禁，无 `.harness`）。
AI 资产质检流水线：资产上传 → 双引擎质检（规则引擎 + AI 引擎）→ 质检报告。

## 铁律

- **版本锁定**：`three@0.187.0` / `typescript@7.0.2` / `vite@8.4.1` / `fastify@5.12.8` /
  `@fastify/multipart@10.1.9` 精确三段、无 `^`/`~`；其余依赖安装后钉精确版；
  `version-lock.json` 为仓内版本真源，改版与 package.json 同 commit；`package-lock.json` 随仓提交
- **npm 一律 `--registry=https://registry.npmmirror.com`**（仓 `.npmrc` 已钉死）
- **`APP_PORT` fail-fast 必填禁兜底**：缺失必须 throw，禁默认端口静默兜底；
  LLM 四键（`LLM_MODE`/`LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL`）可缺席——
  缺 `LLM_API_KEY` 时 AI 建议层降级不炸（detector fail-soft）
- **红线值唯一权威 = ch11 表 11-1，禁二次定义**：全部阈值/正则/裁决词出自
  `backend/data/redlines.json`（每项带 `basis` 取值依据字段）；规则引擎只消费数值、
  不内嵌数值；表外 id fail-fast
- **门禁与红线分立**：AI 结论只提示不阻断（`aiEngine.available`/`unavailabilityReason`
  承载降级态）；`fileVerdict` 只由规则引擎四项最劣决定（pass < warn < block）
- **零依赖 GLB 解析**（ch11 asset-check 同法）：容器 JSON chunk 读声明性数据，
  贴图尺寸读 PNG/JPEG 文件头；禁引三方 GLB 库
- **确定性硬契约**：质检报告除 `advice`（LLM 文本）外同输入必同输出（深等钉）；
  样本生成器产物 `Buffer.equals` 双拍钉；禁 `Math.random()`/`Date.now()` 进判定链路
- **API 契约形状由深等（deep-equal）测试钉住**：Fastify 5 的 response schema 只做序列化
  不做校验（多余键静默放行不 400）——契约漂移的护栏是 routes-*.test.ts 的深等断言，勿只信 schema
- **TDD**：API 逻辑 vitest 先红后绿；WebGL 场景不写 jsdom 假测试，前端 vitest 只测纯逻辑
- **前端不加 React/Vue**；渲染器创建收进唯一工厂接缝 `frontend/src/render/rendererFactory.ts`；
  前端验收 = `npm run build`（tsc strict + vite）+ vitest + 上线验收清单
- **零伪代码**：无 `TODO`/`pass`/`...` 占位
- **git**：分支 `main`；conventional commit + 尾注 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；
  禁 `git add -A`；tag 规约 `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`；禁 `git push --tags`
- **过程件进 `_work/`**（整目录 .gitignore）；正式区同名正式件有且仅有一个
- **容器 tsx 直跑 TS**（禁 tsc emit）：`server.ts` 从 `import.meta.url` 推 `backend/data/`
  数据路径，rootDir 折叠到 dist 会把数据解析到 `backend/dist/data` 落空
- 端口：prod web 5316 / api 5416；dev vite 5809 / api 8809；域名 `wqc.xiangru.uk`
- **WebGPU 接缝债务注记**：渲染器创建已收进单一工厂接缝 `frontend/src/render/rendererFactory.ts`
  （全仓唯一 `new THREE.WebGLRenderer` 处）；ch22 WebGPU 双轨回填只动该文件

## 探活契约

`GET /api/health` → `{"ok":true,"mode":"asset-qc"}`；web `/` 200。
