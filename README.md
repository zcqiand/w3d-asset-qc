# w3d-asset-qc AI Asset QC Pipeline

English | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md)

Companion case repo for the xr-know-023 book (Book 4, ch27): an AI asset QC workbench — asset upload → dual-engine QC → QC report.
Frontend: vanilla TS + Vite + Three.js (built on the book's ch1 template base, GLTFLoader preview). Backend: Node 22 + Fastify
(rule engine + LLM defect-classification detector, lightweight API).

## Port Values

- Frontend: dev vite 5809 / prod web 5316, `https://wqc.xiangru.uk`
- Backend: dev api 8809 / prod api 5416 (`APP_PORT` env var, required, fail-fast)
- dev proxy: the vite `server.proxy` forwards `/api` to `http://127.0.0.1:8809`; the frontend only writes same-origin relative paths

## Directory Layout

```text
frontend/   vanilla TS + three scene (ch1 template base) + GLTFLoader preview + QC panel
backend/    Fastify API (GLB parsing/geometry readings + rule engine + LLM defect classification + three-tier sample generator,
            data-driven by the backend/data/redlines.json redline table + samples.json sample manifest)
```

## Dual Engines (authoritative per ch11 Table 11-1)

- **Rule engine (blocking authority)**: four redlines — triangle count / naming / texture size / material completeness.
  Thresholds, regexes, verdict words, and units all come from `backend/data/redlines.json` (the single numeric authority; the engine embeds zero numbers),
  each item yields a RuleItem, and `fileVerdict` = the worst of the four (pass < warn < block). **Only this engine decides upload blocking.**
- **AI engine (advisory level)**: geometry readings (triangle count / boundary edges / non-manifold edges / texture count) are computed
  deterministically by `glb/geometry.ts`; the LLM only classifies defects and suggests fixes (OpenAI-compatible `/chat/completions`,
  closed four-class defect spectrum: broken faces / non-manifold / triangle-count overrun / missing textures).
  Missing key / missing baseUrl / missing model / network failure / bad JSON all fail-soft degrade
  (`available:false` + `unavailabilityReason`, readings kept) — **AI conclusions are advisory only and do not block ingestion.**

## Three-Tier Samples (generated deterministically by `backend/src/samples/generate.ts`, in memory only, never written to disk)

| Sample | Tier | Composition | Expected Verdict |
| --- | --- | --- | --- |
| `prop-crate-a` | Compliant | Indexed cube, 12 faces / 1024² texture, fully compliant | pass |
| `prop-statue-b` | Boundary | 132² grid, 34848=132²×2 faces (>30000 warn line) / 1536² non-power-of-two texture | warn×2 (triangle count + texture size) |
| `prop-ruin-c` | Violation | 200² grid, 80000 + 12 triangle patches with stacked edges (non-manifold), 80012 faces total / 4096² texture / exactly 5 naming violations / 1 primitive without material | block |

No randomness source (vertex jitter uses the fixed formula `(序号 % 7) × 0.01`); two runs with the same input are byte-identical (double-run regression test on record).

## API (unified error-shape family `{error:{code,message}}`)

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | `{"ok":true,"mode":"asset-qc"}` (family liveness contract) |
| `GET /api/redlines` | Full redline table (source/basis verbatim fidelity) |
| `GET /api/samples` | Three-tier sample manifest (id/tier/expectedTriangles/expectedTexture) |
| `POST /api/qc-sample` | body `{sampleId}` → sample QC report QcReport |
| `POST /api/qc` | multipart `file` field (.glb, 64MB limit) → upload QC report |

Malformed GLBs (`NOT_A_GLB` / `GLB_MALFORMED`) and oversize payloads (413 always normalized to 400) both return the 400 error shape.

## Common Commands

```bash
# Frontend (frontend/)
npm run dev        # vite dev server, port 5809
npm run build      # tsc && vite build
npm test           # vitest run (pure logic only; no fake tests for WebGL scenes)
# npx shape equivalence (npm 11+ requires the -- separator):
npx --no -- vitest run

# Backend (backend/)
npm run typecheck  # tsc --noEmit
npm test           # vitest run (equivalent to npx --no -- vitest run)

# dev dual launch (backend api 8809 + frontend vite 5809, one per terminal)
# backend server start (APP_PORT required, fail-fast, no fallback) — PowerShell:
$env:APP_PORT='8809'; npm run dev   # tsx watch src/server.ts
# bash:
APP_PORT=8809 npm run dev
# frontend (frontend/):
npm run dev
```

## Liveness Checks

```bash
# dev (after api 8809 is up)
curl http://127.0.0.1:8809/api/health
# → {"ok":true,"mode":"asset-qc"}

# prod (after going live on tag push)
curl https://wqc.xiangru.uk/api/health
# → {"ok":true,"mode":"asset-qc"}; web liveness = https://wqc.xiangru.uk/ returns 200
```

## Deployment (prod: tag push → dual containers)

- Deployment five-piece set: `backend/Dockerfile`, `frontend/Dockerfile`, `.github/workflows/ci.yml`,
  `deploy/w3d-asset-qc.sh`, `deploy/nginx-vps.conf.example`
- tag push (convention `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`, no `git push --tags`) → CI builds and pushes dual images
  `w3d-asset-qc-api` / `w3d-asset-qc-web` → the VPS pulls up the containers → liveness checks, 120s each
- prod shape: web static container (container :80 → host 5316) + api container (TS run directly via tsx, `APP_PORT`=5416,
  single host layer); nginx vhost `wqc.xiangru.uk` with one domain and dual upstreams (`/` → web, `/api/` → api,
  `/api/` sets `client_max_body_size 64m` — nginx's default of 1m would 413)
- env-file five keys (bootstrapped/filled by the deploy script): `APP_PORT=5416` + four LLM keys
  `LLM_MODE` / `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` — LLM keys are optional;
  empty/missing does not fail (AI defect classification degrades), no fallback fake values
- GitHub Secrets six items: `DOCKER_USERNAME` / `DOCKER_PASSWORD` / `VPS_HOST` / `VPS_USER` /
  `VPS_SSH_KEY` / `LLM_API_KEY` (family five shared as-is + LLM_API_KEY, optional — without it the degrading deploy still goes green)

### How to Set Secrets (`gh secret set` discipline)

```bash
# Single-line value: pass as an argument
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc "<actual key>"

# Multiline value: file via stdin (omit --body), delete right after use
gh secret set LLM_API_KEY --repo zcqiand/w3d-asset-qc < llm-key.txt && rm llm-key.txt
```

**Never use `gh secret set KEY --body=-`** — `-` is a literal value, not stdin, and the secret gets set to the single character `-`
(confirmed in the 2026-12-03 print maiden run); multiline always uses the stdin file form above.

## Launch Acceptance Checklist (joint debugging: dev api 8809 + vite 5809 running together)

1. Tier-by-tier verdicts for the three-tier samples: click `prop-crate-a` / `prop-statue-b` / `prop-ruin-c` in the sample area;
   the report area's fileVerdict comes out pass / warn (two warnings, triangle count + texture size) / block (all four redlines triggered) in order.
2. Upload a real GLB: drag-and-drop or file-picker upload of a real .glb; the preview view loads and renders (orbitable with OrbitControls),
   the report is graded by real readings against the redline table; uploading a non-GLB file returns the 400 error shape and the page does not crash.
3. Report download: the "Download JSON" and "Download Markdown" buttons produce readable report files (verdict / per-rule items / AI section all present).
4. No-key degraded state: start the backend without `LLM_API_KEY`; the AI section shows `available:false` +
   "LLM_API_KEY not configured", geometry readings are kept, and rule grading is unaffected.
5. Redline table: the page's redline area renders all four items of `backend/data/redlines.json` in full (thresholds / verdict words / basis),
   verbatim identical to the data file.
6. Preview interaction: sample switching and drag-and-drop upload both replace the preview scene and old scene resources are properly released;
   rapid clicking sends only the last request (generation-number guard; late stale responses are silently dropped).

## Manuscript Write-Back Policy

The manuscript's ch27 says the sample assets are "generated headlessly by the companion script, with a deterministic process" — this repo's `backend/src/samples/generate.ts`
is the case-repo forerunner of that script: a hand-written GLB writer with zero third-party dependencies; all three tiers are generated by fixed formulas, in memory only, never written to disk,
and double runs with the same input are byte-identical (regression test on record). If the script's shape changes before the manuscript goes to print, write back based on this repo's implementation.

## Discipline

Hard determinism contract (no `Math.random()`/`Date.now()` in sample generation; double runs byte-identical),
the rule engine's single numeric authority belongs to `redlines.json` (the engine embeds zero numbers), the AI side fails soft without blocking,
version locking (`version-lock.json` is the in-repo source of truth, exact three segments, no `^`/`~`), npm always via npmmirror,
`APP_PORT` fail-fast with no fallback, TDD, zero pseudocode — the full iron rules are in `CLAUDE.md`.
