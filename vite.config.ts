import { defineConfig } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'
const uniPlugin = (uni as unknown as { default?: typeof uni }).default ?? uni

// oxlint-disable-next-line import/no-default-export -- Vite 配置入口。
export default defineConfig({
  base: './',
  plugins: [uniPlugin(), { name: 'pnpm-resolution', enforce: 'post', config: () => ({ resolve: { preserveSymlinks: false } }) }],
  define: { __API_ORIGIN__: JSON.stringify('https://api.deepseek.com') },
  server: { host: '127.0.0.1', port: 8090, strictPort: true },
  build: { target: 'es2020' },
})
