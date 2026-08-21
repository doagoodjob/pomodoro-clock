import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

// Vite 配置:启用 Vue3 插件,设置路径别名 @ -> src,本地 dev server 端口 5173
export default defineConfig({
  // GitHub Pages 部署:相对路径 base,使资源能在任意子路径(如 /pomodoro-clock/)下正常加载
  base: './',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  server: {
    port: 5173,
    open: true
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2018',
    // 分包策略:将第三方库拆分为独立 chunk,减小首屏 JS 体积
    // echarts: ~400KB → 独立 chunk,浏览器可并行下载且可独立缓存
    // vue: ~50KB → 框架独立 chunk,业务迭代时框架 chunk 不失效
    // 业务代码(含 composables/components/services)留在主 chunk
    rollupOptions: {
      output: {
        manualChunks: {
          echarts: ['echarts/core', 'echarts/charts', 'echarts/components', 'echarts/renderers'],
          vue: ['vue']
        }
      }
    }
  }
})
