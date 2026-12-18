import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/** 构建产物输出到插件 resources/web 由 src/web.ts 以 /wxoc 提供 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/wxoc/',
  /** 本地开发把接口代理到 karin 服务 */
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:7777',
    },
  },
  build: {
    outDir: '../resources/web',
    emptyOutDir: true,
  },
})
