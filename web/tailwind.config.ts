import type { Config } from 'tailwindcss';

// Tailwind 与 MUI 共存：关闭 preflight（重置样式），避免冲垮 MUI 组件样式
const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  corePlugins: {
    preflight: false,
  },
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#eef6ff',
          100: '#d9eaff',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
        },
        flagHigh: '#dc2626',
        flagLow: '#2563eb',
      },
    },
  },
  plugins: [],
};

export default config;
