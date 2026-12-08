import { defineConfig } from 'vitest/config';

// API 逻辑 vitest TDD（质检流水线路由测试随任务批次落 test/）。
// passWithNoTests 保留为脚手架容忍（空目录场景不假红），非当前状态描述。
export default defineConfig({
  test: {
    environment: 'node',
    passWithNoTests: true,
    // hookTimeout 30s：beforeEach buildServer 本身毫秒级，但 worker 争用窗口下
    // 默认 10s 会被挤爆（HookTimeoutError 假红）——保险值，不并行度钉死。
    hookTimeout: 30_000,
  },
});
