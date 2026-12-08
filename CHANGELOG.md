# Changelog

本仓所有显著变更记录于此。
格式遵 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号遵 semver
`v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`（tag 规约见 `CLAUDE.md`）。

## [Unreleased]

## [v0.1.0-20261208] - 2026-12-08

本批 = SDD 14 任务实现批次（2026-12-08，书四 ch27 案例仓全量实现收口）；
首航 tag `v0.1.0-20261208`（commit ff500f6，2026-12-08 上线 wqc.xiangru.uk，
无 LLM_API_KEY 降级态首航，key 后补灌+重跑 deploy 即生效）。

### Added

- **脚手架**（T1）：frontend（vanilla TS + Vite + Three.js，ch1 模板底座）+ backend
  （Node 22 + Fastify）双包结构；`version-lock.json` 仓内版本真源（three@0.187.0 /
  typescript@7.0.2 / vite@8.4.1 / fastify@5.12.8 / @fastify/multipart@10.1.9 精确三段）。
- **GLB 容器 reader**（T4）：零依赖手写 glTF-binary 解析（ch11 asset-check 同法），
  magic/version/length 逐字段校验 + 强制 JSON chunk 首位（review I-1 修复批：
  强制首位 + 测试夹具真覆盖首位校验）；`NOT_A_GLB` / `GLB_MALFORMED` 两码 GlbError。
- **几何暗病读数**（T6）：`glb/geometry.ts` 确定性拓扑统计——边界边 / 非流形边计数 +
  声明性面数与贴图读取，供规则引擎与 AI 引擎共同消费。
- **红线表数据驱动 + 规则引擎**（T3/T5）：`backend/data/redlines.json` 唯一数值权威
  （ch11 表 11-1 四项红线：面数 / 命名 / 贴图尺寸 / 材质完整性，含 basis 依据）；
  `qc/ruleEngine.ts` 纯函数四项判定，阈值/正则/裁决词全取自红线参数（引擎零内嵌数值），
  `fileVerdict` = 四项最劣（pass < warn < block）；表外 id fail-fast。
- **三档样本确定性生成器**（T7）：`samples/generate.ts` 零依赖手写 GLB writer +
  `buildSamples()` 内存 Map（不落盘）——prop-crate-a（12 面/1024² 合格档 pass）、
  prop-statue-b（34848=132²×2 / 1536² 非幂踩线档 warn×2）、prop-ruin-c（80012=200² 网格
  80000+12 三角补片叠边 / 4096² / 恰 5 处命名违例 / 1 图元无材质违规件 block）；
  无随机源，双拍字节级相等测试在案。
- **LLM 缺陷归类检测器**（T8）：`ai/detector.ts` OpenAI 兼容 `/chat/completions`，
  缺陷谱四类封闭（破面 / 非流形 / 面数超标 / 贴图缺失）；fail-soft 降级纪律——
  无 key / 缺 baseUrl / 缺 model / HTTP 非 2xx / 超时 30s / 坏 JSON / 谱外归类一律
  `available:false` + `unavailabilityReason`（读数保留），不 throw 不 500；
  MiniMax-M3 `<think>` 内联思维链剥离指纹在案。**AI 结论仅供参考，不阻断入库。**
- **四端点 + runQc 总装**（T2/T9）：`GET /api/health`（mode="asset-qc" 家族探活契约）/
  `GET /api/redlines`（全文含 basis 保真）/ `GET /api/samples`（三档清单）/
  `POST /api/qc-sample`（body `{sampleId}`）；`POST /api/qc` multipart 上传口
  （64MB 上限，handler fileSize + toBuffer 长度复检双保险，413 一律归一 400——Review 裁定）；
  错误形状家族统一 `{error:{code,message}}`；GlbError 两码均 400（exhaustive switch）；
  `.glb` 扩展名剥除归一（防命名判定假阻断，Review 裁定钉在 routes-qc.test.ts）；
  runQc 管线 parseGlb → checkAsset + analyzeGeometry → classifyDefects → 报告组装，
  summary 计数由规则裁决聚合。
- **前端 qcClient + GLTFLoader 预览**（T10）：四调用客户端（fetchRedlines /
  fetchSamples / postQcSample / postQcFile，错误归一 QcError + AbortController）；
  `scene/assetViewer.ts` GLTFLoader 预览装载（dispose 契约）；
  `render/rendererFactory.ts` 全仓唯一 `new THREE.WebGLRenderer` 处（ch22 WebGPU 接缝）。
- **前端质检面板 + 交互接线**（T11）：拖放 / 文件选择上传 + 样本按钮双通道共用一条质检管线；
  报告渲染（判级 / 规则逐项 / AI 段 / summary）+ 红线表全文渲染 + JSON/Markdown 双格式下载；
  `qcGuard.ts` 世代序号守卫（双击防重，晚到旧响应静默丢弃——案例二 regenGuard 同款抽纯）；
  交互元素全挂 `data-fn` 锚（qc-drop / qc-file-input / qc-samples / qc-status /
  qc-report / qc-download / qc-download-md / redline-table）；服务端文案 escapeHtml 统一转义；
  boot 护法（样本/红线表拉取失败全页错误态可重试，启动世代守卫防重复触发）。
- **部署链**（T12）：双容器部署五件套（`backend/Dockerfile` + `frontend/Dockerfile` +
  `.github/workflows/ci.yml` + `deploy/w3d-asset-qc.sh` + `deploy/nginx-vps.conf.example`）；
  tag push → 双镜像 `w3d-asset-qc-{api,web}` → `https://wqc.xiangru.uk`（web 5316 /
  api 5416，api 容器 tsx 直跑 TS、`APP_PORT` fail-fast 无镜像内兜底）；
  env-file 五键自举/补键（APP_PORT + LLM 四键，LLM_API_KEY 空/缺不 fail——降级语义，
  区别于 harness-textrpg fail-fast 形状）；vhost `/api/` 配 `client_max_body_size 64m`
  （nginx 默认 1m 会 413，expense 首航指纹）；GitHub Secrets 六件（家族五件同源 +
  `LLM_API_KEY` 可选）；CI test job 双面（backend vitest+tsc / frontend vitest+tsc+vite build）。
- **文档三件**（T13）：`README.md` 值表 / 双引擎 / 三档样本 / API / 常用命令 / 探活 /
  部署与 Secrets 灌法纪律（`gh secret set` 禁 `--body=-`）/ 上线验收清单 6 条 /
  书稿回写口径；`backend/.env.example` env 契约全集（fail-fast 与 optional 语义注释）；
  本文件。

### Fixed

- **终审修复波**（2026-12-08 opus 全分支终审清单，单 commit 收口）：
  - 不可读贴图 warn 化（Important）：GLB 贴图外部 uri / 坏字节 / bin 缺失此前
    `verdict:'pass'` 仅 detail 注记、静默放行——现折叠进最劣裁决；裁决词落
    `redlines.json` 新字段 `unreadableTextureVerdict`（值 `warn`，basis 注记
    2026-12-08 人裁），引擎零内嵌，`loadRedlines` 对缺字段/值不在 pass|warn|block
    fail-fast；detail 文案随 warn 行为更新（保留不可读计数）。
  - 边界错误形状归一（Minor）：非 multipart 内容型打 `/api/qc`（默认可解析型 406
    FST_INVALID_MULTIPART_CONTENT_TYPE / 无解析器型 415 FST_ERR_CTP_INVALID_MEDIA_TYPE）
    与坏 JSON body 打 `/api/qc-sample`（400 FST_ERR_CTP_*）不再泄漏 Fastify 默认
    `{"statusCode":...}` 形状，归一家族 `{error:{code,message}}`（状态码保真，
    UNSUPPORTED_MEDIA_TYPE / BAD_REQUEST）。
  - `loadRedlines` fail-fast 补口（Minor）：命名 `scope` 改按引擎支持域封闭清单
    `NAMING_SCOPES`（redlines.ts 单源，引擎 `checkNaming` 消费同集）校验，表外
    scope 启动即 throw；面数 warn/block 倒挂（warn > block）启动即 throw。
  - 本文件任务编号勘误：条目号对齐 plan（几何暗病 T6 / 样本生成器 T7 / 检测器 T8 /
    面板 T11 / 部署链 T12 等，原编号整体错位）。
