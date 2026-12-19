const DEFAULT_SHAKE = {
  A: { launchPx: 1.5, slamPx: 3.5, slamRotDeg: 0.25, slamMs: 140, pickPx: 3.0, pickRotDeg: 0.2, pickMs: 120 },
  S: { launchPx: 2.5, slamPx: 7.0, slamRotDeg: 0.65, slamMs: 200, pickPx: 6.0, pickRotDeg: 0.5, pickMs: 180 },
  SS: { launchPx: 4.0, slamPx: 12.0, slamRotDeg: 1.2, slamMs: 280, pickPx: 10.5, pickRotDeg: 1.0, pickMs: 250 },
  SSR: { launchPx: 5.5, slamPx: 18.5, slamRotDeg: 1.85, slamMs: 390, pickPx: 15.0, pickRotDeg: 1.55, pickMs: 360 }
};

const DOCK_SHAKE_PX = { A: 2.5, S: 3.5, SS: 4.8, SSR: 6.0 };
const MAX_PARTICLES = 240;
const MAX_RINGS = 32;
const MAX_BEAMS = 16;
const MAX_FLARES = 24;
const MAX_FLASHES = 8;
const MAX_SPEED_LINES = 8;
const MAX_VORTEX_STREAKS = 64;
const MAX_SHAKES = 12;
const MAX_SHAKE_PX = 22;
const MAX_SHAKE_ROT = 2.2;

export function createCardVfxEngine({ stageEl, arenaEl, fxCanvas, rayCanvas = null, themeConfig }) {
  const fxCtx = fxCanvas.getContext('2d');
  const rayCtx = rayCanvas ? rayCanvas.getContext('2d') : null;
  const tierStyles = themeConfig.card_tiers || {};
  const timings = themeConfig.vfx_timings || {};
  const cardGridEl = arenaEl && typeof arenaEl.querySelector === 'function'
    ? arenaEl.querySelector('#draft-card-grid, .card-grid')
    : null;
  const safeArenaFallback = arenaEl && !(cardGridEl && typeof arenaEl.contains === 'function' && arenaEl.contains(cardGridEl))
    ? arenaEl
    : null;
  const shakeTarget = stageEl || safeArenaFallback || null;

  let particles = [];
  let rings = [];
  let beams = [];
  let flares = [];
  let flashes = [];
  let speedLines = [];
  let vortexStreaks = [];
  let shakes = [];
  let effectTimers = [];

  let pickProjection = null;
  let emberAccum = 0;
  let rayCssW = 1;
  let rayCssH = 1;
  let fxCssW = 1;
  let fxCssH = 1;

  let vfxGen = 0;
  let shakeTime = 0;
  let shakeRafId = 0;
  let lastStepAt = 0;
  let lastFallbackAt = 0;
  let hasActiveCanvas = false;

  const hexRgbCache = new Map();
  const MAX_HEX_CACHE = 128;
  const gradCacheByCtx = new WeakMap();

  function getCtxGradCache(ctx) {
    let m = gradCacheByCtx.get(ctx);
    if (!m) {
      m = new Map();
      gradCacheByCtx.set(ctx, m);
    }
    return m;
  }

  function getUnitPillarGrad(ctx, color) {
    const cache = getCtxGradCache(ctx);
    const key = `p|${color}`;
    let g = cache.get(key);
    if (!g) {
      g = ctx.createLinearGradient(-0.5, 0, 0.5, 0);
      g.addColorStop(0, hexToRgba(color, 0));
      g.addColorStop(0.5, hexToRgba(color, 1));
      g.addColorStop(1, hexToRgba(color, 0));
      if (cache.size >= 128) cache.clear();
      cache.set(key, g);
    }
    return g;
  }

  function getUnitStreakGrad(ctx, color) {
    const cache = getCtxGradCache(ctx);
    const key = `s|${color}`;
    let g = cache.get(key);
    if (!g) {
      g = ctx.createLinearGradient(0, 0, 0, 1);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.35, '#FFFFFF');
      g.addColorStop(0.75, hexToRgba(color, 0.85));
      g.addColorStop(1, 'rgba(255,255,255,0)');
      if (cache.size >= 128) cache.clear();
      cache.set(key, g);
    }
    return g;
  }

  function getUnitRadialGrad(ctx, color, midAlpha = 0.72) {
    const cache = getCtxGradCache(ctx);
    const key = `r|${color}|${midAlpha}`;
    let g = cache.get(key);
    if (!g) {
      g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, '#FFFFFF');
      g.addColorStop(0.45, hexToRgba(color, midAlpha));
      g.addColorStop(1, hexToRgba(color, 0));
      if (cache.size >= 128) cache.clear();
      cache.set(key, g);
    }
    return g;
  }

  function getUnitRayGrad(ctx, color) {
    const cache = getCtxGradCache(ctx);
    const key = `g|${color}`;
    let g = cache.get(key);
    if (!g) {
      g = ctx.createRadialGradient(0, 0, 0.01, 0, 0, 1);
      g.addColorStop(0, '#FFFFFF');
      g.addColorStop(0.28, hexToRgba(color, 0.72));
      g.addColorStop(1, hexToRgba(color, 0));
      if (cache.size >= 128) cache.clear();
      cache.set(key, g);
    }
    return g;
  }

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function pushCapped(arr, item, max) {
    if (arr.length >= max) {
      arr.shift();
    }
    arr.push(item);
  }

  function registerEffectTimer(fn, ms) {
    const id = setTimeout(() => {
      const idx = effectTimers.indexOf(id);
      if (idx >= 0) effectTimers.splice(idx, 1);
      fn();
    }, ms);
    effectTimers.push(id);
    return id;
  }

  function clearEffectTimers() {
    for (let i = 0; i < effectTimers.length; i++) {
      clearTimeout(effectTimers[i]);
    }
    effectTimers = [];
  }

  function parseHexRgb(hex) {
    const raw = String(hex || '#FFFFFF');
    let rgb = hexRgbCache.get(raw);
    if (rgb !== undefined) return rgb;
    let clean = raw.trim();
    if (clean.charCodeAt(0) === 35) clean = clean.slice(1);
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      rgb = (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b))
        ? `${r},${g},${b}`
        : '255,255,255';
    } else {
      rgb = '255,255,255';
    }
    if (hexRgbCache.size >= MAX_HEX_CACHE) {
      hexRgbCache.clear();
    }
    hexRgbCache.set(raw, rgb);
    return rgb;
  }

  function hexToRgba(hex, alpha) {
    const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    return `rgba(${parseHexRgb(hex)},${safeAlpha.toFixed(3)})`;
  }

  function getTierStyle(tier) {
    return tierStyles[tier] || tierStyles.A || { beamColors: ['#FFFFFF'], slamMaxR: 44, slamSparks: 8 };
  }

  function getTierShake(tier) {
    const style = getTierStyle(tier);
    return style.shake || DEFAULT_SHAKE[tier] || DEFAULT_SHAKE.A;
  }

  function getElementCenterInStage(el) {
    if (!el || !stageEl) return { x: fxCssW * 0.5, y: fxCssH * 0.5 };
    const stageRect = stageEl.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return {
      x: r.left - stageRect.left + r.width / 2,
      y: r.top - stageRect.top + r.height / 2,
      w: r.width,
      h: r.height
    };
  }

  function getParticleCap() {
    return (typeof window !== 'undefined' && window.innerWidth < 520) ? 120 : MAX_PARTICLES;
  }

  function pushParticle(p) {
    const cap = getParticleCap();
    while (particles.length >= cap) {
      particles.shift();
    }
    particles.push(p);
  }

  function clearShakeTransform() {
    if (shakeTarget) {
      shakeTarget.style.transform = '';
      shakeTarget.style.willChange = '';
    }
    if (shakeRafId) {
      cancelAnimationFrame(shakeRafId);
      shakeRafId = 0;
    }
  }

  function updateShake(dt) {
    if (!shakeTarget || shakes.length === 0) {
      clearShakeTransform();
      return;
    }

    const dtMs = dt * 1000;
    shakeTime += dt;
    let sumX = 0;
    let sumY = 0;
    let sumRot = 0;

    for (let i = shakes.length - 1; i >= 0; i--) {
      const s = shakes[i];
      s.elapsedMs += dtMs;
      if (s.elapsedMs >= s.durationMs) {
        shakes.splice(i, 1);
        continue;
      }

      const progress = Math.min(1, s.elapsedMs / s.durationMs);
      const decay = Math.pow(1 - progress, 1.8);
      const recoilEnv = Math.pow(1 - Math.min(1, progress / 0.42), 2.0);
      const oscX = (Math.sin(shakeTime * 74 + s.phaseX) + 0.55 * Math.cos(shakeTime * 137 + s.phaseX * 1.3)) / 1.55;
      const oscY = (Math.sin(shakeTime * 74 + s.phaseY) + 0.55 * Math.cos(shakeTime * 137 + s.phaseY * 1.3)) / 1.55;
      const oscR = (Math.sin(shakeTime * 68 + s.phaseRot) + 0.55 * Math.cos(shakeTime * 129 + s.phaseRot * 1.1)) / 1.55;

      sumX += s.px * (s.kickX * recoilEnv * 0.7 + oscX * decay);
      sumY += s.px * (s.kickY * recoilEnv * 0.7 + oscY * decay);
      sumRot += s.rotDeg * oscR * decay;
    }

    if (shakes.length === 0) {
      clearShakeTransform();
      return;
    }

    const mag = Math.hypot(sumX, sumY);
    if (mag > MAX_SHAKE_PX) {
      const scale = MAX_SHAKE_PX / mag;
      sumX *= scale;
      sumY *= scale;
    }
    sumRot = Math.max(-MAX_SHAKE_ROT, Math.min(MAX_SHAKE_ROT, sumRot));

    shakeTarget.style.willChange = 'transform';
    shakeTarget.style.transform = `translate3d(${sumX.toFixed(2)}px, ${sumY.toFixed(2)}px, 0) rotate(${sumRot.toFixed(3)}deg)`;
  }

  function runFallbackShakeRaf(now) {
    shakeRafId = 0;
    if (shakes.length === 0) {
      clearShakeTransform();
      return;
    }
    // Only drive shake here if stepParticles is not actively ticking (>50ms avoids 30fps double-step)
    if (now - lastStepAt > 50) {
      const dt = Math.min(0.05, Math.max(0.001, (now - (lastFallbackAt || now)) / 1000));
      updateShake(dt);
    }
    lastFallbackAt = now;
    if (shakes.length > 0) {
      shakeRafId = requestAnimationFrame(runFallbackShakeRaf);
    } else {
      clearShakeTransform();
    }
  }

  function ensureShakeDriver() {
    if (!shakeRafId && shakes.length > 0 && typeof requestAnimationFrame === 'function') {
      lastFallbackAt = nowMs();
      shakeRafId = requestAnimationFrame(runFallbackShakeRaf);
    }
  }

  function triggerShake({ px = 0, rotDeg = 0, durationMs = 140, kickX = 0, kickY = 0 }) {
    if (!shakeTarget || durationMs <= 0 || (px <= 0 && rotDeg <= 0)) return;
    pushCapped(shakes, {
      px,
      rotDeg,
      kickX,
      kickY,
      elapsedMs: 0,
      durationMs,
      phaseX: Math.random() * Math.PI * 2,
      phaseY: Math.random() * Math.PI * 2,
      phaseRot: Math.random() * Math.PI * 2
    }, MAX_SHAKES);
    shakeTarget.style.willChange = 'transform';
    ensureShakeDriver();
  }

  function resize() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    if (stageEl) {
      const rect = stageEl.getBoundingClientRect();
      const nextW = stageEl.clientWidth || rect.width;
      const nextH = stageEl.clientHeight || rect.height;
      if (nextW >= 1 && nextH >= 1) {
        fxCssW = nextW;
        fxCssH = nextH;
        fxCanvas.width = Math.max(1, Math.round(fxCssW * dpr));
        fxCanvas.height = Math.max(1, Math.round(fxCssH * dpr));
        fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    if (rayCanvas && rayCtx && arenaEl) {
      const aRect = arenaEl.getBoundingClientRect();
      const nextAW = arenaEl.clientWidth || aRect.width;
      const nextAH = arenaEl.clientHeight || aRect.height;
      if (nextAW >= 1 && nextAH >= 1) {
        rayCssW = nextAW;
        rayCssH = nextAH;
        rayCanvas.width = Math.max(1, Math.round(rayCssW * dpr));
        rayCanvas.height = Math.max(1, Math.round(rayCssH * dpr));
        rayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
  }

  function clearPickProjection() {
    pickProjection = null;
    emberAccum = 0;
    if (rayCanvas && rayCtx) {
      rayCtx.clearRect(0, 0, rayCssW, rayCssH);
    }
  }

  function resetEffects() {
    vfxGen += 1;
    clearEffectTimers();
    particles = [];
    rings = [];
    beams = [];
    flares = [];
    flashes = [];
    speedLines = [];
    vortexStreaks = [];
    shakes = [];
    clearShakeTransform();
    clearPickProjection();
    fxCtx.clearRect(0, 0, fxCssW, fxCssH);
    hasActiveCanvas = false;
  }

  function spawnBurstAtPoint(cx, cy, colors, count, options = {}) {
    const {
      includeComets = true,
      includeStars = false,
      includeFoil = false,
      isPrismatic = false,
      speedScale = 1
    } = options;
    const palette = Array.isArray(colors) && colors.length ? colors : ['#FFFFFF'];

    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / Math.max(1, count) + (Math.random() - 0.5) * 0.48;
      const spd = (70 + Math.random() * 190) * speedScale;
      let kind = 'dot';
      const roll = Math.random();
      if (includeFoil && roll < 0.28) {
        kind = 'foil';
      } else if (includeStars && roll < 0.54) {
        kind = 'star';
      } else if (includeComets && roll < 0.82) {
        kind = 'comet';
      }

      pushParticle({
        kind,
        x: cx + (Math.random() - 0.5) * 18,
        y: cy + (Math.random() - 0.5) * 18,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 36,
        size: kind === 'star' ? (4.5 + Math.random() * 4.5) : (3 + Math.random() * 4.5),
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 14,
        color: palette[i % palette.length],
        prismatic: isPrismatic,
        hueOffset: i * 47,
        gravity: kind === 'foil' ? 190 : 250,
        life: 0,
        maxLife: (kind === 'foil' ? 0.54 : 0.42) + Math.random() * 0.28
      });
    }
  }

  function spawnBurstAtElement(el, colors, count, options) {
    const pt = getElementCenterInStage(el);
    spawnBurstAtPoint(pt.x, pt.y, colors, count, options);
  }

  function spawnPreSlamVortex(cx, cy, tier, colors) {
    const count = tier === 'SSR' ? 22 : 14;
    const minR = tier === 'SSR' ? 68 : 54;
    const spanR = tier === 'SSR' ? 42 : 30;
    const duration = tier === 'SSR' ? 0.17 : 0.14;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.28;
      pushCapped(vortexStreaks, {
        cx,
        cy,
        ang,
        swirl: (tier === 'SSR' ? 0.72 : 0.46) * (i % 2 === 0 ? 1 : -1),
        startR: minR + Math.random() * spanR,
        color: colors[i % colors.length],
        width: tier === 'SSR' ? (2.2 + Math.random() * 1.4) : 1.8,
        life: 0,
        maxLife: duration
      }, MAX_VORTEX_STREAKS);
    }
    pushCapped(flares, {
      x: cx,
      y: cy,
      color: colors[0],
      radius: tier === 'SSR' ? 54 : 40,
      life: 0,
      maxLife: duration,
      implode: true
    }, MAX_FLARES);
  }

  function spawnSpeedLines(cx, cy, tier, colors, durationSec) {
    const lineCount = tier === 'SSR' ? 30 : (tier === 'SS' ? 20 : 12);
    const maxDim = Math.hypot(fxCssW, fxCssH) * 0.62;
    const lines = [];
    for (let i = 0; i < lineCount; i++) {
      const ang = (Math.PI * 2 * i) / lineCount + (Math.random() - 0.5) * 0.14;
      lines.push({
        ang,
        innerR: maxDim * (0.42 + Math.random() * 0.22),
        outerR: maxDim * (0.95 + Math.random() * 0.2),
        width: tier === 'SSR' ? (2.0 + Math.random() * 2.5) : (1.5 + Math.random() * 1.6),
        color: tier === 'SSR' ? colors[i % colors.length] : (i % 3 === 0 ? '#FFFFFF' : colors[0])
      });
    }
    pushCapped(speedLines, {
      cx,
      cy,
      lines,
      life: 0,
      maxLife: durationSec
    }, MAX_SPEED_LINES);
  }

  function spawnScreenFlash(tier, colors, durationSec, peakAlpha) {
    pushCapped(flashes, {
      tier,
      colors,
      peakAlpha,
      life: 0,
      maxLife: durationSec,
      huePhase: Math.random() * 360
    }, MAX_FLASHES);
  }

  function spawnSlamRings(cx, cy, tier, style) {
    const colors = style.beamColors || ['#FFFFFF'];
    const baseR = style.slamMaxR || 48;
    pushCapped(rings, {
      x: cx,
      y: cy,
      color: colors[0],
      maxR: baseR,
      lineW: tier === 'SSR' ? 5 : 4,
      life: 0,
      maxLife: tier === 'SSR' ? 0.42 : 0.36,
      chromatic: tier === 'SSR'
    }, MAX_RINGS);
    if (tier === 'S' || tier === 'SS' || tier === 'SSR') {
      pushCapped(rings, {
        x: cx,
        y: cy,
        color: colors[1 % colors.length],
        maxR: baseR * (tier === 'SSR' ? 1.48 : 1.3),
        lineW: 3.2,
        delay: 0.045,
        life: 0,
        maxLife: tier === 'SSR' ? 0.46 : 0.38,
        chromatic: false
      }, MAX_RINGS);
    }
  }

  function spawnLaunchLightFx(vx, vy, tx, ty, tier) {
    const style = getTierStyle(tier);
    const colors = style.beamColors;
    const isSSR = tier === 'SSR';
    const isSS = tier === 'SS';
    const angle = Math.atan2(ty - vy, tx - vx);

    pushCapped(flares, {
      x: vx,
      y: vy,
      ang: angle,
      color: colors[0],
      secondaryColor: colors[1 % colors.length],
      radius: isSSR ? 68 : (isSS ? 54 : 38),
      life: 0,
      maxLife: isSSR ? 0.36 : 0.28,
      directional: true
    }, MAX_FLARES);

    pushCapped(rings, {
      x: vx,
      y: vy,
      color: colors[0],
      maxR: isSSR ? 84 : (isSS ? 66 : 46),
      lineW: isSSR ? 4.5 : 3.5,
      life: 0,
      maxLife: 0.42,
      chromatic: isSSR
    }, MAX_RINGS);

    pushCapped(beams, {
      x0: vx,
      y0: vy,
      x1: tx,
      y1: ty,
      colors,
      width: isSSR ? 14 : (isSS ? 11.5 : 9),
      life: 0,
      maxLife: 0.42
    }, MAX_BEAMS);

    spawnBurstAtPoint(vx, vy, colors, isSSR ? 16 : (isSS ? 12 : 8), {
      includeComets: true,
      includeStars: isSSR || isSS,
      isPrismatic: isSSR,
      speedScale: isSSR ? 1.18 : 1
    });
  }

  function triggerSpinSlamEntry(cardEntries, { isCurrentGen, registerTimer }) {
    const stageRect = stageEl.getBoundingClientRect();
    const arenaRect = arenaEl.getBoundingClientRect();
    const vanishX = arenaRect.left - stageRect.left + arenaRect.width / 2;
    const vanishY = arenaRect.top - stageRect.top + arenaRect.height * 0.36;

    const rests = cardEntries.map(({ wrap }) => {
      const r = wrap.getBoundingClientRect();
      const cx = r.left - stageRect.left + r.width / 2;
      const cy = r.top - stageRect.top + r.height / 2;
      return { cx, cy, dx: vanishX - cx, dy: vanishY - cy };
    });

    cardEntries.forEach(({ wrap }) => {
      wrap.style.transition = 'none';
      wrap.style.opacity = '0';
      wrap.style.transform = '';
    });

    const staggerMs = timings.stagger_ms || 190;
    const spinDeg = timings.spin_degrees || 900;
    const slamRatio = timings.slam_ratio || 0.9;
    let maxDoneMs = 0;

    cardEntries.forEach(({ wrap, card }, idx) => {
      const launchMs = 40 + idx * staggerMs;
      const landTarget = rests[idx];
      const tier = card.tier || 'A';
      const style = getTierStyle(tier);
      const shakeCfg = getTierShake(tier);
      const colors = style.beamColors;
      const isRare = tier === 'SS' || tier === 'SSR';
      const isSPlus = tier === 'S' || isRare;
      const duration = isRare ? (timings.rare_flight_ms || 720) : (timings.normal_flight_ms || 540);
      const spinSign = (idx === cardEntries.length - 1 && idx > 0) ? -1 : 1;
      const inner = wrap.querySelector('.card-inner');

      // Beat 1: Launch tremor + vanish-point flare
      registerTimer(() => {
        if (!isCurrentGen()) return;
        spawnLaunchLightFx(vanishX, vanishY, landTarget.cx, landTarget.cy, tier);
        const dirLen = Math.hypot(landTarget.cx - vanishX, landTarget.cy - vanishY) || 1;
        triggerShake({
          px: shakeCfg.launchPx,
          rotDeg: shakeCfg.slamRotDeg * 0.22,
          durationMs: 110,
          kickX: ((vanishX - landTarget.cx) / dirLen) * 0.45,
          kickY: ((vanishY - landTarget.cy) / dirLen) * 0.45
        });

        wrap.style.opacity = '1';
        wrap.style.transform = '';

        if (typeof wrap.animate === 'function' && inner && typeof inner.animate === 'function') {
          const wrapFrames = isRare
            ? [
                { transform: `translate(${landTarget.dx}px, ${landTarget.dy}px) scale(0.06)`, opacity: 0 },
                { transform: `translate(${(landTarget.dx * 0.06).toFixed(1)}px, -15px) scale(1.18)`, opacity: 1, offset: 0.62 },
                { transform: 'translate(0px, -17px) scale(1.22)', opacity: 1, offset: 0.78 },
                { transform: 'translate(0px, 4px) scale(0.95)', opacity: 1, offset: slamRatio },
                { transform: 'translate(0px, 0px) scale(1)', opacity: 1 }
              ]
            : [
                { transform: `translate(${landTarget.dx}px, ${landTarget.dy}px) scale(0.06)`, opacity: 0 },
                { transform: `translate(${(landTarget.dx * 0.08).toFixed(1)}px, -14px) scale(1.16)`, opacity: 1, offset: 0.62 },
                { transform: 'translate(0px, 3px) scale(0.96)', opacity: 1, offset: slamRatio },
                { transform: 'translate(0px, 0px) scale(1)', opacity: 1 }
              ];

          const innerFrames = isRare
            ? [
                { transform: 'rotateX(26deg) rotateY(0deg)' },
                { transform: `rotateX(16deg) rotateY(${spinSign * Math.round(spinDeg * 0.85)}deg)`, offset: 0.62 },
                { transform: `rotateX(10deg) rotateY(${spinSign * Math.round(spinDeg * 0.9)}deg)`, offset: 0.78 },
                { transform: `rotateX(-12deg) rotateY(${spinSign * spinDeg}deg)`, offset: slamRatio },
                { transform: `rotateX(0deg) rotateY(${spinSign * spinDeg}deg)` }
              ]
            : [
                { transform: 'rotateX(26deg) rotateY(0deg)' },
                { transform: `rotateX(12deg) rotateY(${spinSign * Math.round(spinDeg * 0.7)}deg)`, offset: 0.62 },
                { transform: `rotateX(-10deg) rotateY(${spinSign * spinDeg}deg)`, offset: slamRatio },
                { transform: `rotateX(0deg) rotateY(${spinSign * spinDeg}deg)` }
              ];

          wrap.animate(wrapFrames, { duration, easing: 'linear', fill: 'none' });
          const spinAnim = inner.animate(innerFrames, { duration, easing: 'linear', fill: 'none' });
          spinAnim.onfinish = () => {
            if (isCurrentGen()) wrap.classList.add('is-flipped');
          };
        } else {
          wrap.classList.add('is-flipped');
        }
      }, launchMs);

      // Beat 1.5: Pre-Slam Charge vortex + micro-rumble during mid-air hover (SS/SSR)
      if (isRare) {
        registerTimer(() => {
          if (!isCurrentGen()) return;
          const hoverPt = getElementCenterInStage(wrap);
          spawnPreSlamVortex(hoverPt.x, hoverPt.y, tier, colors);
          triggerShake({
            px: tier === 'SSR' ? 3.8 : 2.1,
            rotDeg: tier === 'SSR' ? 0.35 : 0.18,
            durationMs: 130,
            kickX: 0,
            kickY: -0.35
          });
        }, launchMs + Math.round(duration * 0.68));
      }

      // Beat 2: Card Slam Impact
      const slamAt = launchMs + Math.round(duration * slamRatio);
      maxDoneMs = Math.max(maxDoneMs, launchMs + duration);
      registerTimer(() => {
        if (!isCurrentGen()) return;
        wrap.classList.add('is-flipped');

        const horizBias = ((landTarget.cx / Math.max(1, fxCssW)) - 0.5) * 0.5;
        triggerShake({
          px: shakeCfg.slamPx,
          rotDeg: shakeCfg.slamRotDeg,
          durationMs: shakeCfg.slamMs,
          kickX: horizBias,
          kickY: 0.75
        });

        spawnSlamRings(landTarget.cx, landTarget.cy, tier, style);
        spawnBurstAtPoint(landTarget.cx, landTarget.cy, colors, style.slamSparks || 12, {
          includeComets: true,
          includeStars: isSPlus,
          includeFoil: isRare,
          isPrismatic: tier === 'SSR',
          speedScale: tier === 'SSR' ? 1.32 : (tier === 'SS' ? 1.15 : 1)
        });

        if (tier === 'SSR') {
          spawnScreenFlash('SSR', colors, 0.34, 0.38);
          spawnSpeedLines(landTarget.cx, landTarget.cy, 'SSR', colors, 0.32);
        } else if (tier === 'SS') {
          spawnScreenFlash('SS', colors, 0.25, 0.24);
          spawnSpeedLines(landTarget.cx, landTarget.cy, 'SS', colors, 0.23);
        } else if (tier === 'S') {
          spawnScreenFlash('S', colors, 0.18, 0.12);
        }
      }, slamAt);
    });

    return maxDoneMs;
  }

  function triggerPickProjection(cardEl, tier, { persist = false } = {}) {
    const style = getTierStyle(tier);
    const shakeCfg = getTierShake(tier);
    const cfg = style.pickRays || {
      rayCount: 4,
      pillarWidth: 52,
      scrimAlpha: 0.34,
      rayAlpha: 0.44,
      rayDuration: 0.65,
      spinSpeed: 0.14,
      raySpread: 0.34,
      ringCount: 1,
      pickSparks: 10
    };
    const colors = style.beamColors || ['#FFFFFF'];

    const refEl = rayCanvas ? arenaEl : stageEl;
    const refRect = refEl.getBoundingClientRect();
    const stageRect = stageEl.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();

    const cx = cardRect.left - refRect.left + cardRect.width / 2;
    const cy = cardRect.top - refRect.top + cardRect.height / 2;
    const fxCx = cardRect.left - stageRect.left + cardRect.width / 2;
    const fxCy = cardRect.top - stageRect.top + cardRect.height / 2;

    pickProjection = {
      cx,
      cy,
      fxCx,
      fxCy,
      cardW: cardRect.width,
      cardH: cardRect.height,
      pillarW: cfg.pillarWidth || 72,
      tier,
      colors,
      cfg,
      life: 0,
      maxLife: cfg.rayDuration || 0.75,
      persist
    };
    emberAccum = 0;

    // Beat 3: Pick Projection vertical drop shake + shockwave + speed lines
    triggerShake({
      px: shakeCfg.pickPx,
      rotDeg: shakeCfg.pickRotDeg,
      durationMs: shakeCfg.pickMs,
      kickX: 0,
      kickY: 0.9
    });

    const ringCount = Math.max(1, cfg.ringCount || 1);
    for (let i = 0; i < ringCount; i++) {
      pushCapped(rings, {
        x: fxCx,
        y: fxCy,
        color: colors[i % colors.length],
        maxR: (style.slamMaxR || 48) + 24 + i * 26,
        lineW: tier === 'SSR' ? 4.4 : 3.5,
        delay: i * 0.08,
        life: 0,
        maxLife: 0.46 + i * 0.08,
        chromatic: tier === 'SSR' && i === 0
      }, MAX_RINGS);
    }

    const isRare = tier === 'SS' || tier === 'SSR';
    const isSPlus = tier === 'S' || isRare;
    spawnBurstAtPoint(fxCx, fxCy, colors, cfg.pickSparks || 16, {
      includeComets: true,
      includeStars: isSPlus,
      includeFoil: isRare,
      isPrismatic: tier === 'SSR',
      speedScale: isRare ? 1.22 : 1
    });

    spawnSpeedLines(fxCx, fxCy, tier, colors, tier === 'SSR' ? 0.30 : (tier === 'SS' ? 0.24 : 0.18));
    if (isRare) {
      spawnScreenFlash(tier, colors, tier === 'SSR' ? 0.30 : 0.22, tier === 'SSR' ? 0.30 : 0.18);
    }
  }

  function flyCardToSlot(cardEl, targetSlotEl, card, onLand) {
    const tier = card.tier || 'A';
    const style = getTierStyle(tier);
    const fromRect = cardEl.getBoundingClientRect();
    const toRect = targetSlotEl.getBoundingClientRect();
    const flyDelay = timings.pick_fly_delay_ms || 140;
    const myGen = vfxGen;

    registerEffectTimer(() => {
      if (myGen !== vfxGen) return;

      spawnBurstAtElement(cardEl, style.beamColors, 22, {
        includeComets: true,
        includeStars: tier !== 'A',
        isPrismatic: tier === 'SSR'
      });

      const flyer = document.createElement('div');
      flyer.className = 'arena-card-flyer';
      flyer.style.background = style.cardBg;
      flyer.textContent = card.name;
      flyer.style.left = `${fromRect.left + fromRect.width / 2 - 42}px`;
      flyer.style.top = `${fromRect.top + fromRect.height / 2 - 14}px`;
      document.body.appendChild(flyer);

      const dx = (toRect.left + toRect.width / 2) - (fromRect.left + fromRect.width / 2);
      const dy = (toRect.top + toRect.height / 2) - (fromRect.top + fromRect.height / 2);

      if (typeof flyer.animate === 'function') {
        const anim = flyer.animate([
          { transform: 'translate(0px, 0px) scale(1.15)', opacity: 1 },
          { transform: `translate(${dx * 0.6}px, ${dy * 0.6 - 18}px) scale(0.92)`, opacity: 0.96 },
          { transform: `translate(${dx}px, ${dy}px) scale(0.65)`, opacity: 0.25 }
        ], {
          duration: 340,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'forwards'
        });
        anim.onfinish = () => flyer.remove();
        anim.oncancel = () => flyer.remove();
      } else {
        flyer.remove();
      }

      // Beat 4: Dock Snap micro-recoil + radial spark burst at target slot
      registerEffectTimer(() => {
        if (myGen !== vfxGen) return;
        const slotPt = getElementCenterInStage(targetSlotEl);
        const dockPx = DOCK_SHAKE_PX[tier] || 2.5;
        triggerShake({
          px: dockPx,
          rotDeg: dockPx * 0.08,
          durationMs: tier === 'SSR' ? 160 : 120,
          kickX: 0.25,
          kickY: -0.75
        });
        pushCapped(rings, {
          x: slotPt.x,
          y: slotPt.y,
          color: style.beamColors[0],
          maxR: tier === 'SSR' ? 40 : 28,
          lineW: 3,
          life: 0,
          maxLife: 0.28,
          chromatic: tier === 'SSR'
        }, MAX_RINGS);
        spawnBurstAtPoint(slotPt.x, slotPt.y, style.beamColors, tier === 'SSR' ? 18 : 12, {
          includeComets: true,
          includeStars: tier !== 'A',
          isPrismatic: tier === 'SSR',
          speedScale: 0.85
        });
        if (onLand) onLand();
      }, 320);
    }, flyDelay);
  }

  function drawPickProjection(dt) {
    if (rayCtx) {
      rayCtx.clearRect(0, 0, rayCssW, rayCssH);
    }
    if (!pickProjection) return;

    const ctx = rayCtx || fxCtx;
    const w = rayCtx ? rayCssW : fxCssW;
    const h = rayCtx ? rayCssH : fxCssH;
    const proj = pickProjection;
    proj.life += dt;

    const cfg = proj.cfg;
    const rise = Math.min(1, proj.life / 0.11);
    const decayT = Math.min(1, Math.max(0, (proj.life - 0.11) / Math.max(0.2, proj.maxLife - 0.11)));
    const burstEnv = rise * (1 - Math.pow(decayT, 1.45));
    const sustainRamp = Math.min(1, proj.life / 0.18);
    const baseSustain = proj.persist ? 0.76 : 0.48;
    const sustainEnv = sustainRamp * (baseSustain + 0.08 * Math.sin(proj.life * 4.6));
    const env = Math.max(burstEnv, sustainEnv);
    const rayAlpha = (cfg.rayAlpha || 0.6) * env;

    // Layer A: Vertical ascending light pillar (reuses cached unit gradients)
    const pillarW = (cfg.pillarWidth || 72) * (0.86 + 0.36 * burstEnv);
    if (proj.tier === 'SSR') {
      const subOffsets = [-0.28, 0, 0.28];
      const subW = pillarW * 0.62;
      const subAlpha = Math.max(0, Math.min(1, rayAlpha * 0.58));
      for (let idx = 0; idx < subOffsets.length; idx++) {
        const subX = proj.cx + subOffsets[idx] * pillarW;
        const c = proj.colors[idx % proj.colors.length];
        ctx.save();
        ctx.translate(subX, 0);
        ctx.scale(subW, 1);
        ctx.globalAlpha = subAlpha;
        ctx.fillStyle = getUnitPillarGrad(ctx, c);
        ctx.fillRect(-0.5, 0, 1, h);
        ctx.restore();
      }
    } else {
      const mainC = proj.colors[0];
      ctx.save();
      ctx.translate(proj.cx, 0);
      ctx.scale(pillarW, 1);
      ctx.globalAlpha = Math.max(0, Math.min(1, rayAlpha * 0.62));
      ctx.fillStyle = getUnitPillarGrad(ctx, mainC);
      ctx.fillRect(-0.5, 0, 1, h);
      ctx.restore();
    }

    // Center white-hot core pillar
    const coreW = pillarW * 0.34;
    ctx.save();
    ctx.translate(proj.cx, 0);
    ctx.scale(coreW, 1);
    ctx.globalAlpha = Math.max(0, Math.min(0.9, rayAlpha * 0.88));
    ctx.fillStyle = getUnitPillarGrad(ctx, '#FFFFFF');
    ctx.fillRect(-0.5, 0, 1, h);
    ctx.restore();

    // Shimmering vertical core streaks inside pillar
    const streakCount = proj.tier === 'SSR' ? 6 : (proj.tier === 'SS' ? 4 : 2);
    ctx.save();
    ctx.scale(1, h);
    for (let i = 0; i < streakCount; i++) {
      const sway = Math.sin(proj.life * (3.1 + i * 0.9) + i * 1.7);
      const sx = proj.cx + sway * pillarW * 0.36;
      const sw = 1.6 + (i % 2) * 1.2;
      const streakAlpha = rayAlpha * (0.35 + 0.3 * (0.5 + 0.5 * Math.cos(proj.life * 5.2 + i * 2.1)));
      ctx.globalAlpha = Math.max(0, Math.min(1, streakAlpha));
      ctx.fillStyle = getUnitStreakGrad(ctx, proj.colors[i % proj.colors.length]);
      ctx.fillRect(sx - sw / 2, 0, sw, 1);
    }
    ctx.restore();

    // Glowing ground landing oval beneath picked card
    const groundY = Math.min(h - 6, proj.cy + proj.cardH * 0.48);
    const ovalRx = Math.max(1, Math.max(proj.cardW * 0.72, pillarW * 0.78) * (0.94 + 0.14 * burstEnv));
    const ovalRy = Math.max(10, ovalRx * 0.24);
    ctx.save();
    ctx.translate(proj.cx, groundY);
    ctx.scale(ovalRx, ovalRy);
    ctx.globalAlpha = Math.max(0, Math.min(0.9, rayAlpha * 0.9));
    ctx.fillStyle = getUnitRadialGrad(ctx, proj.colors[0], 0.72);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Layer B: Rotating radial god-rays
    const rayCount = Math.max(2, cfg.rayCount || 4);
    const maxRadius = Math.hypot(w, h) * 0.92;
    const halfSpread = ((Math.PI * 2) / rayCount) * (cfg.raySpread || 0.45) * 0.5;
    const baseAngle = proj.life * (cfg.spinSpeed || 0.2);

    ctx.save();
    ctx.translate(proj.cx, proj.cy);
    ctx.scale(maxRadius, maxRadius);
    ctx.globalAlpha = Math.max(0, Math.min(0.95, rayAlpha * 0.92));
    for (let i = 0; i < rayCount; i++) {
      const ang = baseAngle + (Math.PI * 2 * i) / rayCount;
      const color = proj.tier === 'SSR'
        ? proj.colors[i % proj.colors.length]
        : proj.colors[i % Math.min(2, proj.colors.length)];
      ctx.fillStyle = getUnitRayGrad(ctx, color);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(ang - halfSpread), Math.sin(ang - halfSpread));
      ctx.lineTo(Math.cos(ang + halfSpread), Math.sin(ang + halfSpread));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Layer C: Card-back halo glow
    const haloR = Math.max(proj.cardW, proj.cardH) * (0.85 + 0.25 * burstEnv);
    ctx.save();
    ctx.translate(proj.cx, proj.cy);
    ctx.scale(haloR, haloR);
    ctx.globalAlpha = Math.max(0, Math.min(0.92, rayAlpha));
    ctx.fillStyle = getUnitRadialGrad(ctx, proj.colors[0], 0.65);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Rising glowing embers inside the beam for SS/SSR
    if (proj.tier === 'SS' || proj.tier === 'SSR') {
      const rate = proj.tier === 'SSR' ? 28 : 16;
      emberAccum += dt * rate;
      while (emberAccum >= 1) {
        emberAccum -= 1;
        const spreadX = (Math.random() - 0.5) * (proj.pillarW * 0.72);
        pushParticle({
          kind: 'ember',
          x: proj.fxCx + spreadX,
          y: proj.fxCy + proj.cardH * 0.45 - Math.random() * 18,
          vx: (Math.random() - 0.5) * 18,
          vy: -(75 + Math.random() * 95),
          swayPhase: Math.random() * Math.PI * 2,
          size: 2.2 + Math.random() * 2.8,
          color: proj.colors[Math.floor(Math.random() * proj.colors.length)],
          life: 0,
          maxLife: 0.65 + Math.random() * 0.45
        });
      }
    }
  }

  function drawFlashes(dt) {
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      f.life += dt;
      if (f.life >= f.maxLife) {
        flashes.splice(i, 1);
        continue;
      }
      const t = f.life / f.maxLife;
      const env = Math.pow(1 - t, 1.75) * f.peakAlpha;

      fxCtx.save();
      fxCtx.globalCompositeOperation = 'lighter';
      if (f.tier === 'SSR') {
        const g = fxCtx.createLinearGradient(0, 0, fxCssW, fxCssH);
        const shift = (f.huePhase + t * 180) % 360;
        g.addColorStop(0, `hsla(${shift}, 95%, 65%, ${(env * 0.55).toFixed(3)})`);
        g.addColorStop(0.5, `hsla(${(shift + 110) % 360}, 95%, 68%, ${(env * 0.65).toFixed(3)})`);
        g.addColorStop(1, `hsla(${(shift + 220) % 360}, 95%, 65%, ${(env * 0.55).toFixed(3)})`);
        fxCtx.fillStyle = g;
        fxCtx.fillRect(0, 0, fxCssW, fxCssH);
      } else {
        const baseColor = f.colors[0] || '#FACC15';
        fxCtx.fillStyle = hexToRgba(baseColor, env * 0.42);
        fxCtx.fillRect(0, 0, fxCssW, fxCssH);
      }

      // Colored perimeter vignette
      const cx = fxCssW * 0.5;
      const cy = fxCssH * 0.5;
      const outerR = Math.hypot(cx, cy);
      const vg = fxCtx.createRadialGradient(cx, cy, outerR * 0.35, cx, cy, outerR);
      const edgeColor = f.tier === 'SSR'
        ? `hsla(${(f.huePhase + t * 240) % 360}, 95%, 62%, ${(env * 0.92).toFixed(3)})`
        : hexToRgba(f.colors[0] || '#FACC15', env * 0.85);
      vg.addColorStop(0, 'rgba(255,255,255,0)');
      vg.addColorStop(1, edgeColor);
      fxCtx.fillStyle = vg;
      fxCtx.fillRect(0, 0, fxCssW, fxCssH);
      fxCtx.restore();
    }
  }

  function drawSpeedLines(dt) {
    for (let i = speedLines.length - 1; i >= 0; i--) {
      const s = speedLines[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        speedLines.splice(i, 1);
        continue;
      }
      const t = s.life / s.maxLife;
      const alpha = Math.pow(1 - t, 1.55) * 0.85;
      const push = t * 24;

      fxCtx.save();
      fxCtx.globalCompositeOperation = 'lighter';
      fxCtx.lineCap = 'round';
      for (let j = 0; j < s.lines.length; j++) {
        const ln = s.lines[j];
        const r0 = ln.innerR + push;
        const r1 = ln.outerR + push;
        fxCtx.strokeStyle = hexToRgba(ln.color, alpha);
        fxCtx.lineWidth = ln.width * (1 - t * 0.45);
        fxCtx.beginPath();
        fxCtx.moveTo(s.cx + Math.cos(ln.ang) * r0, s.cy + Math.sin(ln.ang) * r0);
        fxCtx.lineTo(s.cx + Math.cos(ln.ang) * r1, s.cy + Math.sin(ln.ang) * r1);
        fxCtx.stroke();
      }
      fxCtx.restore();
    }
  }

  function drawFlaresAndVortex(dt) {
    if (flares.length === 0 && vortexStreaks.length === 0) return;

    fxCtx.save();
    fxCtx.globalCompositeOperation = 'lighter';

    for (let i = flares.length - 1; i >= 0; i--) {
      const fl = flares[i];
      fl.life += dt;
      if (fl.life >= fl.maxLife) {
        flares.splice(i, 1);
        continue;
      }
      const t = fl.life / fl.maxLife;
      const alpha = fl.implode ? Math.sin(t * Math.PI) * 0.85 : Math.pow(1 - t, 1.5) * 0.92;
      const rad = Math.max(1, fl.implode ? fl.radius * (1 - t * 0.65) : fl.radius * (0.45 + t * 0.75));

      fxCtx.save();
      fxCtx.translate(fl.x, fl.y);
      fxCtx.globalAlpha = Math.max(0, Math.min(1, alpha));
      fxCtx.scale(rad, rad);
      fxCtx.fillStyle = getUnitRadialGrad(fxCtx, fl.color, 0.72);
      fxCtx.beginPath();
      fxCtx.arc(0, 0, 1, 0, Math.PI * 2);
      fxCtx.fill();

      if (fl.directional) {
        fxCtx.scale(1 / rad, 1 / rad);
        fxCtx.rotate(fl.ang || 0);
        fxCtx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.85));
        fxCtx.fillStyle = '#FFFFFF';
        fxCtx.beginPath();
        fxCtx.moveTo(-rad * 0.4, 0);
        fxCtx.lineTo(0, -4.5);
        fxCtx.lineTo(rad * 1.45, 0);
        fxCtx.lineTo(0, 4.5);
        fxCtx.closePath();
        fxCtx.fill();
      }
      fxCtx.restore();
    }

    fxCtx.lineCap = 'round';
    for (let i = vortexStreaks.length - 1; i >= 0; i--) {
      const v = vortexStreaks[i];
      v.life += dt;
      if (v.life >= v.maxLife) {
        vortexStreaks.splice(i, 1);
        continue;
      }
      const t = v.life / v.maxLife;
      const headR = v.startR * (1 - Math.pow(t, 1.4));
      const tailR = v.startR * (1 - Math.pow(Math.max(0, t - 0.32), 1.4));
      const angHead = v.ang + v.swirl * t;
      const angTail = v.ang + v.swirl * Math.max(0, t - 0.32);

      const hx = v.cx + Math.cos(angHead) * headR;
      const hy = v.cy + Math.sin(angHead) * headR;
      const tx = v.cx + Math.cos(angTail) * tailR;
      const ty = v.cy + Math.sin(angTail) * tailR;
      const mx = (tx + hx) * 0.5;
      const my = (ty + hy) * 0.5;

      fxCtx.globalAlpha = 0.55;
      fxCtx.strokeStyle = v.color;
      fxCtx.lineWidth = v.width * 0.65;
      fxCtx.beginPath();
      fxCtx.moveTo(tx, ty);
      fxCtx.lineTo(mx, my);
      fxCtx.stroke();

      fxCtx.globalAlpha = 0.95;
      fxCtx.strokeStyle = '#FFFFFF';
      fxCtx.lineWidth = v.width;
      fxCtx.beginPath();
      fxCtx.moveTo(mx, my);
      fxCtx.lineTo(hx, hy);
      fxCtx.stroke();
    }

    fxCtx.restore();
  }

  function drawRings(dt) {
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      if (r.delay && r.delay > 0) {
        r.delay -= dt;
        continue;
      }
      r.life += dt;
      if (r.life >= r.maxLife) {
        rings.splice(i, 1);
        continue;
      }
      const t = r.life / r.maxLife;
      const rad = 8 + r.maxR * (1 - Math.pow(1 - t, 3));
      const baseAlpha = (1 - t) * 0.88;
      const lineW = (r.lineW || 4) * (1 - t) + 1;

      fxCtx.save();
      if (r.chromatic && t < 0.58) {
        const splitAlpha = baseAlpha * (1 - t / 0.58) * 0.78;
        fxCtx.globalCompositeOperation = 'lighter';
        fxCtx.lineWidth = Math.max(1.2, lineW * 0.72);
        fxCtx.strokeStyle = hexToRgba('#FF5A1F', splitAlpha);
        fxCtx.beginPath();
        fxCtx.arc(r.x - 3, r.y, rad, 0, Math.PI * 2);
        fxCtx.stroke();

        fxCtx.strokeStyle = hexToRgba('#38BDF8', splitAlpha);
        fxCtx.beginPath();
        fxCtx.arc(r.x + 3, r.y, rad, 0, Math.PI * 2);
        fxCtx.stroke();
      }

      fxCtx.globalCompositeOperation = 'source-over';
      fxCtx.globalAlpha = baseAlpha;
      fxCtx.strokeStyle = r.color;
      fxCtx.lineWidth = lineW;
      fxCtx.beginPath();
      fxCtx.arc(r.x, r.y, rad, 0, Math.PI * 2);
      fxCtx.stroke();
      fxCtx.restore();
    }
  }

  function drawBeams(dt) {
    for (let i = beams.length - 1; i >= 0; i--) {
      const b = beams[i];
      b.life += dt;
      if (b.life >= b.maxLife) {
        beams.splice(i, 1);
        continue;
      }
      const t = b.life / b.maxLife;
      const headT = Math.min(1, t * 1.25);
      const tailT = Math.max(0, t * 1.25 - 0.55);
      const hx = b.x0 + (b.x1 - b.x0) * headT;
      const hy = b.y0 + (b.y1 - b.y0) * headT;
      const tx = b.x0 + (b.x1 - b.x0) * tailT;
      const ty = b.y0 + (b.y1 - b.y0) * tailT;

      const grad = fxCtx.createLinearGradient(tx, ty, hx, hy);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.55, b.colors[0]);
      grad.addColorStop(1, '#FFFFFF');

      fxCtx.save();
      fxCtx.globalAlpha = 1 - t * 0.7;
      fxCtx.strokeStyle = grad;
      fxCtx.lineWidth = (b.width || 10) * (1 - t * 0.5);
      fxCtx.lineCap = 'round';
      fxCtx.beginPath();
      fxCtx.moveTo(tx, ty);
      fxCtx.lineTo(hx, hy);
      fxCtx.stroke();

      fxCtx.fillStyle = '#FFFFFF';
      fxCtx.beginPath();
      fxCtx.arc(hx, hy, 5.5 * (1 - t * 0.4), 0, Math.PI * 2);
      fxCtx.fill();
      fxCtx.restore();
    }
  }

  function drawStarShape(ctx, size) {
    const outer = size;
    const inner = size * 0.34;
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const r = k % 2 === 0 ? outer : inner;
      const a = (Math.PI * k) / 4;
      const sx = Math.cos(a) * r;
      const sy = Math.sin(a) * r;
      if (k === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
  }

  function drawParticles(dt) {
    if (particles.length === 0) return;
    fxCtx.lineCap = 'round';
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }

      if (p.kind === 'ember') {
        p.x += (p.vx + Math.sin(p.life * 8 + p.swayPhase) * 26) * dt;
        p.y += p.vy * dt;
      } else {
        p.vy += (p.gravity || 260) * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.rotSpeed) p.rot += p.rotSpeed * dt;
      }

      const t = p.life / p.maxLife;
      const alpha = Math.max(0, Math.min(1, p.kind === 'ember' ? Math.sin(t * Math.PI) * 0.92 : (1 - t)));
      const color = p.prismatic
        ? `hsl(${((p.hueOffset || 0) + p.life * 320) % 360}, 95%, 64%)`
        : p.color;

      if (p.kind === 'comet') {
        const tailX = p.x - p.vx * 0.036;
        const tailY = p.y - p.vy * 0.036;
        const midX = (tailX + p.x) * 0.5;
        const midY = (tailY + p.y) * 0.5;
        const baseW = Math.max(1.5, p.size * 0.58);

        fxCtx.globalAlpha = alpha * 0.42;
        fxCtx.strokeStyle = color;
        fxCtx.lineWidth = baseW * 0.55;
        fxCtx.beginPath();
        fxCtx.moveTo(tailX, tailY);
        fxCtx.lineTo(midX, midY);
        fxCtx.stroke();

        fxCtx.globalAlpha = alpha;
        fxCtx.lineWidth = baseW;
        fxCtx.beginPath();
        fxCtx.moveTo(midX, midY);
        fxCtx.lineTo(p.x, p.y);
        fxCtx.stroke();

        fxCtx.fillStyle = '#FFFFFF';
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * 0.36, 0, Math.PI * 2);
        fxCtx.fill();
      } else if (p.kind === 'star') {
        fxCtx.save();
        fxCtx.globalAlpha = alpha;
        fxCtx.translate(p.x, p.y);
        fxCtx.rotate(p.rot);
        fxCtx.fillStyle = color;
        fxCtx.strokeStyle = '#18181B';
        fxCtx.lineWidth = 1.1;
        drawStarShape(fxCtx, p.size);
        fxCtx.fill();
        fxCtx.stroke();

        fxCtx.fillStyle = '#FFFFFF';
        drawStarShape(fxCtx, p.size * 0.45);
        fxCtx.fill();
        fxCtx.restore();
      } else if (p.kind === 'foil') {
        const tumble = Math.cos(p.rot * 1.7);
        const w = Math.max(1.4, p.size * 1.15 * Math.abs(tumble));
        const h = p.size * 1.35;
        fxCtx.save();
        fxCtx.globalAlpha = alpha;
        fxCtx.translate(p.x, p.y);
        fxCtx.rotate(p.rot);
        fxCtx.fillStyle = color;
        fxCtx.strokeStyle = '#18181B';
        fxCtx.lineWidth = 1.1;
        fxCtx.fillRect(-w / 2, -h / 2, w, h);
        fxCtx.strokeRect(-w / 2, -h / 2, w, h);
        if (Math.abs(tumble) > 0.72) {
          fxCtx.fillStyle = 'rgba(255,255,255,0.72)';
          fxCtx.fillRect(-w * 0.3, -h * 0.3, w * 0.6, h * 0.6);
        }
        fxCtx.restore();
      } else if (p.kind === 'ember') {
        fxCtx.save();
        fxCtx.globalAlpha = alpha;
        fxCtx.globalCompositeOperation = 'lighter';
        fxCtx.fillStyle = p.color;
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * 0.8, 0, Math.PI * 2);
        fxCtx.fill();
        fxCtx.fillStyle = '#FFFFFF';
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * 0.34, 0, Math.PI * 2);
        fxCtx.fill();
        fxCtx.restore();
      } else {
        fxCtx.globalAlpha = alpha;
        fxCtx.fillStyle = color;
        fxCtx.strokeStyle = '#18181B';
        fxCtx.lineWidth = 1.4;
        fxCtx.beginPath();
        fxCtx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
        fxCtx.fill();
        fxCtx.stroke();
      }
    }
    fxCtx.globalAlpha = 1;
  }

  function stepParticles(dt) {
    const safeDt = Number.isFinite(dt) ? Math.min(0.05, Math.max(0, dt)) : 0.016;
    lastStepAt = nowMs();
    if (shakes.length > 0) {
      updateShake(safeDt);
    }

    const isIdle = !pickProjection
      && particles.length === 0
      && rings.length === 0
      && beams.length === 0
      && flares.length === 0
      && flashes.length === 0
      && speedLines.length === 0
      && vortexStreaks.length === 0;
    if (isIdle) {
      if (hasActiveCanvas) {
        fxCtx.clearRect(0, 0, fxCssW, fxCssH);
        if (rayCtx) rayCtx.clearRect(0, 0, rayCssW, rayCssH);
        hasActiveCanvas = false;
      }
      return;
    }

    hasActiveCanvas = true;
    fxCtx.clearRect(0, 0, fxCssW, fxCssH);
    drawPickProjection(safeDt);
    drawFlashes(safeDt);
    drawSpeedLines(safeDt);
    drawFlaresAndVortex(safeDt);
    drawRings(safeDt);
    drawBeams(safeDt);
    drawParticles(safeDt);
  }

  return {
    resize,
    resetEffects,
    spawnBurstAtPoint,
    spawnBurstAtElement,
    triggerSpinSlamEntry,
    triggerPickProjection,
    clearPickProjection,
    flyCardToSlot,
    stepParticles
  };
}
