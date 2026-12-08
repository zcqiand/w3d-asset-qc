import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';
import fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { loadRedlines } from './qc/redlines.js';
import { buildSamples } from './samples/generate.js';
import type { LlmConfig } from './ai/detector.js';
import { registerHealth } from './routes/health.js';
import { registerQc, type SampleRow } from './routes/qc.js';

// 最小 Fastify 启动壳：buildServer 是路由注册工厂（不监听、测试可注入），
// main 才负责读端口起服。路由一律以 register 函数挂载（测试可直接拿 buildServer 产物 inject）。

/** multipart bodyLimit 64MB（family 上限；超限由 registerQc 归一 400 家族形状） */
const BODY_LIMIT_BYTES = 64 * 1024 * 1024;

/** buildServer 注入覆盖（测试用）：llm 传 {} 即无 key 降级态，fetchImpl stub 零真网 */
export interface BuildServerOverrides {
  llm?: LlmConfig;
  fetchImpl?: typeof fetch;
}

/** samples.json 只读载入（行形状校验归 routes-qc.test.ts 深等钉；坏 JSON 即 throw fail-fast） */
function loadSamples(filePath: string): SampleRow[] {
  return JSON.parse(readFileSync(filePath, 'utf8')) as SampleRow[];
}

export async function buildServer(overrides: BuildServerOverrides = {}): Promise<FastifyInstance> {
  const app = fastify({ logger: true, bodyLimit: BODY_LIMIT_BYTES });

  await app.register(multipart);

  // 数据启动期一次加载：红线表 fail-fast 结构校验（loadRedlines），
  // 样本内存生成不落盘（buildSamples 惰性单例），samples.json 只读直载
  const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  const redlines = loadRedlines(path.join(dataDir, 'redlines.json'));
  const samples = loadSamples(path.join(dataDir, 'samples.json'));
  const sampleBuffers = buildSamples();

  // LLM 三键 env 全可选（detector fail-soft 纪律：缺省=降级非报错，CI 无 key 天然绿）；
  // 存在即透传，不做兜底默认值
  const llm: LlmConfig = overrides.llm ?? {
    apiKey: process.env.LLM_API_KEY,
    baseUrl: process.env.LLM_BASE_URL,
    model: process.env.LLM_MODEL,
  };

  registerHealth(app);
  registerQc(app, { redlines, samples, sampleBuffers, llm, fetchImpl: overrides.fetchImpl });

  return app;
}

export async function main(): Promise<void> {
  // APP_PORT fail-fast 必填禁兜底（家族纪律）：缺失即抛，禁默认端口静默兜底
  const portRaw = process.env.APP_PORT;
  if (portRaw === undefined || portRaw === '') {
    throw new Error('APP_PORT is required');
  }
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`APP_PORT must be a positive integer, got: ${portRaw}`);
  }

  const app = await buildServer();
  // bind 全接口：容器部署（api 5416 双层映射 vhost）依赖非 localhost 绑定
  await app.listen({ port, host: '0.0.0.0' });
}

// 仅经 tsx/node 直接运行本文件时才起服；被测试 import 时不自动监听
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
