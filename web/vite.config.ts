import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';

/** 读取构建信息（由 scripts/build-info.mjs 在 build 前生成；dev 环境缺失时回退） */
function readBuildInfo() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../build-info.json', import.meta.url), 'utf8'));
  } catch {
    return { version: 'dev', gitSha: 'unknown', buildTime: '' };
  }
}

const buildInfo = readBuildInfo();

// 前端开发服务器：5173；/api 代理到后端 3001（Cookie 鉴权，需保持同源，故用代理而非跨域直连）
export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(buildInfo.version || 'dev'),
    __GIT_SHA__: JSON.stringify(buildInfo.gitSha || 'unknown'),
    __BUILD_TIME__: JSON.stringify(buildInfo.buildTime || ''),
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        // 分包：把体积大的第三方库拆成独立 chunk，避免单包体积告警并改善缓存命中。
        // 顺序很重要：先匹配大库，再归并各自的依赖，避免出现循环 chunk。
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          const has = (pkg: string) =>
            new RegExp(`[\\\\/]node_modules[\\\\/]${pkg}[\\\\/]`).test(id);
          // 1) ECharts 及其依赖
          if (id.includes('echarts') || id.includes('zrender')) return 'vendor-echarts';
          // 2) MUI / Emotion
          if (id.includes('@mui') || id.includes('@emotion')) return 'vendor-mui';
          // 3) React 生态（含其运行时依赖，避免与其它 chunk 形成循环）
          const reactFamily = [
            'react',
            'react-dom',
            'react-router',
            'react-router-dom',
            'scheduler',
            'react-is',
            'prop-types',
            'hoist-non-react-statics',
            'use-sync-external-store',
          ];
          if (reactFamily.some((p) => has(p)) || has('@babel/runtime') || has('tslib')) {
            return 'vendor-react';
          }
          // 4) 其余工具库
          if (['axios', 'zustand', 'sonner', 'motion', 'dayjs', 'size-sensor'].some((p) => has(p))) {
            return 'vendor-utils';
          }
          return undefined;
        },
      },
    },
  },
});
