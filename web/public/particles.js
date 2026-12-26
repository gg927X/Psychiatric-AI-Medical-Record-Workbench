/* ============================================================
   动态粒子背景（金尘流）—— 参照 7341.mp4 视觉
   ------------------------------------------------------------
   · 纯 canvas 2D，无第三方依赖，Chrome 90 可跑（不用 WebGL/ES2022）
   · 画面：近黑底 + 一条自左上流入、向右下方扩散的金色尘埃带
   · 粒子沿三次贝塞尔路径流动，亮度随「流头 → 流尾」衰减并闪烁
   · 忽略系统「减少动态效果」设置：始终播放动画（2026-11-24 按要求调整）
   · 页面切到后台自动停帧（省电，前台再续）
   用法：<script src="assets/js/particles.js"></script>
   可选覆盖：window.BG_PARTICLE_CONFIG = { ribbon: 900, speed: 0.0005, quality: 1 }
   ============================================================ */
(function () {
    'use strict';

    if (window.__bgParticlesLoaded) return;      /* 防重复注入 */
    window.__bgParticlesLoaded = true;

    /* ?bg=off 直接关掉（后台仪表盘把主页放进 iframe 预览时用，省一层画布） */
    if ((location.search || '').indexOf('bg=off') !== -1) {
        window.BGParticles = { start: function () {}, stop: function () {}, resize: function () {} };
        return;
    }

    var USER = window.BG_PARTICLE_CONFIG || {};

    var CFG = {
        ribbon: USER.ribbon || 1400,     /* 尘埃带粒子数（宽度 < 1200 时自动打折） */
        dust:   USER.dust   || 220,     /* 全域浮尘数 */
        speed:  USER.speed  || 0.00025, /* 沿路径推进速度（u/毫秒）—— 2026-11-09 减速约 38% */
        maxDPR: 1.75,                   /* 设备像素比上限，控制填充率 */
        quality: USER.quality || 1
    };

    /* 暖金色板：由亮白 → 淡金 → 琥珀 */
    var PALETTE = [
        { core: '255,250,235', glow: '255,226,168' },   /* 暖白 */
        { core: '255,240,205', glow: '255,203,120' },   /* 淡金 */
        { core: '255,226,178', glow: '255,180,92'  },   /* 琥珀 */
        { core: '255,252,244', glow: '255,235,196' }    /* 高光白 */
    ];

    /* 三次贝塞尔：从左上外侧流入，中段下探，末尾向右散开（对应视频走向） */
    var PATH = [
        { x: -0.06, y: -0.12 },
        { x:  0.34, y:  0.02 },
        { x:  0.46, y:  0.78 },
        { x:  1.14, y:  0.42 }
    ];

    /* 按要求忽略系统 prefers-reduced-motion：一律播放动画，不降级为静态帧 */
    var reduced = false;

    var canvas = document.createElement('canvas');
    canvas.id = 'bgCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;' +
        'z-index:0;pointer-events:none;display:block';
    var ctx = canvas.getContext('2d');

    var W = 0, H = 0, DPR = 1;
    var sprites = [];       /* 预渲染的光点贴图，避免每帧 shadowBlur */
    var ribbon = [];
    var dust = [];
    var running = false;
    var rafId = 0;
    var lastTs = 0;
    var clock = 0;          /* 累计毫秒，用于闪烁与漂移 */
    var entryBloom = null;  /* 入流处的光晕贴图 */

    /* ---------- 工具 ---------- */
    function rand(a, b) { return a + Math.random() * (b - a); }

    /* Box-Muller 正态分布：让粒子在带内呈中间密、边缘疏 */
    function gauss() {
        var u = 0, v = 0;
        while (u === 0) u = Math.random();
        while (v === 0) v = Math.random();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    /* 预渲染一张径向渐变光点 */
    function makeSprite(rgb, radius) {
        var c = document.createElement('canvas');
        var r = Math.ceil(radius);
        c.width = c.height = r * 2;
        var g = c.getContext('2d');
        var grd = g.createRadialGradient(r, r, 0, r, r, r);
        grd.addColorStop(0.00, 'rgba(' + rgb.core + ',1)');
        grd.addColorStop(0.18, 'rgba(' + rgb.core + ',0.92)');
        grd.addColorStop(0.42, 'rgba(' + rgb.glow + ',0.42)');
        grd.addColorStop(1.00, 'rgba(' + rgb.glow + ',0)');
        g.fillStyle = grd;
        g.beginPath();
        g.arc(r, r, r, 0, Math.PI * 2);
        g.fill();
        return c;
    }

    function buildSprites() {
        sprites = [];
        for (var i = 0; i < PALETTE.length; i++) {
            sprites.push([
                makeSprite(PALETTE[i], 7),
                makeSprite(PALETTE[i], 15),
                makeSprite(PALETTE[i], 30)
            ]);
        }
        /* 入流光晕：大范围暖金雾 */
        entryBloom = makeSprite({ core: '255,238,200', glow: '255,186,96' }, 220);
    }

    /* ---------- 路径计算 ---------- */
    function bezier(u, out) {
        var t = u, it = 1 - t;
        var a = it * it * it, b = 3 * it * it * t, c = 3 * it * t * t, d = t * t * t;
        out.x = a * PATH[0].x + b * PATH[1].x + c * PATH[2].x + d * PATH[3].x;
        out.y = a * PATH[0].y + b * PATH[1].y + c * PATH[2].y + d * PATH[3].y;
        return out;
    }

    /* 单位切向量（用差分近似，够用且比解析式省事） */
    var _p1 = { x: 0, y: 0 }, _p2 = { x: 0, y: 0 };
    function tangent(u, out) {
        var e = 0.004;
        bezier(Math.min(1, u + e), _p1);
        bezier(Math.max(0, u - e), _p2);
        var dx = _p1.x - _p2.x, dy = _p1.y - _p2.y;
        var len = Math.sqrt(dx * dx + dy * dy) || 1;
        out.x = dx / len;
        out.y = dy / len;
        return out;
    }

    /* ---------- 粒子初始化 ---------- */
    function resetRibbon(p, atStart) {
        p.u = atStart ? Math.random() : Math.random();
        p.speed = rand(0.7, 1.35);
        p.g = gauss() * 0.5;              /* 横向偏移（正态） */
        p.wob = rand(2, 14);              /* 自摆幅度 px */
        p.freq = rand(0.4, 1.5);
        p.ph = rand(0, Math.PI * 2);
        p.size = rand(0.5, 2.1);
        p.colorIdx = Math.random() < 0.34 ? 0 : (Math.random() < 0.46 ? 1 : 2);
        p.alpha = rand(0.7, 1);
        p.twinkle = rand(0.5, 2.0);
        p.bokeh = Math.random() < 0.05;   /* 少量大光斑 */
        if (p.bokeh) { p.size = rand(2.6, 4.4); p.alpha = rand(0.22, 0.46); }
        return p;
    }

    function initParticles() {
        var area = W * H;
        var scale = Math.max(0.45, Math.min(1, area / (1600 * 900)));
        var n = Math.round(CFG.ribbon * scale * CFG.quality);
        ribbon = [];
        for (var i = 0; i < n; i++) {
            var p = {};
            resetRibbon(p, false);
            /* 初始 u 均匀铺开，首帧就是满带，不用等流动聚齐 */
            p.u = i / n;
            ribbon.push(p);
        }
        dust = [];
        var m = Math.round(CFG.dust * scale * CFG.quality);
        for (var j = 0; j < m; j++) {
            dust.push({
                x: Math.random(), y: Math.random(),
                r: rand(0.25, 1.1),
                a: rand(0.08, 0.34),
                vx: rand(-0.006, 0.006), vy: rand(-0.012, -0.002),
                ph: rand(0, Math.PI * 2)
            });
        }
    }

    /* ---------- 尺寸 ---------- */
    function resize() {
        DPR = Math.min(window.devicePixelRatio || 1, CFG.maxDPR);
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = Math.round(W * DPR);
        canvas.height = Math.round(H * DPR);
        canvas.style.width = W + 'px';
        canvas.style.height = H + 'px';
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        initParticles();
        if (reduced) draw(0, true);
    }

    /* ---------- 绘制 ---------- */
    var _pt = { x: 0, y: 0 }, _tg = { x: 1, y: 0 };
    var _res = { x: 0, y: 0 };

    function draw(dt, once) {
        /* 底色：近黑，略带上暖下冷的层次 */
        var bg = ctx.createLinearGradient(0, 0, W * 0.6, H);
        bg.addColorStop(0, '#050509');
        bg.addColorStop(0.55, '#07070c');
        bg.addColorStop(1, '#04050a');
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        ctx.globalCompositeOperation = 'lighter';

        /* 入流光晕（视频里左上角那团亮雾） */
        bezier(0.02, _pt);
        var bloomR = Math.max(W, H) * 0.22;
        var pulse = 0.9 + 0.1 * Math.sin(clock / 2600);
        ctx.globalAlpha = 0.20 * pulse;
        ctx.drawImage(entryBloom, _pt.x * W - bloomR, _pt.y * H - bloomR,
                      bloomR * 2, bloomR * 2);

        /* 尘埃带 */
        var t = clock;
        for (var i = 0; i < ribbon.length; i++) {
            var p = ribbon[i];
            if (!once) {
                p.u += dt * CFG.speed * p.speed;
                if (p.u > 1.25) { resetRibbon(p, false); p.u = -0.05; }
            }
            var u = p.u;
            if (u < 0 || u > 1.25) continue;

            bezier(u, _pt);
            tangent(u, _tg);

            /* 横向扩散：越靠近尾部越宽（对应视频向右下散开） */
            var spread = 5 + Math.pow(Math.max(0, u), 1.45) * Math.min(W, H) * 0.175;
            var off = p.g * spread +
                      Math.sin(t / 1000 * p.freq + p.ph) * p.wob * (0.4 + u);
            var nx = -_tg.y, ny = _tg.x;

            var x = _pt.x * W + nx * off;
            var y = _pt.y * H + ny * off;

            /* 亮度：流头亮、流尾淡 + 慢速闪烁 */
            var head = 0.52 + 0.48 * Math.pow(1 - Math.min(1, u), 0.85);
            var tw = 0.80 + 0.20 * Math.sin(t / 1000 * p.twinkle + p.ph * 2.7);
            var alpha = p.alpha * head * tw;
            if (alpha <= 0.008) continue;

            var s = p.size * (1 - 0.22 * Math.min(1, u)) * (p.bokeh ? 3.0 : 1.25);
            /* 小粒子用锐利贴图，大光斑用大半径贴图，避免放大后糊成一团 */
            var spr = sprites[p.colorIdx][p.bokeh || s > 2.4 ? 2 : (s > 1.2 ? 1 : 0)];
            var drawR = Math.max(1.1, s * 2.6);
            ctx.globalAlpha = Math.min(1, alpha);
            ctx.drawImage(spr, x - drawR, y - drawR, drawR * 2, drawR * 2);
        }

        /* 全域浮尘 */
        for (var k = 0; k < dust.length; k++) {
            var d = dust[k];
            if (!once) {
                d.x += d.vx * dt / 16;
                d.y += d.vy * dt / 16;
                if (d.y < -0.02) { d.y = 1.02; d.x = Math.random(); }
                if (d.x < -0.02) d.x = 1.02;
                if (d.x > 1.02) d.x = -0.02;
            }
            ctx.globalAlpha = d.a * (0.7 + 0.3 * Math.sin(clock / 1400 + d.ph));
            ctx.drawImage(sprites[0][0], d.x * W - d.r, d.y * H - d.r, d.r * 2, d.r * 2);
        }

        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
    }

    /* ---------- 主循环 ---------- */
    function frame(ts) {
        if (!running) return;
        var dt = lastTs ? Math.min(64, ts - lastTs) : 16;   /* 切回来别跳帧 */
        lastTs = ts;
        clock += dt;
        draw(dt, false);
        rafId = window.requestAnimationFrame(frame);
    }

    function start() {
        if (running || reduced) return;
        running = true;
        lastTs = 0;
        rafId = window.requestAnimationFrame(frame);
    }

    function stop() {
        running = false;
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = 0;
    }

    /* ---------- 启动 ---------- */
    function boot() {
        document.body.appendChild(canvas);
        buildSprites();
        resize();

        if (reduced) { draw(0, true); return; }
        start();

        var rt = 0;
        window.addEventListener('resize', function () {
            clearTimeout(rt);
            rt = setTimeout(function () {
                resize();
                if (!running) start();
            }, 200);
        });

        document.addEventListener('visibilitychange', function () {
            if (document.hidden) stop(); else start();
        });
    }

    if (document.body) boot();
    else document.addEventListener('DOMContentLoaded', boot);

    /* 对外接口：便于调试/临时关掉 */
    window.BGParticles = { start: start, stop: stop, resize: resize, config: CFG };
})();
