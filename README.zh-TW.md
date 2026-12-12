# w3d-asset-qc AI 資產質檢流水線

[English](README.md) | [简体中文](README.zh-CN.md) | 繁體中文 | [日本語](README.ja.md)

xr-know-023 書配套案例倉（書四 ch27）：AI 資產質檢工作臺——資產上傳 → 雙引擎質檢 → 質檢報告。
前端 vanilla TS + Vite + Three.js（書 ch1 模板底座，GLTFLoader 預覽），後端 Node 22 + Fastify
（規則引擎 + LLM 缺陷歸類檢測器，輕 API）。

## 值表

- 前端：dev vite 5809 / prod web 5316，`https://wqc.xiangru.uk`
- 後端：dev api 8809 / prod api 5416（`APP_PORT` 環境變數，fail-fast 必填）
- dev 代理：vite `server.proxy` 把 `/api` 轉發到 `http://127.0.0.1:8809`，前端只寫同源相對路徑

## 目錄

```text
frontend/   vanilla TS + three 场景（ch1 模板底座）+ GLTFLoader 预览 + 质检面板
backend/    Fastify API（GLB 解析/几何读数 + 规则引擎 + LLM 缺陷归类 + 三档样本生成器，
            数据驱动 backend/data/redlines.json 红线表 + samples.json 样本清单）
```

## 雙引擎（ch11 表 11-1 權威口徑）

- **規則引擎（阻斷權）**：四項紅線——面數 / 命名 / 貼圖尺寸 / 材質完整性。
  閾值、正則、裁決詞、單位全部出自 `backend/data/redlines.json`（唯一數值權威，引擎零內嵌數值），
  逐項出 RuleItem，`fileVerdict` = 四項最劣（pass < warn < block）。**入庫阻斷只由本引擎決定。**
- **AI 引擎（提示級）**：幾何讀數（面數 / 邊界邊 / 非流形邊 / 貼圖數）由 `glb/geometry.ts`
  確定性計算，LLM 只做缺陷歸類與修復建議（OpenAI 相容 `/chat/completions`，
  缺陷譜四類封閉：破面 / 非流形 / 面數超標 / 貼圖缺失）。
  無 key / 缺 baseUrl / 缺 model / 網路 / 壞 JSON 一律 fail-soft 降級
  （`available:false` + `unavailabilityReason`，讀數保留）——**AI 結論僅供參考，不阻斷入庫**。

## 三檔樣本（`backend/src/samples/generate.ts` 確定性生成，記憶體不落盤）

| 樣本 | 檔位 | 構成 | 預期判級 |
| --- | --- | --- | --- |
| `prop-crate-a` | 合格檔 | 索引立方體 12 面 / 1024² 貼圖，全合規 | pass |
| `prop-statue-b` | 踩線檔 | 132² 網格 34848=132²×2 面（>30000 warn 線）/ 1536² 非冪貼圖 | warn×2（面數 + 貼圖尺寸） |
| `prop-ruin-c` | 違規件 | 200² 網格 80000 + 12 三角補片疊邊（非流形）共 80012 面 / 4096² 貼圖 / 恰 5 處命名違例 / 1 圖元無材質 | block |

無隨機源（頂點擾動固定算式 `(序号 % 7) × 0.01`），同入參兩次生成位元組級相等（測試雙拍在案）。

## API（錯誤形狀家族統一 `{error:{code,message}}`）

| 端點 | 說明 |
| --- | --- |
| `GET /api/health` | `{"ok":true,"mode":"asset-qc"}`（家族探活契約） |
| `GET /api/redlines` | 紅線表全文（含 source/basis 逐字保真） |
| `GET /api/samples` | 三檔樣本清單（id/tier/expectedTriangles/expectedTexture） |
| `POST /api/qc-sample` | body `{sampleId}` → 樣本質檢報告 QcReport |
| `POST /api/qc` | multipart `file` 欄位（.glb，64MB 上限）→ 上傳質檢報告 |

非法 GLB（`NOT_A_GLB` / `GLB_MALFORMED`）與超限（413 一律歸一 400）均返回 400 錯誤形狀。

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

## 部署（prod：tag push → 雙容器）

- 部署五件套：`backend/Dockerfile`、`frontend/Dockerfile`、`.github/workflows/ci.yml`、
  `deploy/w3d-asset-qc.sh`、`deploy/nginx-vps.conf.example`
- tag push（規約 `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`，禁 `git push --tags`）→ CI build & push 雙映象
  `w3d-asset-qc-api` / `w3d-asset-qc-web` → VPS 拉起容器 → 探活各 120s
- prod 形態：web 靜態容器（容器內 :80 → host 5316）+ api 容器（tsx 直跑 TS，`APP_PORT`=5416，
  host 單層），nginx vhost `wqc.xiangru.uk` 一域雙 upstream（`/` → web，`/api/` → api，
  `/api/` 配 `client_max_body_size 64m`——nginx 預設 1m 會 413）
- env-file 五鍵（deploy 指令碼自舉/補鍵）：`APP_PORT=5416` + LLM 四鍵
  `LLM_MODE` / `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`——LLM 鍵 optional，
  空/缺不 fail（AI 缺陷歸類降級），不兜底假值
- GitHub Secrets 六件：`DOCKER_USERNAME` / `DOCKER_PASSWORD` / `VPS_HOST` / `VPS_USER` /
  `VPS_SSH_KEY` / `LLM_API_KEY`（家族五件同源 + LLM_API_KEY，可選——不配則降級部署照常綠）

### Secrets 灌法（`gh secret set` 紀律）

```bash
# 单行值：直接传参
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc "<实际key>"

# multiline 值：stdin 文件形式（省略 --body），用后即删
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc < llm-key.txt && rm llm-key.txt
```

**禁 `gh secret set KEY --body=-`**——`-` 是字面值非 stdin，secret 會被灌成單字元 `-`
（2026-12-03 print 首航實錘）；multiline 一律走上面的 stdin 檔案形式。

## 上線驗收清單（聯調，dev api 8809 + vite 5809 同起）

1. 三檔樣本逐檔判級：樣本區點 `prop-crate-a` / `prop-statue-b` / `prop-ruin-c`，
   報告區 fileVerdict 依次 pass / warn（面數 + 貼圖尺寸兩警告）/ block（四項紅線全觸發）。
2. 上傳真實 GLB：拖放或檔案選擇上傳一枚真 .glb，預覽檢視裝載渲染（OrbitControls 可轉），
   報告按紅線表真實讀數出判級；上傳非 GLB 檔案報 400 錯誤形狀，頁面不掛。
3. 報告下載：「下載 JSON」「下載 Markdown」兩鈕出可讀報告檔案（判級 / 規則逐項 / AI 段齊全）。
4. 無 key 降級態：後端不配 `LLM_API_KEY` 起服，AI 段顯 `available:false` +
   「未設定 LLM_API_KEY」，幾何讀數保留，規則判級不受影響。
5. 紅線表：頁面紅線區渲染 `backend/data/redlines.json` 四項全文（閾值 / 裁決詞 / 依據），
   與資料檔案逐字一致。
6. 預覽互動：樣本切換與拖放上傳都替換預覽場景，舊場景資源正確釋放；
   連點只發最後一次請求（世代序號守衛，晚到舊響應靜默丟棄）。

## 書稿回寫口徑

書稿 ch27 稱樣本資產「由隨書指令碼無頭生成，過程確定性」——本倉 `backend/src/samples/generate.ts`
即該指令碼的案例倉先行版：零三方依賴手寫 GLB writer，三檔樣本全固定算式生成、記憶體不落盤，
同入參雙拍位元組級相等（迴歸測試在案）。書稿付印前如指令碼形態調整，以本倉實現為準回寫。

## 紀律

確定性硬契約（樣本生成禁 `Math.random()`/`Date.now()`，雙拍位元組級相等）、
規則引擎數值權威唯一歸 `redlines.json`（引擎零內嵌數值）、AI 面 fail-soft 降級不阻斷、
版本鎖定（`version-lock.json` 為倉內真源，精確三段無 `^`/`~`）、npm 一律 npmmirror、
`APP_PORT` fail-fast 禁兜底、TDD、零虛擬碼——全量鐵律見 `CLAUDE.md`。
