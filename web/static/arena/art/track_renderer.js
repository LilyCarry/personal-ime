import { roundRectPath, drawTag, drawCircle, measureTextCached } from './primitives.js?v=3';
import { createMapAdapter } from './map_adapter.js?v=5';
import {
  drawClockTower,
  drawRoadSign,
  drawMeiLake,
  drawLibrary
} from './landmarks.js?v=4';
import { drawRunner } from './characters.js?v=4';
import { drawBananaPeel, drawPropBadgeIcon } from './props.js?v=3';

const KEY_POOL = 'ASDFGHJKLQWERTYUIOPZXCVBNM'.split('');

export function createTrackRenderer({ canvas, mapAdapter = null, mapConfig = null, themeConfig }) {
  const ctx = canvas.getContext('2d');
  const palette = themeConfig.map_palette;
  let adapter = mapAdapter || createMapAdapter(mapConfig, themeConfig);

  let viewW = 640;
  let viewH = 320;
  let dpr = 1;
  const cam = { x: 400, y: 580, initialized: false };
  let curZoom = 0.92;
  let lobbyVigGrad = null;
  let lobbyVigH = -1;
  let lobbyVigKey = '';

  function createRunnerState() {
    return {
      lastS: 0,
      facing: 1,
      targetFacing: 1,
      stridePhase: 0,
      speedNorm: 0,
      hitPulse: 0,
      lastHitSeq: 0,
      trail: [],
      lastTrailAt: -1,
      lastSkidAt: -1,
      initialized: false
    };
  }

  const runnerAnim = {
    police: createRunnerState(),
    thief: createRunnerState()
  };
  const particles = [];

  function spawnDustPuffs(x, y, count, color, tx = 1, ty = 0) {
    for (let i = 0; i < count; i++) {
      if (particles.length >= 48) {
        particles.shift();
      }
      const spread = (Math.random() - 0.5) * 18;
      const backSpeed = 14 + Math.random() * 20;
      particles.push({
        x: x - tx * (5 + Math.random() * 5) + (Math.random() - 0.5) * 6,
        y: y + 10 + (Math.random() - 0.5) * 3,
        vx: -tx * backSpeed + spread,
        vy: -ty * backSpeed * 0.4 - 10 - Math.random() * 14,
        life: 0.28 + Math.random() * 0.14,
        maxLife: 0.42,
        size: 2.6 + Math.random() * 2.2,
        color
      });
    }
  }

  function stepParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-dt * 5);
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
      }
    }
  }

  function drawParticles(c) {
    if (!particles.length) return;
    c.save();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const alpha = Math.max(0, Math.min(1, p.life / p.maxLife));
      const r = p.size * (0.65 + 0.55 * (1 - alpha));
      c.globalAlpha = alpha * 0.85;
      c.fillStyle = p.color;
      c.beginPath();
      c.arc(p.x, p.y, r, 0, Math.PI * 2);
      c.fill();
      c.lineWidth = 1.2;
      c.strokeStyle = palette.ink;
      c.stroke();
    }
    c.restore();
  }

  function stepRunnerAnim(role, data, dt, timeSec, finishMeters) {
    const safeDt = Math.min(Math.max(dt || 0.016, 0.001), 0.1);
    const st = runnerAnim[role] || runnerAnim.police;
    const {
      s,
      x,
      y,
      tx,
      ty,
      hitSeq,
      fever,
      slipping,
      stumble
    } = data;

    if (!Number.isFinite(s)) {
      return st;
    }

    if (!st.initialized || Math.abs(s - st.lastS) > 0.15) {
      st.lastS = s;
      st.trail.length = 0;
      st.speedNorm = 0;
      st.hitPulse = 0;
      st.targetFacing = tx >= -0.06 ? 1 : -1;
      st.facing = st.targetFacing;
      if (typeof hitSeq === 'number') {
        st.lastHitSeq = hitSeq;
      }
      st.initialized = true;
    }

    const deltaS = Math.abs(s - st.lastS);
    st.lastS = s;
    const instSpeed = (deltaS * finishMeters) / safeDt;

    if (typeof hitSeq === 'number') {
      if (hitSeq > st.lastHitSeq) {
        st.lastHitSeq = hitSeq;
        st.hitPulse = 1.0;
        st.stridePhase += Math.PI * 0.85;
        st.speedNorm = Math.max(st.speedNorm, 0.72);
        const puffColor = fever ? (Math.random() < 0.5 ? '#FACC15' : '#FF5A1F') : '#F5EFE6';
        spawnDustPuffs(x, y, fever ? 3 : 2, puffColor, tx, ty);
      } else if (hitSeq < st.lastHitSeq) {
        st.lastHitSeq = hitSeq;
      }
    }

    if (stumble && !slipping) {
      st.speedNorm *= Math.exp(-safeDt * 18);
      if (st.lastSkidAt < 0 || (timeSec - st.lastSkidAt) >= 0.14) {
        spawnDustPuffs(x, y, 1, '#E7E0D0', -tx, -ty);
        st.lastSkidAt = timeSec;
      }
    }

    st.stridePhase += deltaS * finishMeters * 1.9;
    const targetSpeed = (slipping || stumble) ? 0 : Math.min(1.25, instSpeed / 4.2);
    const dampRate = targetSpeed > st.speedNorm ? 11 : 9;
    st.speedNorm += (targetSpeed - st.speedNorm) * (1 - Math.exp(-safeDt * dampRate));
    if (targetSpeed === 0 && st.speedNorm < 0.01) {
      st.speedNorm = 0;
    }

    if (tx > 0.06) st.targetFacing = 1;
    else if (tx < -0.06) st.targetFacing = -1;
    st.facing += (st.targetFacing - st.facing) * (1 - Math.exp(-safeDt * 15));

    st.hitPulse *= Math.exp(-safeDt * 11);
    if (st.hitPulse < 0.01) {
      st.hitPulse = 0;
    }

    if (fever && !slipping && st.speedNorm > 0.35) {
      if (st.lastTrailAt < 0 || (timeSec - st.lastTrailAt) >= 0.05) {
        st.trail.push({
          x,
          y,
          tx,
          ty,
          stridePhase: st.stridePhase,
          speedNorm: st.speedNorm,
          facing: st.facing,
          hitPulse: st.hitPulse * 0.5
        });
        if (st.trail.length > 2) {
          st.trail.shift();
        }
        st.lastTrailAt = timeSec;
      }
    } else if (st.trail.length > 0) {
      st.trail.length = 0;
    }

    return st;
  }

  function setMapAdapter(nextAdapter) {
    if (nextAdapter) {
      adapter = nextAdapter;
      cam.initialized = false;
      particles.length = 0;
      runnerAnim.police = createRunnerState();
      runnerAnim.thief = createRunnerState();
    }
  }

  function resize(fixedHeight) {
    const rect = canvas.getBoundingClientRect();
    viewW = Math.max(260, Math.round(rect.width || 360));
    viewH = fixedHeight || Math.max(150, Math.round(rect.height || 320));
    dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lobbyVigGrad = null;
  }

  function updateCamera(targetX, targetY, targetZoom, dt) {
    if (!cam.initialized) {
      cam.x = targetX;
      cam.y = targetY;
      curZoom = targetZoom;
      cam.initialized = true;
      return;
    }
    const alpha = 1 - Math.exp(-Math.max(0.001, dt) * 8);
    cam.x += (targetX - cam.x) * alpha;
    cam.y += (targetY - cam.y) * alpha;
    curZoom += (targetZoom - curZoom) * alpha;
  }

  function drawMiniCheckeredFlag(ctx, x, y, cols = 2, rows = 3, cell = 3.5) {
    const w = cols * cell;
    const h = rows * cell;
    ctx.save();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#18181B' : '#FFFFFF';
        ctx.fillRect(x - w / 2 + c * cell, y - h / 2 + r * cell, cell, cell);
      }
    }
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.restore();
  }

  function drawHudOverlay(policeS, thiefS, metersApart, remainSec, leftTag = null, rightTag = null, finishMeters = null) {
    ctx.save();
    ctx.fillStyle = 'rgba(246, 241, 231, 0.92)';
    ctx.fillRect(0, 0, viewW, 38);
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 38);
    ctx.lineTo(viewW, 38);
    ctx.stroke();

    const finishS = typeof adapter.finishS === 'number' ? adapter.finishS : 0.94;
    const trackLen = Math.max(10, adapter.world.track_meters || 80);
    const finM = typeof finishMeters === 'number'
      ? Math.max(0, finishMeters)
      : Math.max(0, ((finishS - thiefS) / Math.max(0.01, finishS - 0.08)) * trackLen);

    const leftText = leftTag || (finM <= 15 ? `冲线 ${Math.ceil(finM)}m` : `终点 ${Math.ceil(finM)}m`);
    const leftBg = finM <= 15 ? '#FEE2E2' : '#FEF3C7';
    const leftFg = finM <= 15 ? '#B91C1C' : '#92400E';
    drawTag(ctx, leftText, 46, 19, leftBg, leftFg, palette.ink);

    const barX = 96;
    const barW = Math.max(64, viewW - 216);
    const barY = 19;
    ctx.fillStyle = '#E7E5E4';
    roundRectPath(ctx, barX, barY - 4, barW, 8, 4);
    ctx.fill();
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const norm = (s) => Math.max(0, Math.min(1, (s - 0.08) / Math.max(0.01, finishS - 0.08)));
    const px = barX + norm(policeS) * barW;
    const tx = barX + norm(thiefS) * barW;
    ctx.fillStyle = '#3B82F6';
    roundRectPath(ctx, barX, barY - 3, Math.max(4, px - barX), 6, 3);
    ctx.fill();

    drawMiniCheckeredFlag(ctx, barX + barW, barY, 2, 3, 3.6);
    ctx.fillStyle = palette.policeBlue;
    drawCircle(ctx, px, barY, 6, palette.ink);
    ctx.fillStyle = palette.thiefOrange;
    drawCircle(ctx, tx, barY, 6, palette.ink);

    const lowTime = remainSec <= 10;
    const rightBg = lowTime ? '#FEE2E2' : (metersApart <= 6 ? '#FEF08A' : '#FFFFFF');
    const rightFg = lowTime ? '#B91C1C' : '#C2410C';
    drawTag(
      ctx,
      rightTag || `距${metersApart.toFixed(0)}m·${Math.max(0, Math.ceil(remainSec))}s`,
      viewW - 56,
      19,
      rightBg,
      rightFg,
      palette.ink
    );
    ctx.restore();
  }

  function getLobbyVignetteGradient() {
    const key = palette.ground || '';
    if (!lobbyVigGrad || lobbyVigH !== viewH || lobbyVigKey !== key) {
      lobbyVigH = viewH;
      lobbyVigKey = key;
      const g = ctx.createLinearGradient(0, 0, 0, viewH);
      g.addColorStop(0, 'rgba(246, 241, 231, 0.25)');
      g.addColorStop(1, 'rgba(246, 241, 231, 0.08)');
      lobbyVigGrad = g;
    }
    return lobbyVigGrad;
  }

  function getCameraBounds(offsetY = 12) {
    const z = Math.max(0.1, curZoom);
    return {
      minX: cam.x - (viewW * 0.5) / z,
      maxX: cam.x + (viewW * 0.5) / z,
      minY: cam.y - (viewH * 0.5 + offsetY) / z,
      maxY: cam.y + (viewH * 0.5 - offsetY) / z
    };
  }

  function drawVerticalScene(runnerItems, timeSec, bounds = null) {
    const verticals = adapter.getVerticalRenderables(timeSec, bounds).concat(runnerItems);
    verticals.sort((a, b) => a.sortY - b.sortY);
    for (let i = 0; i < verticals.length; i++) {
      verticals[i].draw(ctx);
    }
    adapter.drawOverhead(ctx, timeSec);
  }

  function drawFeverTrails(runners, timeSec, scale, closeChase) {
    runners.forEach((r) => {
      if (!r.anim || !r.anim.trail || r.anim.trail.length === 0) return;
      r.anim.trail.forEach((g, idx) => {
        ctx.save();
        ctx.globalAlpha = (idx + 1) * 0.14;
        drawRunner(ctx, {
          role: r.role,
          x: g.x,
          y: g.y,
          tx: g.tx,
          ty: g.ty,
          timeSec,
          scale,
          fever: false,
          slipping: false,
          stumble: false,
          bubbleText: '',
          stridePhase: g.stridePhase,
          speedNorm: g.speedNorm,
          facing: g.facing,
          hitPulse: g.hitPulse,
          closeChase
        }, palette);
        ctx.restore();
      });
    });
  }

  function renderLobbyView(timeSec, dt) {
    const cycle = (timeSec * 0.032) % 0.82;
    const policeS = 0.08 + cycle;
    const thiefS = Math.min(0.95, policeS + 0.085 + Math.sin(timeSec * 0.7) * 0.025);
    const pPt = adapter.sampleAt(policeS);
    const tPt = adapter.sampleAt(thiefS);

    const midX = (pPt.x + tPt.x) * 0.5;
    const midY = (pPt.y + tPt.y) * 0.5;
    const baseZoom = viewW < 420 ? 0.62 : 0.78;
    updateCamera(midX, midY - 14, baseZoom, dt);

    ctx.save();
    ctx.translate(viewW / 2, viewH / 2 + 12);
    ctx.scale(curZoom, curZoom);
    ctx.translate(-cam.x, -cam.y);

    adapter.drawGround(ctx, timeSec);

    const runners = [
      { role: 'police', x: pPt.x, y: pPt.y, tx: pPt.tx, ty: pPt.ty, fever: false, slipping: false, bubbleText: 'Z' },
      { role: 'thief', x: tPt.x, y: tPt.y, tx: tPt.tx, ty: tPt.ty, fever: false, slipping: false, bubbleText: 'U' }
    ];
    drawVerticalScene(
      runners.map((r) => ({
        sortY: r.y,
        draw: (c) => drawRunner(c, { ...r, timeSec, scale: 1.02 }, palette)
      })),
      timeSec,
      getCameraBounds(12)
    );
    ctx.restore();

    // Soft top vignette so lobby cards remain crisp over scenic background
    ctx.fillStyle = getLobbyVignetteGradient();
    ctx.fillRect(0, 0, viewW, viewH);
  }

  function buildPlaySample(state, timeSec) {
    if (state.match) {
      return {
        policeS: state.match.policeS,
        thiefS: state.match.thiefS,
        focusRole: state.match.focusRole || 'police',
        remainSec: typeof state.match.remainSec === 'number' ? state.match.remainSec : 60,
        finishMeters: typeof state.match.finishMeters === 'number' ? state.match.finishMeters : null,
        policeKey: state.match.policeKey || '',
        thiefKey: state.match.thiefKey || '',
        policeHitSeq: state.match.policeHitSeq,
        thiefHitSeq: state.match.thiefHitSeq,
        thiefSlipping: !!state.match.thiefSlipping,
        thiefStumble: !!state.match.thiefStumble,
        thiefPanic: Number(state.match.thiefPanic || 0),
        policeStumble: !!state.match.policeStumble,
        bananaS: typeof state.match.bananaS === 'number' ? state.match.bananaS : null,
        fxMode: state.match.fxMode || state.fxMode || 'normal',
        showHud: state.match.showHud !== false
      };
    }

    const cycle = (timeSec % 20) / 20;
    const policeS = 0.06 + cycle * 0.84;
    let gapS = 0.145 + Math.sin(timeSec * 0.72) * 0.068;
    if (state.fxMode === 'fever') {
      gapS = Math.max(0.055, gapS - 0.04);
    }
    const thiefSlipping = state.fxMode === 'banana' && ((timeSec % 3.2) > 0.7 && (timeSec % 3.2) < 2.2);
    if (thiefSlipping) {
      gapS = Math.max(0.048, gapS - 0.045);
    }
    const thiefS = Math.min(0.95, policeS + gapS);
    const pTick = Math.floor(timeSec * (state.fxMode === 'fever' ? 7 : 3.2));
    const tTick = Math.floor(timeSec * (state.fxMode === 'fever' ? 5.5 : 2.8) + 2);
    return {
      policeS,
      thiefS,
      focusRole: 'police',
      remainSec: 20 - (timeSec % 20),
      policeKey: KEY_POOL[pTick % KEY_POOL.length],
      thiefKey: KEY_POOL[(tTick * 5) % KEY_POOL.length],
      policeHitSeq: pTick,
      thiefHitSeq: tTick,
      thiefSlipping,
      bananaS: state.fxMode === 'banana' ? Math.min(0.94, thiefS + 0.012) : null,
      fxMode: state.fxMode || 'normal',
      showHud: true
    };
  }

  function drawOffscreenEdgeIndicator({
    targetX,
    targetY,
    label,
    bg,
    fg,
    strokeColor,
    arrowFill,
    marginX,
    marginTop = 58,
    marginBot = 28,
    showFlag = false,
    avoidPt = null
  }) {
    const cx = viewW / 2;
    const cy = viewH / 2;
    const dx = targetX - cx;
    const dy = targetY - cy;
    const ang = Math.atan2(dy, dx);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const tX = Math.abs(cos) > 1e-5 ? ((cos > 0 ? viewW - marginX : marginX) - cx) / cos : 1e6;
    const tY = Math.abs(sin) > 1e-5 ? ((sin > 0 ? viewH - marginBot : marginTop) - cy) / sin : 1e6;
    const k = Math.min(Math.abs(tX), Math.abs(tY));
    const ix = Math.max(marginX, Math.min(viewW - marginX, cx + cos * k));
    let iy = cy + sin * k;
    if (avoidPt && Math.abs(ix - avoidPt.x) < 96 && Math.abs(iy - avoidPt.y) < 28) {
      iy = iy > viewH * 0.5 ? iy - 28 : iy + 28;
    }
    iy = Math.max(54, Math.min(viewH - 22, iy));

    drawTag(ctx, label, ix, iy, bg, fg, strokeColor);
    if (showFlag) {
      drawMiniCheckeredFlag(ctx, Math.max(12, ix - 44), iy, 2, 2, 4.5);
    }

    const arrowX = Math.max(12, Math.min(viewW - 12, ix + cos * 44));
    const arrowY = Math.max(48, Math.min(viewH - 12, iy + sin * 18));
    ctx.save();
    ctx.translate(arrowX, arrowY);
    ctx.rotate(ang);
    ctx.fillStyle = arrowFill;
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-4, -6);
    ctx.lineTo(-4, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    return { x: ix, y: iy };
  }

  function renderPlayView(state, timeSec, dt) {
    const world = adapter.world;
    const m = buildPlaySample(state, timeSec);
    const pPt = adapter.sampleAt(m.policeS);
    const tPt = adapter.sampleAt(m.thiefS);

    const finishS = typeof adapter.finishS === 'number' ? adapter.finishS : 0.94;
    const trackLen = world.track_meters || 80;
    const metersPerUnitS = trackLen / Math.max(0.01, finishS - 0.08);
    const closeChase = Math.abs(m.thiefS - m.policeS) * metersPerUnitS < 6.0;
    const safeDt = Math.min(Math.max(dt || 0.016, 0.001), 0.1);
    stepParticles(safeDt);

    const pAnim = stepRunnerAnim('police', {
      s: m.policeS,
      x: pPt.x,
      y: pPt.y,
      tx: pPt.tx,
      ty: pPt.ty,
      hitSeq: m.policeHitSeq,
      fever: m.fxMode === 'fever',
      slipping: false,
      stumble: !!m.policeStumble,
      panicLevel: 0
    }, safeDt, timeSec, metersPerUnitS);

    const tAnim = stepRunnerAnim('thief', {
      s: m.thiefS,
      x: tPt.x,
      y: tPt.y,
      tx: tPt.tx,
      ty: tPt.ty,
      hitSeq: m.thiefHitSeq,
      fever: m.fxMode === 'fever',
      slipping: m.thiefSlipping,
      stumble: !!m.thiefStumble,
      panicLevel: Number(m.thiefPanic || 0)
    }, safeDt, timeSec, metersPerUnitS);

    const isThiefCam = m.focusRole === 'thief';
    const focusPt = isThiefCam ? tPt : pPt;
    const oppPt = isThiefCam ? pPt : tPt;

    const lookAhead = isThiefCam ? -25 : 55;
    const targetCamX = focusPt.x + focusPt.tx * lookAhead;
    const targetCamY = focusPt.y + focusPt.ty * 35 - 10;
    const targetZoom = viewW < 420 ? 0.88 : 1.02;
    updateCamera(targetCamX, targetCamY, targetZoom, safeDt);

    ctx.save();
    ctx.translate(viewW / 2, viewH / 2 + 12);
    ctx.scale(curZoom, curZoom);
    ctx.translate(-cam.x, -cam.y);

    adapter.drawGround(ctx, timeSec);

    if (typeof m.bananaS === 'number') {
      const bPt = adapter.sampleAt(m.bananaS);
      drawBananaPeel(ctx, bPt.x, bPt.y, 1.15, bPt.angle, palette);
    }

    drawParticles(ctx);

    const runners = [
      { role: 'police', x: pPt.x, y: pPt.y, tx: pPt.tx, ty: pPt.ty, fever: m.fxMode === 'fever', slipping: false, stumble: !!m.policeStumble, panicLevel: 0, bubbleText: m.policeKey || '', anim: pAnim },
      { role: 'thief', x: tPt.x, y: tPt.y, tx: tPt.tx, ty: tPt.ty, fever: m.fxMode === 'fever', slipping: m.thiefSlipping, stumble: !!m.thiefStumble, panicLevel: Number(m.thiefPanic || 0), bubbleText: m.thiefKey || '', anim: tAnim }
    ];

    drawFeverTrails(runners, timeSec, 1.08, closeChase);
    drawVerticalScene(
      runners.map((r) => ({
        sortY: r.y,
        draw: (c) => drawRunner(c, {
          ...r,
          timeSec,
          scale: 1.08,
          stridePhase: r.anim.stridePhase,
          speedNorm: r.anim.speedNorm,
          facing: r.anim.facing,
          hitPulse: r.anim.hitPulse,
          closeChase
        }, palette)
      })),
      timeSec,
      getCameraBounds(12)
    );
    ctx.restore();

    const oppScreenX = (oppPt.x - cam.x) * curZoom + viewW / 2;
    const oppScreenY = (oppPt.y - cam.y) * curZoom + viewH / 2 + 12;

    if (m.fxMode === 'blackout') {
      ctx.save();
      ctx.fillStyle = 'rgba(9, 9, 11, 0.96)';
      ctx.fillRect(0, 0, viewW, viewH);
      drawTag(ctx, '关灯全黑!', viewW / 2, viewH / 2, '#09090b', '#FACC15', '#FACC15');
      ctx.restore();
    }

    if (m.fxMode === 'fever') {
      ctx.save();
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
      ctx.lineWidth = 6;
      ctx.strokeRect(3, 3, viewW - 6, viewH - 6);
      ctx.restore();
    }

    const finPt = adapter.sampleAt(finishS);
    const finScreenX = (finPt.x - cam.x) * curZoom + viewW / 2;
    const finScreenY = (finPt.y - cam.y) * curZoom + viewH / 2 + 12;
    const thiefFinishMeters = typeof m.finishMeters === 'number'
      ? Math.max(0, m.finishMeters)
      : Math.max(0, ((finishS - m.thiefS) / Math.max(0.01, finishS - 0.08)) * trackLen);

    const metersApart = Math.max(0.0, (m.thiefS - m.policeS) / Math.max(0.01, finishS - 0.08) * trackLen);
    const oppOffscreen =
      oppScreenX < 24 || oppScreenX > viewW - 24 ||
      oppScreenY < 46 || oppScreenY > viewH - 20;

    let oppEdge = null;
    if (oppOffscreen) {
      oppEdge = drawOffscreenEdgeIndicator({
        targetX: oppScreenX,
        targetY: oppScreenY,
        label: (isThiefCam ? '追兵 ' : '目标 ') + metersApart.toFixed(1) + 'm',
        bg: isThiefCam ? palette.policeBlue : palette.thiefOrange,
        fg: '#FFFFFF',
        strokeColor: palette.ink,
        arrowFill: palette.gold,
        marginX: 56
      });
    }

    // Finish line direction indicator (offscreen edge pointer or onscreen finish badge)
    const finOffscreen =
      finScreenX < 28 || finScreenX > viewW - 28 ||
      finScreenY < 46 || finScreenY > viewH - 22;
    if (finOffscreen) {
      drawOffscreenEdgeIndicator({
        targetX: finScreenX,
        targetY: finScreenY,
        label: `终点 ${Math.ceil(thiefFinishMeters)}m`,
        bg: '#18181B',
        fg: '#FEF08A',
        strokeColor: '#FACC15',
        arrowFill: '#FFFFFF',
        marginX: 62,
        showFlag: true,
        avoidPt: oppEdge
      });
    } else {
      drawTag(ctx, '黑白格终点!', finScreenX, Math.max(54, finScreenY - 40), '#18181B', '#FEF08A', '#FACC15');
    }

    if (m.showHud) {
      drawHudOverlay(m.policeS, m.thiefS, metersApart, m.remainSec, null, null, thiefFinishMeters);
    }
  }

  function renderSpectateView(state, timeSec, dt) {
    const world = adapter.world;
    const m = state.match || {
      policeS: 0.25 + ((timeSec * 0.04) % 0.55),
      thiefS: Math.min(0.95, 0.37 + ((timeSec * 0.04) % 0.55)),
      remainSec: 12.0,
      policeName: '警察',
      thiefName: '小偷',
      policeKey: 'F',
      thiefKey: 'J',
      fxMode: 'normal',
      thiefSlipping: false
    };
    const pPt = adapter.sampleAt(m.policeS);
    const tPt = adapter.sampleAt(m.thiefS);

    const finishS = typeof adapter.finishS === 'number' ? adapter.finishS : 0.94;
    const trackLen = world.track_meters || 80;
    const metersPerUnitS = trackLen / Math.max(0.01, finishS - 0.08);
    const closeChase = Math.abs(m.thiefS - m.policeS) * metersPerUnitS < 6.0;
    const safeDt = Math.min(Math.max(dt || 0.016, 0.001), 0.1);
    stepParticles(safeDt);

    const pAnim = stepRunnerAnim('police', {
      s: m.policeS,
      x: pPt.x,
      y: pPt.y,
      tx: pPt.tx,
      ty: pPt.ty,
      hitSeq: m.policeHitSeq,
      fever: m.fxMode === 'fever',
      slipping: false,
      stumble: !!m.policeStumble,
      panicLevel: 0
    }, safeDt, timeSec, metersPerUnitS);

    const tAnim = stepRunnerAnim('thief', {
      s: m.thiefS,
      x: tPt.x,
      y: tPt.y,
      tx: tPt.tx,
      ty: tPt.ty,
      hitSeq: m.thiefHitSeq,
      fever: m.fxMode === 'fever',
      slipping: !!m.thiefSlipping,
      stumble: !!m.thiefStumble,
      panicLevel: Number(m.thiefPanic || 0)
    }, safeDt, timeSec, metersPerUnitS);

    const midX = (pPt.x + tPt.x) * 0.5;
    const midY = (pPt.y + tPt.y) * 0.5;
    const spanX = Math.abs(pPt.x - tPt.x) + 220;
    const spanY = Math.abs(pPt.y - tPt.y) + 170;
    const fitZoom = Math.min((viewW - 24) / spanX, (viewH - 56) / spanY);
    const targetZoom = Math.max(0.42, Math.min(0.96, fitZoom));
    updateCamera(midX, midY - 8, targetZoom, safeDt);

    ctx.save();
    ctx.translate(viewW / 2, viewH / 2 + 16);
    ctx.scale(curZoom, curZoom);
    ctx.translate(-cam.x, -cam.y);

    adapter.drawGround(ctx, timeSec);

    if (typeof m.bananaS === 'number') {
      const bPt = adapter.sampleAt(m.bananaS);
      drawBananaPeel(ctx, bPt.x, bPt.y, 1.25, bPt.angle, palette);
    }

    drawParticles(ctx);

    const runners = [
      { role: 'police', name: m.policeName || '警察', x: pPt.x, y: pPt.y, tx: pPt.tx, ty: pPt.ty, fever: m.fxMode === 'fever', slipping: false, stumble: !!m.policeStumble, panicLevel: 0, bubbleText: m.policeKey || 'F', anim: pAnim },
      { role: 'thief', name: m.thiefName || '小偷', x: tPt.x, y: tPt.y, tx: tPt.tx, ty: tPt.ty, fever: m.fxMode === 'fever', slipping: !!m.thiefSlipping, stumble: !!m.thiefStumble, panicLevel: Number(m.thiefPanic || 0), bubbleText: m.thiefKey || 'J', anim: tAnim }
    ];

    drawFeverTrails(runners, timeSec, 1.12, closeChase);
    drawVerticalScene(
      runners.map((r) => ({
        sortY: r.y,
        draw: (c) => drawRunner(c, {
          ...r,
          timeSec,
          scale: 1.12,
          stridePhase: r.anim.stridePhase,
          speedNorm: r.anim.speedNorm,
          facing: r.anim.facing,
          hitPulse: r.anim.hitPulse,
          closeChase
        }, palette)
      })),
      timeSec,
      getCameraBounds(16)
    );
    runners.forEach((r) => {
      drawTag(
        ctx,
        r.name,
        r.x,
        r.y + 28,
        r.role === 'police' ? palette.policeBlue : palette.thiefOrange,
        '#FFFFFF',
        palette.ink
      );
    });
    ctx.restore();

    const metersApart = Math.max(0, ((m.thiefS - m.policeS) / Math.max(0.01, finishS - 0.08)) * trackLen);
    const thiefFinishMeters = typeof m.finishMeters === 'number'
      ? Math.max(0, m.finishMeters)
      : Math.max(0, ((finishS - m.thiefS) / Math.max(0.01, finishS - 0.08)) * trackLen);
    drawHudOverlay(
      m.policeS,
      m.thiefS,
      metersApart,
      m.remainSec,
      `观战 距终${Math.ceil(thiefFinishMeters)}m`,
      null,
      thiefFinishMeters
    );
  }

  function renderBigScreenView(state, timeSec) {
    const world = adapter.world;
    const tickerH = 34;
    const availW = viewW - 16;
    const availH = viewH - tickerH - 12;
    const scale = Math.min(availW / world.width, availH / world.height);
    const offsetX = (viewW - world.width * scale) / 2;
    const offsetY = (availH - world.height * scale) / 2 + 4;

    ctx.save();
    ctx.fillStyle = palette.ground;
    ctx.fillRect(0, 0, viewW, viewH);
    ctx.restore();

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    adapter.drawGround(ctx, timeSec);

    const rooms = state.rooms || [
      { label: '2房', ps: ((0.14 + timeSec * 0.022) % 0.85) + 0.05, ts: Math.min(0.95, ((0.14 + timeSec * 0.022) % 0.85) + 0.12) },
      { label: '4房', ps: ((0.28 + timeSec * 0.026) % 0.85) + 0.05, ts: Math.min(0.95, ((0.28 + timeSec * 0.026) % 0.85) + 0.10) },
      { label: '6房', ps: ((0.42 + timeSec * 0.019) % 0.85) + 0.05, ts: Math.min(0.95, ((0.42 + timeSec * 0.019) % 0.85) + 0.14) },
      { label: '8房', ps: ((0.56 + timeSec * 0.024) % 0.85) + 0.05, ts: Math.min(0.95, ((0.56 + timeSec * 0.024) % 0.85) + 0.09) },
      { label: '9房', ps: ((0.69 + timeSec * 0.021) % 0.85) + 0.05, ts: Math.min(0.95, ((0.69 + timeSec * 0.021) % 0.85) + 0.11) },
      { label: '11房', ps: ((0.78 + timeSec * 0.027) % 0.85) + 0.05, ts: Math.min(0.95, ((0.78 + timeSec * 0.027) % 0.85) + 0.13) }
    ];

    rooms.forEach((rm, idx) => {
      const p = adapter.sampleAt(rm.ps);
      const t = adapter.sampleAt(rm.ts);
      const lane = (idx % 2 === 0 ? 1 : -1) * 14;
      ctx.save();
      ctx.strokeStyle = 'rgba(24,24,27,0.35)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(p.x + p.nx * lane, p.y + p.ny * lane);
      ctx.lineTo(t.x + t.nx * lane, t.y + t.ny * lane);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = '#3B82F6';
      drawCircle(ctx, p.x + p.nx * lane, p.y + p.ny * lane, 9, palette.ink);
      ctx.fillStyle = '#FB923C';
      drawCircle(ctx, t.x + t.nx * lane, t.y + t.ny * lane, 9, palette.ink);

      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 2;
      ctx.font = '700 18px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeText(rm.label, p.x + p.nx * lane, p.y + p.ny * lane - 15);
      ctx.fillText(rm.label, p.x + p.nx * lane, p.y + p.ny * lane - 15);
      ctx.restore();
    });

    const featured = state.featured || {
      policeS: 0.08 + ((timeSec * 0.045) % 0.74),
      thiefS: Math.min(0.93, 0.19 + ((timeSec * 0.045) % 0.74)),
      policeKey: KEY_POOL[Math.floor(timeSec * 4) % KEY_POOL.length],
      thiefKey: KEY_POOL[(Math.floor(timeSec * 3.5) + 7) % KEY_POOL.length],
      slipping: state.fxMode === 'banana' && Math.floor(timeSec * 2) % 3 === 1
    };
    const fp = adapter.sampleAt(featured.policeS);
    const ft = adapter.sampleAt(featured.thiefS);

    if (state.fxMode === 'banana') {
      const bPt = adapter.sampleAt(Math.min(0.94, featured.thiefS + 0.015));
      drawBananaPeel(ctx, bPt.x, bPt.y, 1.9, bPt.angle, palette);
    }

    drawVerticalScene([
      {
        sortY: fp.y,
        draw: (c) => drawRunner(c, {
          role: 'police',
          x: fp.x,
          y: fp.y,
          tx: fp.tx,
          ty: fp.ty,
          timeSec,
          scale: 1.85,
          fever: state.fxMode === 'fever',
          bubbleText: featured.policeKey || 'F'
        }, palette)
      },
      {
        sortY: ft.y,
        draw: (c) => drawRunner(c, {
          role: 'thief',
          x: ft.x,
          y: ft.y,
          tx: ft.tx,
          ty: ft.ty,
          timeSec,
          scale: 1.85,
          fever: state.fxMode === 'fever',
          slipping: !!featured.slipping,
          bubbleText: featured.thiefKey || 'J'
        }, palette)
      }
    ], timeSec);

    ctx.restore();

    if (state.fxMode === 'blackout') {
      ctx.save();
      ctx.fillStyle = 'rgba(9, 9, 11, 0.65)';
      ctx.fillRect(0, 0, viewW, viewH - tickerH);
      drawTag(ctx, '焦点局正在触发：关灯无刻', viewW / 2, 26, palette.ink, palette.gold, palette.gold);
      ctx.restore();
    } else {
      drawTag(ctx, '焦点对局特写 · 全班多组并发追逐中', Math.min(viewW / 2, 138), 20, '#FFFFFF', palette.ink, palette.ink);
    }

    ctx.save();
    ctx.fillStyle = palette.ink;
    ctx.fillRect(0, viewH - tickerH, viewW, tickerH);
    const tickerText = state.tickerText ||
      '拉锯最久 CP: 林同学 vs 陈同学 18.6s (最近 0.4m)   |   极速抓捕王: 王同学 6.8s   |   厚德大道头号老六: 赵同学 (香蕉皮 x5)';
    ctx.font = '600 12px system-ui, -apple-system, sans-serif';
    const tw = measureTextCached(ctx, tickerText);
    const scrollX = viewW - ((timeSec * 48) % (tw + viewW + 40));
    ctx.fillStyle = palette.centerLine;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tickerText, viewW > tw + 24 ? 14 : scrollX, viewH - tickerH / 2 + 1);
    ctx.restore();
  }

  function renderAtlasView(timeSec) {
    ctx.fillStyle = '#F8F4EC';
    ctx.fillRect(0, 0, viewW, viewH);

    const cols = viewW >= 500 ? 3 : 2;
    const rows = viewW >= 500 ? 2 : 3;
    const pad = 8;
    const cellW = (viewW - pad * (cols + 1)) / cols;
    const cellH = (viewH - pad * (rows + 1)) / rows;
    const lm = (adapter.config && adapter.config.landmarks) || {};

    const cards = [
      {
        title: '1. 警察（朝向/气泡/无双）',
        draw: (cx, cy) => {
          const flip = Math.sin(timeSec * 1.4) >= 0 ? 1 : -1;
          drawRunner(ctx, {
            role: 'police',
            x: cx,
            y: cy + (cols === 3 ? 28 : 20),
            tx: flip,
            ty: 0,
            timeSec,
            scale: cols === 3 ? 1.15 : 0.82,
            fever: true,
            bubbleText: KEY_POOL[Math.floor(timeSec * 3) % KEY_POOL.length]
          }, palette);
        }
      },
      {
        title: '2. 键盘侠小偷（抱键/滑倒）',
        draw: (cx, cy) => {
          const slip = Math.floor(timeSec / 2.2) % 2 === 1;
          drawRunner(ctx, {
            role: 'thief',
            x: cx,
            y: cy + (cols === 3 ? 28 : 20),
            tx: 1,
            ty: 0,
            timeSec,
            scale: cols === 3 ? 1.15 : 0.82,
            slipping: slip,
            bubbleText: 'Z'
          }, palette);
        }
      },
      {
        title: '3. 地标：南门钟楼 & 路牌',
        draw: (cx, cy) => {
          const sc = cols === 3 ? 0.78 : 0.52;
          drawClockTower(ctx, cx - (cols === 3 ? 22 : 16), cy + (cols === 3 ? 30 : 20), timeSec, sc, palette, (lm.clock_tower && lm.clock_tower.label) || '南门钟楼');
          drawRoadSign(ctx, cx + (cols === 3 ? 44 : 32), cy + (cols === 3 ? 26 : 18), sc, palette, (lm.road_sign && lm.road_sign.label) || '厚德大道');
        }
      },
      {
        title: '4. 地标：眉湖 & 图书馆',
        draw: (cx, cy) => {
          const sc = cols === 3 ? 0.52 : 0.36;
          drawMeiLake(ctx, cx - (cols === 3 ? 26 : 20), cy + (cols === 3 ? 20 : 12), timeSec, sc * 0.82, palette, (lm.mei_lake && lm.mei_lake.label) || '眉湖');
          drawLibrary(ctx, cx + (cols === 3 ? 38 : 28), cy + (cols === 3 ? 14 : 10), sc * 1.1, palette, (lm.library && lm.library.label) || '图书馆');
        }
      },
      {
        title: '5. 整活道具图标族',
        draw: (cx, cy) => {
          const step = cols === 3 ? 42 : 30;
          const iconScale = cols === 3 ? 0.95 : 0.72;
          ['banana', 'fault', 'swap', 'blackout'].forEach((ic, i) => {
            ctx.save();
            ctx.translate(cx + (i - 1.5) * step, cy + 4);
            ctx.scale(iconScale, iconScale);
            drawPropBadgeIcon(ctx, ic, 0, 0, timeSec, palette);
            ctx.restore();
          });
        }
      },
      {
        title: '6. 配色规范 & 资源配置化',
        draw: (cx, cy) => {
          const swatches = [
            [palette.policeBlue, '警'],
            [palette.thiefOrange, '匪'],
            [palette.treeLight, '绿'],
            [palette.lakeTop, '湖'],
            [palette.gold, '金'],
            [palette.ink, '描']
          ];
          const gap = cols === 3 ? 28 : 22;
          const startX = cx - ((swatches.length - 1) * gap) / 2;
          swatches.forEach((sw, i) => {
            const sx = startX + i * gap;
            ctx.fillStyle = sw[0];
            ctx.strokeStyle = palette.ink;
            ctx.lineWidth = 2;
            roundRectPath(ctx, sx - 9, cy - 14, 18, 18, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = palette.ink;
            ctx.font = '600 10px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(sw[1], sx, cy + 13);
          });
          drawTag(ctx, '配置驱动 · 0 外部图', cx, cy + (cols === 3 ? 34 : 26), palette.centerLine, palette.ink, palette.ink);
        }
      }
    ];

    cards.forEach((card, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = pad + col * (cellW + pad);
      const y = pad + row * (cellH + pad);

      ctx.save();
      roundRectPath(ctx, x, y, cellW, cellH, 10);
      ctx.fillStyle = '#F6F1E7';
      ctx.fill();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.clip();

      ctx.fillStyle = '#E7E0D0';
      ctx.fillRect(x, y, cellW, 24);
      ctx.beginPath();
      ctx.moveTo(x, y + 24);
      ctx.lineTo(x + cellW, y + 24);
      ctx.stroke();

      ctx.fillStyle = palette.ink;
      ctx.font = '700 12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(card.title, x + 8, y + 12.5);

      card.draw(x + cellW / 2, y + 24 + (cellH - 24) / 2);
      ctx.restore();
    });
  }

  function render(state, timeSec, dt) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, viewH);

    const mode = state.viewMode || 'play';
    if (mode === 'lobby') {
      renderLobbyView(timeSec, dt);
    } else if (mode === 'play' || mode === 'mobile') {
      renderPlayView(state, timeSec, dt);
    } else if (mode === 'spectate') {
      renderSpectateView(state, timeSec, dt);
    } else if (mode === 'screen') {
      renderBigScreenView(state, timeSec);
    } else {
      renderAtlasView(timeSec);
    }
  }

  return {
    resize,
    render,
    setMapAdapter,
    getMapAdapter: () => adapter
  };
}
