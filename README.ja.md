# w3d-asset-qc AI 資産 QC パイプライン

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | 日本語

xr-know-023 書籍付属のケースリポジトリ（書籍4 ch27）：AI 資産 QC ワークベンチ — 資産アップロード → デュアルエンジン QC → QC レポート。
フロントエンドは vanilla TS + Vite + Three.js（書籍 ch1 のテンプレート土台、GLTFLoader プレビュー）、バックエンドは Node 22 + Fastify
（ルールエンジン＋LLM 欠陥分類検出器、軽量 API）。

## ポート値一覧

- フロントエンド：dev vite 5809／prod web 5316、`https://wqc.xiangru.uk`
- バックエンド：dev api 8809／prod api 5416（`APP_PORT` 環境変数、必須・fail-fast）
- dev プロキシ：vite の `server.proxy` が `/api` を `http://127.0.0.1:8809` に転送。フロントエンドは同源相対パスのみを書く

## ディレクトリ構成

```text
frontend/   vanilla TS + three シーン（ch1 テンプレート土台）+ GLTFLoader プレビュー + QC パネル
backend/    Fastify API（GLB 解析/ジオメトリ読み取り + ルールエンジン + LLM 欠陥分類 + 3段サンプルジェネレータ、
            backend/data/redlines.json のレッドライン表 + samples.json のサンプル台帳でデータ駆動）
```

## デュアルエンジン（ch11 表 11-1 の権威口径）

- **ルールエンジン（ブロック権）**：4 項目のレッドライン — 面数／命名／テクスチャサイズ／マテリアル完全性。
  閾値・正規表現・判定ワード・単位はすべて `backend/data/redlines.json` 由来（数値の唯一の権威。エンジン側は数値を一切内包しない）。
  項目ごとに RuleItem を出し、`fileVerdict` ＝ 4 項目の最悪値（pass < warn < block）。**取り込みブロックはこのエンジンのみが決定する。**
- **AI エンジン（提示レベル）**：ジオメトリ読み取り（面数／境界エッジ／非多様体エッジ／テクスチャ数）は `glb/geometry.ts` が
  決定論的に計算し、LLM は欠陥分類と修復提案のみを行う（OpenAI 互換 `/chat/completions`。
  欠陥スペクトラムは 4 分類のクローズドセット：破面／非多様体／面数超過／テクスチャ欠落）。
  キー未設定／baseUrl 未設定／model 未設定／ネットワーク障害／不正 JSON はいずれも fail-soft で降格
  （`available:false` + `unavailabilityReason`。読み取り値は保持）— **AI の結論は参考扱いで、取り込みはブロックしない。**

## 3段サンプル（`backend/src/samples/generate.ts` が決定論的に生成。メモリ上のみでディスクに書かない）

| サンプル | ティア | 構成 | 期待判定 |
| --- | --- | --- | --- |
| `prop-crate-a` | 合格 | インデックス立方体 12 面／1024² テクスチャ、全項目適合 | pass |
| `prop-statue-b` | 境界 | 132² グリッド 34848=132²×2 面（>30000 の warn 線）／1536² の非 2 の冪テクスチャ | warn×2（面数 + テクスチャサイズ） |
| `prop-ruin-c` | 違反 | 200² グリッド 80000 + 12 個の三角パッチのエッジ重畳（非多様体）で計 80012 面／4096² テクスチャ／命名違反ちょうど 5 件／マテリアルなしプリミティブ 1 個 | block |

乱数源なし（頂点ジッタは固定算式 `(序号 % 7) × 0.01`）。同一入力での 2 回生成はバイトレベルで一致（ダブルラン回帰テストあり）。

## API（エラー形状ファミリーは `{error:{code,message}}` に統一）

| エンドポイント | 説明 |
| --- | --- |
| `GET /api/health` | `{"ok":true,"mode":"asset-qc"}`（ファミリーの存活確認契約） |
| `GET /api/redlines` | レッドライン表の全文（source/basis を逐語的に保持） |
| `GET /api/samples` | 3段サンプル台帳（id/tier/expectedTriangles/expectedTexture） |
| `POST /api/qc-sample` | body `{sampleId}` → サンプル QC レポート QcReport |
| `POST /api/qc` | multipart `file` フィールド（.glb、上限 64MB）→ アップロード QC レポート |

不正 GLB（`NOT_A_GLB` / `GLB_MALFORMED`）もサイズ超過（413 は常に 400 に正規化）も、400 のエラー形状を返す。

## よく使うコマンド

```bash
# フロントエンド（frontend/）
npm run dev        # vite dev server、ポート 5809
npm run build      # tsc && vite build
npm test           # vitest run（純粋ロジックのみテスト。WebGL シーンの偽テストは書かない）
# npx 形状等価（npm 11 以降は -- で区切る必要あり）：
npx --no -- vitest run

# バックエンド（backend/）
npm run typecheck  # tsc --noEmit
npm test           # vitest run（npx --no -- vitest run と等価）

# dev 同時起動（バックエンド api 8809 + フロントエンド vite 5809、ターミナル 2 つで各 1 つ）
# バックエンド起動（APP_PORT 必須、fail-fast でフォールバック禁止）——PowerShell：
$env:APP_PORT='8809'; npm run dev   # tsx watch src/server.ts
# bash：
APP_PORT=8809 npm run dev
# フロントエンド（frontend/）：
npm run dev
```

## 存活確認コマンド

```bash
# dev（api 8809 起動後）
curl http://127.0.0.1:8809/api/health
# → {"ok":true,"mode":"asset-qc"}

# prod（tag push で公開後）
curl https://wqc.xiangru.uk/api/health
# → {"ok":true,"mode":"asset-qc"}。web の存活確認 = https://wqc.xiangru.uk/ が 200 を返す
```

## デプロイ（prod：tag push → 2 コンテナ）

- デプロイ 5 点セット：`backend/Dockerfile`、`frontend/Dockerfile`、`.github/workflows/ci.yml`、
  `deploy/w3d-asset-qc.sh`、`deploy/nginx-vps.conf.example`
- tag push（規約 `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`、`git push --tags` 禁止）→ CI が 2 イメージを build & push
  `w3d-asset-qc-api` / `w3d-asset-qc-web` → VPS がコンテナを起動 → 存活確認は各 120 秒
- prod 形態：web 静的コンテナ（コンテナ内 :80 → ホスト 5316）+ api コンテナ（tsx で TS を直接実行、`APP_PORT`=5416、
  ホストは 1 層）。nginx vhost `wqc.xiangru.uk` は 1 ドメインでデュアル upstream（`/` → web、`/api/` → api。
  `/api/` には `client_max_body_size 64m` を設定 — nginx デフォルトの 1m では 413 になる）
- env-file 5 キー（デプロイスクリプトがブートストラップ/補完）：`APP_PORT=5416` + LLM 4 キー
  `LLM_MODE` / `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` — LLM キーは optional。
  空/欠落でも fail しない（AI 欠陥分類が降格）。ダミー値でのフォールバックはしない
- GitHub Secrets 6 点：`DOCKER_USERNAME` / `DOCKER_PASSWORD` / `VPS_HOST` / `VPS_USER` /
  `VPS_SSH_KEY` / `LLM_API_KEY`（ファミリー 5 点と同源 + LLM_API_KEY、optional — 未設定でも降格デプロイは正常に緑）

### Secrets の投入方法（`gh secret set` の規律）

```bash
# 1 行値：引数で直接渡す
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc "<実際のキー>"

# 複数行値：stdin のファイル形式（--body は省略）。使い終わったら即削除
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc < llm-key.txt && rm llm-key.txt
```

**`gh secret set KEY --body=-` は禁止** — `-` は stdin ではなくリテラル値として扱われ、secret に 1 文字の `-` が
入ってしまう（2026-12-03 の print 初回実行で実証）。複数行は必ず上記の stdin ファイル形式を使う。

## 公開受け入れチェックリスト（結合試験。dev api 8809 + vite 5809 を同時起動）

1. 3段サンプルのティアごと判定：サンプル領域で `prop-crate-a` / `prop-statue-b` / `prop-ruin-c` をクリック。
   レポート領域の fileVerdict は順に pass／warn（面数 + テクスチャサイズの 2 警告）／block（4 項目レッドライン全発火）。
2. 実 GLB のアップロード：実在の .glb をドラッグ＆ドロップまたはファイル選択でアップロード。プレビュービューがロードして描画される
   （OrbitControls で回転可能）。レポートはレッドライン表に対する実読み取り値で判定される。非 GLB ファイルのアップロードは 400 エラー形状を返し、ページは落ちない。
3. レポートのダウンロード：「JSON をダウンロード」「Markdown をダウンロード」の 2 ボタンが可読なレポートファイルを出す
   （判定／ルール項目ごと／AI セクションがすべて揃う）。
4. キーなし降格状態：`LLM_API_KEY` を設定せずにバックエンドを起動。AI セクションは `available:false` +
   「LLM_API_KEY 未設定」を表示し、ジオメトリ読み取りは保持され、ルール判定には影響しない。
5. レッドライン表：ページのレッドライン領域が `backend/data/redlines.json` の 4 項目全文を描画する
   （閾値／判定ワード／根拠）。データファイルと逐語的に一致。
6. プレビュー操作：サンプル切替もドラッグ＆ドロップのアップロードもプレビューシーンを置き換え、旧シーンのリソースは正しく解放される。
   連打しても最後の 1 リクエストのみ送信（世代番号ガード。遅延着信の古いレスポンスは黙って破棄）。

## 原稿への書き戻し基準

原稿 ch27 はサンプル資産について「書籍付属スクリプトがヘッドレスで生成し、過程は決定論的」と述べている — 本リポジトリの
`backend/src/samples/generate.ts` がそのスクリプトのケースリポジトリ先行版である：サードパーティ依存ゼロの手書き GLB writer、
3段サンプルはすべて固定算式で生成・メモリ上のみでディスクに書かず、同一入力のダブルランはバイトレベルで一致
（回帰テストあり）。原稿の印刷前にスクリプトの形態が変わった場合は、本リポジトリの実装を正として書き戻す。

## 規律

決定論ハード契約（サンプル生成で `Math.random()`/`Date.now()` 禁止。ダブルランでバイトレベル一致）、
ルールエンジンの数値権威は `redlines.json` のみ（エンジン側は数値を一切内包しない）、AI 側は fail-soft 降格でブロックしない、
バージョン固定（`version-lock.json` がリポジトリ内の真の情報源。正確な 3 段で `^`/`~` なし）、npm は常に npmmirror、
`APP_PORT` は fail-fast でフォールバック禁止、TDD、疑似コードゼロ — 全量の鉄律は `CLAUDE.md` 参照。
