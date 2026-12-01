import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// oxlint-disable-next-line import/no-default-export -- Vite 配置入口。
export default defineConfig({
  base: './',
  plugins: [vue()],
  define: { __API_ORIGIN__: JSON.stringify('https://api.deepseek.com') },
  server: { host: '127.0.0.1', port: 8090, strictPort: true },
  build: { target: 'es2020', outDir: 'build/web' },
})
