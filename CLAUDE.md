# w3d-asset-qc — CLAUDE.md

xr-know-023 书配套案例仓（书三 agent 家族形状：不受 suite 门禁，无 `.harness`）。
AI 资产质检流水线：资产上传 → AI 质检 → 质检报告（骨架期，域细则随任务批次落地）。

## 铁律

- **版本锁定**：`three@0.187.0` / `typescript@7.0.2` / `vite@8.4.1` / `fastify@5.12.8` /
  `@fastify/multipart@10.1.9` 精确三段、无 `^`/`~`；其余依赖安装后钉精确版；
  `version-lock.json` 为仓内版本真源，改版与 package.json 同 commit；`package-lock.json` 随仓提交
- **npm 一律 `--registry=https://registry.npmmirror.com`**（仓 `.npmrc` 已钉死）
- **`APP_PORT` fail-fast 必填禁兜底**：缺失必须 throw，禁默认端口静默兜底
- **TDD**：API 逻辑 vitest 先红后绿；WebGL 场景不写 jsdom 假测试，前端 vitest 只测纯逻辑
- **前端不加 React/Vue**；前端验收 = `npm run build`（tsc strict + vite）+ vitest + 上线验收清单
- **零伪代码**：无 `TODO`/`pass`/`...` 占位
- **git**：分支 `main`；commit 尾注 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；
  禁 `git add -A`；tag 规约 `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`；禁 `git push --tags`
- **过程件进 `_work/`**（整目录 .gitignore）；正式区同名正式件有且仅有一个
- **容器 tsx 直跑 TS**（禁 tsc emit）
- 端口：prod web 5316 / api 5416；dev vite 5809 / api 8809；域名 `wqc.xiangru.uk`

## 探活契约

`GET /api/health` → `{"ok":true,"mode":"asset-qc"}`（mode 值本轮为占位字面量，路由任务落真值时同批钉住）；
web `/` 200。
