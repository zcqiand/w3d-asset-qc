import type { FastifyInstance } from 'fastify';

// 家族探活契约（agent.md 统一形状）：GET /api/health → {"ok":true,"mode":"asset-qc"}
// schema 只声明响应形状供序列化（Fastify 5 response schema 走 fast-json-stringify，不做运行时校验：
// 多余字段被静默丢弃而非 500，mode 值漂移也不会报错）。契约面漂移的真正护栏是
// health.test.ts 的深等断言——schema 与测试双件套，勿只信其一。
export function registerHealth(app: FastifyInstance): void {
  app.get(
    '/api/health',
    {
      schema: {
        response: {
          200: {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'mode'],
            properties: {
              ok: { type: 'boolean', const: true },
              mode: { type: 'string', const: 'asset-qc' },
            },
          },
        },
      },
    },
    async () => ({ ok: true, mode: 'asset-qc' }),
  );
}
