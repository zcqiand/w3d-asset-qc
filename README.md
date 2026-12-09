# w3d-asset-qc AI 资产质检流水线

简体中文 | [繁體中文](README.zh-TW.md) | [English](README.en.md) | [日本語](README.ja.md)

xr-know-023 书配套案例仓（书四 ch27）：AI 资产质检工作台——资产上传 → 双引擎质检 → 质检报告。
前端 vanilla TS + Vite + Three.js（书 ch1 模板底座，GLTFLoader 预览），后端 Node 22 + Fastify
（规则引擎 + LLM 缺陷归类检测器，轻 API）。

## 值表

- 前端：dev vite 5809 / prod web 5316，`https://wqc.xiangru.uk`
- 后端：dev api 8809 / prod api 5416（`APP_PORT` 环境变量，fail-fast 必填）
- dev 代理：vite `server.proxy` 把 `/api` 转发到 `http://127.0.0.1:8809`，前端只写同源相对路径

## 目录

```text
frontend/   vanilla TS + three 场景（ch1 模板底座）+ GLTFLoader 预览 + 质检面板
backend/    Fastify API（GLB 解析/几何读数 + 规则引擎 + LLM 缺陷归类 + 三档样本生成器，
            数据驱动 backend/data/redlines.json 红线表 + samples.json 样本清单）
```

## 双引擎（ch11 表 11-1 权威口径）

- **规则引擎（阻断权）**：四项红线——面数 / 命名 / 贴图尺寸 / 材质完整性。
  阈值、正则、裁决词、单位全部出自 `backend/data/redlines.json`（唯一数值权威，引擎零内嵌数值），
  逐项出 RuleItem，`fileVerdict` = 四项最劣（pass < warn < block）。**入库阻断只由本引擎决定。**
- **AI 引擎（提示级）**：几何读数（面数 / 边界边 / 非流形边 / 贴图数）由 `glb/geometry.ts`
  确定性计算，LLM 只做缺陷归类与修复建议（OpenAI 兼容 `/chat/completions`，
  缺陷谱四类封闭：破面 / 非流形 / 面数超标 / 贴图缺失）。
  无 key / 缺 baseUrl / 缺 model / 网络 / 坏 JSON 一律 fail-soft 降级
  （`available:false` + `unavailabilityReason`，读数保留）——**AI 结论仅供参考，不阻断入库**。

## 三档样本（`backend/src/samples/generate.ts` 确定性生成，内存不落盘）

| 样本 | 档位 | 构成 | 预期判级 |
| --- | --- | --- | --- |
| `prop-crate-a` | 合格档 | 索引立方体 12 面 / 1024² 贴图，全合规 | pass |
| `prop-statue-b` | 踩线档 | 132² 网格 34848=132²×2 面（>30000 warn 线）/ 1536² 非幂贴图 | warn×2（面数 + 贴图尺寸） |
| `prop-ruin-c` | 违规件 | 200² 网格 80000 + 12 三角补片叠边（非流形）共 80012 面 / 4096² 贴图 / 恰 5 处命名违例 / 1 图元无材质 | block |

无随机源（顶点扰动固定算式 `(序号 % 7) × 0.01`），同入参两次生成字节级相等（测试双拍在案）。

## API（错误形状家族统一 `{error:{code,message}}`）

| 端点 | 说明 |
| --- | --- |
| `GET /api/health` | `{"ok":true,"mode":"asset-qc"}`（家族探活契约） |
| `GET /api/redlines` | 红线表全文（含 source/basis 逐字保真） |
| `GET /api/samples` | 三档样本清单（id/tier/expectedTriangles/expectedTexture） |
| `POST /api/qc-sample` | body `{sampleId}` → 样本质检报告 QcReport |
| `POST /api/qc` | multipart `file` 字段（.glb，64MB 上限）→ 上传质检报告 |

非法 GLB（`NOT_A_GLB` / `GLB_MALFORMED`）与超限（413 一律归一 400）均返回 400 错误形状。

## 常用命令

```bash
# 前端（frontend/）
npm run dev        # vite dev server，端口 5809
npm run build      # tsc && vite build
npm test           # vitest run（只测纯逻辑，WebGL 场景不写假测试）
# npx 形状等价（npm 11 起须 -- 分隔）：
npx --no -- vitest run

# 后端（backend/）
npm run typecheck  # tsc --noEmit
npm test           # vitest run（等价 npx --no -- vitest run）

# dev 双起（后端 api 8809 + 前端 vite 5809，两个终端各一）
# 后端起服（APP_PORT 必填，fail-fast 禁兜底）——PowerShell：
$env:APP_PORT='8809'; npm run dev   # tsx watch src/server.ts
# bash：
APP_PORT=8809 npm run dev
# 前端（frontend/）：
npm run dev
```

## 探活命令

```bash
# dev（api 8809 起后）
curl http://127.0.0.1:8809/api/health
# → {"ok":true,"mode":"asset-qc"}

# prod（tag push 上线后）
curl https://wqc.xiangru.uk/api/health
# → {"ok":true,"mode":"asset-qc"}；web 探活 = https://wqc.xiangru.uk/ 返回 200
```

## 部署（prod：tag push → 双容器）

- 部署五件套：`backend/Dockerfile`、`frontend/Dockerfile`、`.github/workflows/ci.yml`、
  `deploy/w3d-asset-qc.sh`、`deploy/nginx-vps.conf.example`
- tag push（规约 `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`，禁 `git push --tags`）→ CI build & push 双镜像
  `w3d-asset-qc-api` / `w3d-asset-qc-web` → VPS 拉起容器 → 探活各 120s
- prod 形态：web 静态容器（容器内 :80 → host 5316）+ api 容器（tsx 直跑 TS，`APP_PORT`=5416，
  host 单层），nginx vhost `wqc.xiangru.uk` 一域双 upstream（`/` → web，`/api/` → api，
  `/api/` 配 `client_max_body_size 64m`——nginx 默认 1m 会 413）
- env-file 五键（deploy 脚本自举/补键）：`APP_PORT=5416` + LLM 四键
  `LLM_MODE` / `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`——LLM 键 optional，
  空/缺不 fail（AI 缺陷归类降级），不兜底假值
- GitHub Secrets 六件：`DOCKER_USERNAME` / `DOCKER_PASSWORD` / `VPS_HOST` / `VPS_USER` /
  `VPS_SSH_KEY` / `LLM_API_KEY`（家族五件同源 + LLM_API_KEY，可选——不配则降级部署照常绿）

### Secrets 灌法（`gh secret set` 纪律）

```bash
# 单行值：直接传参
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc "<实际key>"

# multiline 值：stdin 文件形式（省略 --body），用后即删
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc < llm-key.txt && rm llm-key.txt
```

**禁 `gh secret set KEY --body=-`**——`-` 是字面值非 stdin，secret 会被灌成单字符 `-`
（2026-12-03 print 首航实锤）；multiline 一律走上面的 stdin 文件形式。

## 上线验收清单（联调，dev api 8809 + vite 5809 同起）

1. 三档样本逐档判级：样本区点 `prop-crate-a` / `prop-statue-b` / `prop-ruin-c`，
   报告区 fileVerdict 依次 pass / warn（面数 + 贴图尺寸两警告）/ block（四项红线全触发）。
2. 上传真实 GLB：拖放或文件选择上传一枚真 .glb，预览视图装载渲染（OrbitControls 可转），
   报告按红线表真实读数出判级；上传非 GLB 文件报 400 错误形状，页面不挂。
3. 报告下载：「下载 JSON」「下载 Markdown」两钮出可读报告文件（判级 / 规则逐项 / AI 段齐全）。
4. 无 key 降级态：后端不配 `LLM_API_KEY` 起服，AI 段显 `available:false` +
   「未配置 LLM_API_KEY」，几何读数保留，规则判级不受影响。
5. 红线表：页面红线区渲染 `backend/data/redlines.json` 四项全文（阈值 / 裁决词 / 依据），
   与数据文件逐字一致。
6. 预览交互：样本切换与拖放上传都替换预览场景，旧场景资源正确释放；
   连点只发最后一次请求（世代序号守卫，晚到旧响应静默丢弃）。

## 书稿回写口径

书稿 ch27 称样本资产「由随书脚本无头生成，过程确定性」——本仓 `backend/src/samples/generate.ts`
即该脚本的案例仓先行版：零三方依赖手写 GLB writer，三档样本全固定算式生成、内存不落盘，
同入参双拍字节级相等（回归测试在案）。书稿付印前如脚本形态调整，以本仓实现为准回写。

## 纪律

确定性硬契约（样本生成禁 `Math.random()`/`Date.now()`，双拍字节级相等）、
规则引擎数值权威唯一归 `redlines.json`（引擎零内嵌数值）、AI 面 fail-soft 降级不阻断、
版本锁定（`version-lock.json` 为仓内真源，精确三段无 `^`/`~`）、npm 一律 npmmirror、
`APP_PORT` fail-fast 禁兜底、TDD、零伪代码——全量铁律见 `CLAUDE.md`。
