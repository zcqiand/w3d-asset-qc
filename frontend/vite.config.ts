import { defineConfig } from 'vite';

// ch1 模板最小配置 + 本仓两处显式值：
// dev 端口固定 5809；/api 同源相对路径转发到本地 Fastify（8809），
// 前端代码因此不感知后端地址，无 VITE_* 烘焙环节。
export default defineConfig({
  server: {
    port: 5809,
    proxy: {
      '/api': 'http://127.0.0.1:8809',
    },
  },
});
