import { defineConfig } from 'vitest/config';

// 前端 vitest 只测纯逻辑（客户端/状态机）；src/ 测试文件随任务批次落地。
// passWithNoTests 保留为脚手架容忍（空目录场景不假红），非当前状态描述。
// WebGL 场景不写 jsdom 假测试（CLAUDE.md 铁律），环境用 node 即可。
export default defineConfig({
  test: {
    environment: 'node',
    passWithNoTests: true,
  },
});
