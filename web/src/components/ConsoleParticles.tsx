import { useEffect, useRef } from 'react';

declare global {
  interface Window {
    BGParticles?: {
      start: () => void;
      stop: () => void;
      resize: () => void;
    };
  }
}

/**
 * 主站金色粒子背景（复用 主站/public/assets/js/particles.js）。
 *
 * - 只在后台/登录页激活；脚本只加载一次，canvas 由脚本 append 到 body（z-index:0）
 * - 离开时 stop + 隐藏 canvas，避免占用临床页面的 GPU/CPU
 * - body 增加 console-mode 类，关闭基础主题的蓝黑渐变，让粒子画布的黑底露出来
 */
export default function ConsoleParticles({ active = true }: { active?: boolean }) {
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const showCanvas = () => {
      const canvas = document.getElementById('bgCanvas') as HTMLCanvasElement | null;
      if (canvas) {
        canvas.style.display = 'block';
        window.BGParticles?.resize();
      }
      window.BGParticles?.start();
    };

    if (!active) {
      document.body.classList.remove('console-mode');
      window.BGParticles?.stop();
      const canvas = document.getElementById('bgCanvas') as HTMLCanvasElement | null;
      if (canvas) canvas.style.display = 'none';
      return undefined;
    }

    document.body.classList.add('console-mode');

    const existing = document.querySelector('script[data-console-particles]') as HTMLScriptElement | null;
    if (existing) {
      if (window.BGParticles) showCanvas();
      else existing.addEventListener('load', showCanvas, { once: true });
    } else {
      const script = document.createElement('script');
      script.src = '/particles.js';
      script.async = true;
      script.dataset.consoleParticles = '1';
      script.addEventListener('load', () => {
        if (activeRef.current) showCanvas();
      });
      document.head.appendChild(script);
    }

    return () => {
      document.body.classList.remove('console-mode');
      window.BGParticles?.stop();
      const canvas = document.getElementById('bgCanvas') as HTMLCanvasElement | null;
      if (canvas) canvas.style.display = 'none';
    };
  }, [active]);

  return null;
}
