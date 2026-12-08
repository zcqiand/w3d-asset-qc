# w3d-asset-qc AI 资产质检流水线

xr-know-023 书配套案例仓（书四 ch27）：AI 资产质检流水线。
前端 vanilla TS + Vite + Three.js（书 ch1 模板底座），后端 Node 22 + Fastify（轻 API）。
**本文档为骨架占位，Task 13 收口成稿。**

## 值表

- 前端：dev vite 5809 / prod web 5316，`https://wqc.xiangru.uk`
- 后端：dev api 8809 / prod api 5416（`APP_PORT` 环境变量，fail-fast 必填）
- dev 代理：vite `server.proxy` 把 `/api` 转发到 `http://127.0.0.1:8809`，前端只写同源相对路径

## 目录

```text
frontend/   vanilla TS + three 场景（ch1 模板底座）
backend/    Fastify API（轻 API 壳，路由随任务批次挂载）
```

## 常用命令

```bash
# 前端（frontend/）
npm run dev        # vite dev server，端口 5809
npm run build      # tsc && vite build
npm test           # vitest run（只测纯逻辑，WebGL 场景不写假测试）

# 后端（backend/）
npm run typecheck  # tsc --noEmit
npm test           # vitest run

# 后端起服（APP_PORT 必填，fail-fast 禁兜底——dev api 8809）
# PowerShell：
$env:APP_PORT='8809'; npm run dev   # tsx watch src/server.ts
# bash：
APP_PORT=8809 npm run dev
```

## 纪律

版本锁定（`version-lock.json` 为仓内真源，精确三段无 `^`/`~`）、npm 一律 npmmirror、
`APP_PORT` fail-fast 禁兜底、TDD、零伪代码——全量铁律见 `CLAUDE.md`。
