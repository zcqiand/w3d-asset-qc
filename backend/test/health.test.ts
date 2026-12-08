import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';

// 家族探活契约（agent.md 统一形状）：GET /api/health → {"ok":true,"mode":"asset-qc"}
// 生命周期用 beforeEach/afterEach 构建/关闭 app（case-1 模式），测试内不重复起 buildServer。
describe('GET /api/health', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildServer();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 200 with exact family contract body', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, mode: 'asset-qc' });
  });
});
