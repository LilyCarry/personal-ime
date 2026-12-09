export function createCardVfxEngine({ stageEl, arenaEl, fxCanvas, rayCanvas = null, themeConfig }) {
  const fxCtx = fxCanvas.getContext('2d');
  const rayCtx = rayCanvas ? rayCanvas.getContext('2d') : null;
  const tierStyles = themeConfig.card_tiers;
  const timings = themeConfig.vfx_timings;

  let particles = [];
  let rings = [];
  let beams = [];
  let pickProjection = null;
  let rayCssW = 1;
  let rayCssH = 1;

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#FFFFFF').replace('#', '');
    if (clean.length !== 6) return `rgba(255,255,255,${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
  }

  function resize() {
    const rect = stageEl.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fxCanvas.width = Math.max(1, Math.round(rect.width * dpr));
    fxCanvas.height = Math.max(1, Math.round(rect.height * dpr));
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (rayCanvas && rayCtx) {
      const aRect = arenaEl.getBoundingClientRect();
      rayCssW = Math.max(1, aRect.width);
      rayCssH = Math.max(1, aRect.height);
      rayCanvas.width = Math.max(1, Math.round(rayCssW * dpr));
      rayCanvas.height = Math.max(1, Math.round(rayCssH * dpr));
      rayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function clearPickProjection() {
    pickProjection = null;
    if (rayCanvas && rayCtx) {
      rayCtx.clearRect(0, 0, rayCssW, rayCssH);
    }
  }

  function resetEffects() {
    particles = [];
    rings = [];
    beams = [];
    clearPickProjection();
  }

  function spawnBurstAtPoint(cx, cy, colors, count) {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const spd = 65 + Math.random() * 175;
      particles.push({
        x: cx + (Math.random() - 0.5) * 20,
        y: cy + (Math.random() - 0.5) * 20,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 30,
        size: 3 + Math.random() * 4.5,
        color: colors[i % colors.length],
        life: 0,
        maxLife: 0.42 + Math.random() * 0.3
      });
    }
  }

  function spawnBurstAtElement(el, colors, count) {
    const stageRect = stageEl.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    spawnBurstAtPoint(
      r.left - stageRect.left + r.width / 2,
      r.top - stageRect.top + r.height / 2,
      colors,
      count
    );
  }

  function spawnLaunchLightFx(vx, vy, tx, ty, tier) {
    const style = tierStyles[tier] || tierStyles.A;
    const colors = style.beamColors;
    rings.push({
      x: vx,
      y: vy,
      color: colors[0],
      maxR: tier === 'SSR' ? 76 : (tier === 'SS' ? 62 : 46),
      life: 0,
      maxLife: 0.42
    });
    beams.push({
      x0: vx,
      y0: vy,
      x1: tx,
      y1: ty,
      colors,
      life: 0,
      maxLife: 0.42
    });
    spawnBurstAtPoint(vx, vy, colors, tier === 'SSR' ? 14 : 8);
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
      const style = tierStyles[card.tier] || tierStyles.A;
      const colors = style.beamColors;
      const isRare = card.tier === 'SS' || card.tier === 'SSR';
      const duration = isRare ? (timings.rare_flight_ms || 720) : (timings.normal_flight_ms || 540);
      const spinSign = (idx === cardEntries.length - 1 && idx > 0) ? -1 : 1;
      const inner = wrap.querySelector('.card-inner');

      registerTimer(() => {
        if (!isCurrentGen()) return;
        spawnLaunchLightFx(vanishX, vanishY, landTarget.cx, landTarget.cy, card.tier);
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

      if (isRare) {
        registerTimer(() => {
          if (isCurrentGen()) spawnBurstAtElement(wrap, colors, 12);
        }, launchMs + Math.round(duration * 0.72));
      }

      const slamAt = launchMs + Math.round(duration * slamRatio);
      maxDoneMs = Math.max(maxDoneMs, launchMs + duration);
      registerTimer(() => {
        if (!isCurrentGen()) return;
        wrap.classList.add('is-flipped');
        rings.push({
          x: landTarget.cx,
          y: landTarget.cy,
          color: colors[0],
          maxR: style.slamMaxR || 48,
          life: 0,
          maxLife: 0.38
        });
        spawnBurstAtPoint(landTarget.cx, landTarget.cy, colors, style.slamSparks || 12);
        if (isRare) {
          arenaEl.classList.remove('stage-slam');
          void arenaEl.offsetWidth;
          arenaEl.classList.add('stage-slam');
        }
      }, slamAt);
    });

    return maxDoneMs;
  }

  function triggerPickProjection(cardEl, tier, { persist = false } = {}) {
    const style = tierStyles[tier] || tierStyles.A;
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
    pickProjection = {
      cx,
      cy,
      cardW: cardRect.width,
      cardH: cardRect.height,
      tier,
      colors,
      cfg,
      life: 0,
      maxLife: cfg.rayDuration || 0.75,
      persist
    };

    const fxCx = cardRect.left - stageRect.left + cardRect.width / 2;
    const fxCy = cardRect.top - stageRect.top + cardRect.height / 2;
    const ringCount = Math.max(1, cfg.ringCount || 1);
    for (let i = 0; i < ringCount; i++) {
      rings.push({
        x: fxCx,
        y: fxCy,
        color: colors[i % colors.length],
        maxR: (style.slamMaxR || 48) + 22 + i * 24,
        delay: i * 0.09,
        life: 0,
        maxLife: 0.44 + i * 0.08
      });
    }
    spawnBurstAtPoint(fxCx, fxCy, colors, cfg.pickSparks || 16);
  }

  function flyCardToSlot(cardEl, targetSlotEl, card, onLand) {
    const style = tierStyles[card.tier] || tierStyles.A;
    const fromRect = cardEl.getBoundingClientRect();
    const toRect = targetSlotEl.getBoundingClientRect();
    const flyDelay = timings.pick_fly_delay_ms || 140;

    setTimeout(() => {
      spawnBurstAtElement(cardEl, style.beamColors, 22);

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
      } else {
        flyer.remove();
      }

      setTimeout(() => {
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
    const w = rayCtx ? rayCssW : (fxCanvas.width / Math.min(window.devicePixelRatio || 1, 2));
    const h = rayCtx ? rayCssH : (fxCanvas.height / Math.min(window.devicePixelRatio || 1, 2));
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

    // Layer A: 垂直升天光柱
    const pillarW = (cfg.pillarWidth || 72) * (0.86 + 0.36 * burstEnv);
    if (proj.tier === 'SSR') {
      const subOffsets = [-0.28, 0, 0.28];
      subOffsets.forEach((off, idx) => {
        const subX = proj.cx + off * pillarW;
        const subW = pillarW * 0.62;
        const c = proj.colors[idx % proj.colors.length];
        const g = ctx.createLinearGradient(subX - subW / 2, 0, subX + subW / 2, 0);
        g.addColorStop(0, hexToRgba(c, 0));
        g.addColorStop(0.5, hexToRgba(c, rayAlpha * 0.58));
        g.addColorStop(1, hexToRgba(c, 0));
        ctx.fillStyle = g;
        ctx.fillRect(subX - subW / 2, 0, subW, h);
      });
    } else {
      const mainC = proj.colors[0];
      const pg = ctx.createLinearGradient(proj.cx - pillarW / 2, 0, proj.cx + pillarW / 2, 0);
      pg.addColorStop(0, hexToRgba(mainC, 0));
      pg.addColorStop(0.5, hexToRgba(mainC, rayAlpha * 0.62));
      pg.addColorStop(1, hexToRgba(mainC, 0));
      ctx.fillStyle = pg;
      ctx.fillRect(proj.cx - pillarW / 2, 0, pillarW, h);
    }

    // 中心高光白芯光柱
    const coreW = pillarW * 0.34;
    const cg = ctx.createLinearGradient(proj.cx - coreW / 2, 0, proj.cx + coreW / 2, 0);
    cg.addColorStop(0, 'rgba(255,255,255,0)');
    cg.addColorStop(0.5, hexToRgba('#FFFFFF', Math.min(0.88, rayAlpha * 0.85)));
    cg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = cg;
    ctx.fillRect(proj.cx - coreW / 2, 0, coreW, h);

    // Layer B: 径向神光楔形射线（按卡等级增多与旋转）
    const rayCount = Math.max(2, cfg.rayCount || 4);
    const maxRadius = Math.hypot(w, h) * 0.92;
    const halfSpread = ((Math.PI * 2) / rayCount) * (cfg.raySpread || 0.45) * 0.5;
    const baseAngle = proj.life * (cfg.spinSpeed || 0.2);

    ctx.save();
    for (let i = 0; i < rayCount; i++) {
      const ang = baseAngle + (Math.PI * 2 * i) / rayCount;
      const color = proj.tier === 'SSR'
        ? proj.colors[i % proj.colors.length]
        : proj.colors[i % Math.min(2, proj.colors.length)];
      const rg = ctx.createRadialGradient(proj.cx, proj.cy, 6, proj.cx, proj.cy, maxRadius);
      rg.addColorStop(0, hexToRgba('#FFFFFF', Math.min(0.95, rayAlpha * 0.92)));
      rg.addColorStop(0.28, hexToRgba(color, rayAlpha * 0.68));
      rg.addColorStop(1, hexToRgba(color, 0));

      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.moveTo(proj.cx, proj.cy);
      ctx.lineTo(
        proj.cx + Math.cos(ang - halfSpread) * maxRadius,
        proj.cy + Math.sin(ang - halfSpread) * maxRadius
      );
      ctx.lineTo(
        proj.cx + Math.cos(ang + halfSpread) * maxRadius,
        proj.cy + Math.sin(ang + halfSpread) * maxRadius
      );
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Layer C: 卡牌背部高能光晕
    const haloR = Math.max(proj.cardW, proj.cardH) * (0.85 + 0.25 * burstEnv);
    const hg = ctx.createRadialGradient(proj.cx, proj.cy, 8, proj.cx, proj.cy, haloR);
    hg.addColorStop(0, hexToRgba('#FFFFFF', Math.min(0.92, rayAlpha)));
    hg.addColorStop(0.45, hexToRgba(proj.colors[0], rayAlpha * 0.65));
    hg.addColorStop(1, hexToRgba(proj.colors[0], 0));
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.arc(proj.cx, proj.cy, haloR, 0, Math.PI * 2);
    ctx.fill();
  }

  function stepParticles(dt) {
    fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
    drawPickProjection(dt);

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
      fxCtx.save();
      fxCtx.globalAlpha = (1 - t) * 0.85;
      fxCtx.strokeStyle = r.color;
      fxCtx.lineWidth = 4 * (1 - t) + 1;
      fxCtx.beginPath();
      fxCtx.arc(r.x, r.y, rad, 0, Math.PI * 2);
      fxCtx.stroke();
      fxCtx.restore();
    }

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
      fxCtx.lineWidth = 10 * (1 - t * 0.5);
      fxCtx.lineCap = 'round';
      fxCtx.beginPath();
      fxCtx.moveTo(tx, ty);
      fxCtx.lineTo(hx, hy);
      fxCtx.stroke();

      fxCtx.fillStyle = '#FFFFFF';
      fxCtx.beginPath();
      fxCtx.arc(hx, hy, 5 * (1 - t * 0.4), 0, Math.PI * 2);
      fxCtx.fill();
      fxCtx.restore();
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      p.vy += 260 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const alpha = 1 - p.life / p.maxLife;
      fxCtx.save();
      fxCtx.globalAlpha = alpha;
      fxCtx.fillStyle = p.color;
      fxCtx.strokeStyle = '#18181B';
      fxCtx.lineWidth = 1.4;
      fxCtx.beginPath();
      fxCtx.arc(p.x, p.y, p.size * 0.55, 0, Math.PI * 2);
      fxCtx.fill();
      fxCtx.stroke();
      fxCtx.restore();
    }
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
