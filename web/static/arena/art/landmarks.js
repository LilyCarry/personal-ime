import { roundRectPath, drawTag } from './primitives.js?v=3';

function resolveLandmarkArgs(arg2, arg3, arg4, arg5, arg6, arg7, defaultLabel, hasTime) {
  if (arg2 && typeof arg2 === 'object') {
    const t = hasTime ? (Number(arg3) || 0) : 0;
    const pal = hasTime ? (arg4 || {}) : (arg3 || {});
    return {
      x: Number(arg2.x) || 0,
      y: Number(arg2.y) || 0,
      scale: Number(arg2.scale) || 1,
      label: arg2.label || defaultLabel,
      timeSec: t,
      pal
    };
  }
  if (hasTime) {
    return {
      x: Number(arg2) || 0,
      y: Number(arg3) || 0,
      timeSec: Number(arg4) || 0,
      scale: Number(arg5) || 1,
      pal: arg6 || {},
      label: arg7 || defaultLabel
    };
  }
  return {
    x: Number(arg2) || 0,
    y: Number(arg3) || 0,
    timeSec: 0,
    scale: Number(arg4) || 1,
    pal: arg5 || {},
    label: arg6 || defaultLabel
  };
}

export function draw25DTree(c, x, y, scale, pal, variant = 'green', timeSec = 0) {
  const s = scale || 1;
  const palette = pal || {};
  const ink = palette.ink || '#18181B';
  const v = variant || 'green';

  let darkCol = palette.treeDark || '#16A34A';
  let lightCol = palette.treeLight || '#4ADE80';
  if (v === 'ginkgo') {
    darkCol = palette.ginkgoDark || '#EAB308';
    lightCol = palette.ginkgoLight || '#FDE047';
  } else if (v === 'sakura') {
    darkCol = palette.sakuraDark || '#F472B6';
    lightCol = palette.sakuraLight || '#FBCFE8';
  }

  const sway = Math.sin((timeSec || 0) * 1.7 + x * 0.025) * 1.8;

  c.save();
  c.translate(x, y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24, 24, 27, 0.22)';
  c.beginPath();
  c.ellipse(5, 3, 18, 9, 0, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = palette.trunk || '#92400E';
  c.strokeStyle = ink;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-4, -15);
  c.lineTo(4, -15);
  c.lineTo(5, 2);
  c.lineTo(-5, 2);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = darkCol;
  c.beginPath();
  c.arc(sway * 0.55, -24, 17, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.fillStyle = lightCol;
  c.beginPath();
  c.arc(-3 + sway, -31, 13, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  if (v === 'sakura') {
    c.fillStyle = '#FFFFFF';
    c.beginPath();
    c.arc(-7 + sway, -34, 2.2, 0, Math.PI * 2);
    c.arc(3 + sway, -28, 1.8, 0, Math.PI * 2);
    c.fill();
  } else if (v === 'ginkgo') {
    c.fillStyle = '#FEF9C3';
    c.beginPath();
    c.arc(-6 + sway, -35, 2.3, 0, Math.PI * 2);
    c.fill();
  } else {
    c.fillStyle = 'rgba(255, 255, 255, 0.35)';
    c.beginPath();
    c.arc(-7 + sway, -35, 2.8, 0, Math.PI * 2);
    c.fill();
  }

  c.restore();
}

export function drawClockTower(c, lmOrX, tOrY, palOrTime, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, tOrY, palOrTime, scale, palette, label, '南门钟楼', true);
  const pal = args.pal;
  const ink = pal.ink || '#18181B';
  const s = args.scale;

  c.save();
  c.translate(args.x, args.y);
  c.scale(s, s);

  // Stone plaza plinth
  c.fillStyle = pal.plazaStone || '#E5DEC9';
  c.strokeStyle = ink;
  c.lineWidth = 2;
  roundRectPath(c, -36, -6, 84, 18, 5);
  c.fill();
  c.stroke();

  c.fillStyle = 'rgba(24,24,27,0.20)';
  c.beginPath();
  c.ellipse(11, 5, 38, 12, 0, 0, Math.PI * 2);
  c.fill();

  // Side shadow wall
  c.fillStyle = pal.brickSide || '#D6D3D1';
  c.strokeStyle = ink;
  c.lineWidth = 2.2;
  c.beginPath();
  c.moveTo(22, -64);
  c.lineTo(39, -72);
  c.lineTo(39, -6);
  c.lineTo(22, 4);
  c.closePath();
  c.fill();
  c.stroke();

  // Main tower facade
  c.fillStyle = pal.brickFront || '#FFFBEB';
  c.fillRect(-24, -64, 46, 68);
  c.strokeRect(-24, -64, 46, 68);

  // Horizontal brick relief bands
  c.fillStyle = pal.plazaEdge || '#C7BEA6';
  c.fillRect(-22, -56, 42, 4);
  c.fillRect(-22, -24, 42, 4);
  c.strokeStyle = ink;
  c.lineWidth = 1.2;
  c.beginPath();
  c.moveTo(-24, -52);
  c.lineTo(22, -52);
  c.moveTo(-24, -20);
  c.lineTo(22, -20);
  c.stroke();

  // Pitched red roof + side slope
  c.lineWidth = 2.2;
  c.fillStyle = pal.roofDark || '#B91C1C';
  c.beginPath();
  c.moveTo(0, -94);
  c.lineTo(25, -64);
  c.lineTo(41, -72);
  c.lineTo(15, -100);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = pal.roofRed || '#EF4444';
  c.beginPath();
  c.moveTo(-28, -64);
  c.lineTo(0, -94);
  c.lineTo(25, -64);
  c.closePath();
  c.fill();
  c.stroke();

  // Spire finial
  c.beginPath();
  c.moveTo(0, -94);
  c.lineTo(0, -106);
  c.stroke();
  c.fillStyle = pal.gold || '#FACC15';
  c.beginPath();
  c.arc(0, -107, 3.2, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  // Clock dial with hour ticks and moving hands
  c.fillStyle = '#FFFFFF';
  c.beginPath();
  c.arc(-1, -38, 12.5, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.strokeStyle = ink;
  c.lineWidth = 1.4;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    c.beginPath();
    c.moveTo(-1 + Math.cos(a) * 8.5, -38 + Math.sin(a) * 8.5);
    c.lineTo(-1 + Math.cos(a) * 11, -38 + Math.sin(a) * 11);
    c.stroke();
  }

  const mAng = args.timeSec * 1.4;
  const hAng = args.timeSec * 0.14 - 1.1;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-1, -38);
  c.lineTo(-1 + Math.cos(mAng) * 8.2, -38 + Math.sin(mAng) * 8.2);
  c.moveTo(-1, -38);
  c.lineTo(-1 + Math.cos(hAng) * 5.2, -38 + Math.sin(hAng) * 5.2);
  c.stroke();
  c.fillStyle = pal.roofRed || '#EF4444';
  c.beginPath();
  c.arc(-1, -38, 2, 0, Math.PI * 2);
  c.fill();

  // Arched south-gate doorway
  c.fillStyle = '#334155';
  c.strokeStyle = ink;
  c.lineWidth = 2.2;
  roundRectPath(c, -10, -18, 18, 22, 8);
  c.fill();
  c.stroke();
  c.fillStyle = '#1E293B';
  c.fillRect(-6, -10, 10, 14);

  drawTag(c, args.label, 6, 20, '#FEF08A', ink, ink);
  c.restore();
}

export function drawRoadSign(c, lmOrX, palOrY, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, palOrY, scale, palette, label, null, '厚德大道', false);
  const pal = args.pal;
  const ink = pal.ink || '#18181B';
  const s = args.scale;

  c.save();
  c.translate(args.x, args.y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24,24,27,0.20)';
  c.beginPath();
  c.ellipse(3, 4, 24, 7, 0, 0, Math.PI * 2);
  c.fill();

  // Small brick planter base with blooms
  c.strokeStyle = ink;
  c.lineWidth = 2;
  c.fillStyle = '#C2410C';
  roundRectPath(c, -22, -4, 44, 10, 3);
  c.fill();
  c.stroke();

  c.fillStyle = pal.lawnEdge || '#4ADE80';
  roundRectPath(c, -19, -7, 38, 5, 2.5);
  c.fill();
  c.stroke();

  const bloomColors = [pal.sakuraLight || '#FBCFE8', pal.gold || '#FACC15', '#FFFFFF'];
  [-12, 0, 12].forEach((bx, idx) => {
    c.fillStyle = bloomColors[idx % bloomColors.length];
    c.beginPath();
    c.arc(bx, -6, 2.5, 0, Math.PI * 2);
    c.fill();
  });

  // Twin metal posts
  c.fillStyle = '#94A3B8';
  c.fillRect(-16, -28, 5, 24);
  c.strokeRect(-16, -28, 5, 24);
  c.fillRect(11, -28, 5, 24);
  c.strokeRect(11, -28, 5, 24);

  // Green avenue signboard + crisp inner white frame
  roundRectPath(c, -42, -52, 84, 28, 5);
  c.fillStyle = '#15803D';
  c.fill();
  c.stroke();

  c.strokeStyle = '#FFFFFF';
  c.lineWidth = 1.4;
  roundRectPath(c, -38.5, -48.5, 77, 21, 3);
  c.stroke();

  // Directional arrow on right
  c.fillStyle = '#FFFFFF';
  c.beginPath();
  c.moveTo(26, -41);
  c.lineTo(32, -38);
  c.lineTo(26, -35);
  c.closePath();
  c.fill();

  c.font = '700 12px system-ui, -apple-system, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(args.label, -4, -37.5);
  c.restore();
}

export function drawMeiLakeStatic(c, lmOrX, palOrY, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, palOrY, scale, palette, label, null, '眉湖', false);
  const pal = args.pal;
  const ink = pal.ink || '#18181B';
  const s = args.scale;

  c.save();
  c.translate(args.x, args.y);
  c.scale(s, s);

  // Sunken stone embankment rim
  c.fillStyle = pal.plazaStone || '#D6CFC2';
  c.strokeStyle = ink;
  c.lineWidth = 2.4;
  c.beginPath();
  c.ellipse(0, 0, 148, 60, -0.06, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.fillStyle = pal.plazaEdge || '#A8A29E';
  c.beginPath();
  c.ellipse(0, 1, 138, 52, -0.06, 0, Math.PI * 2);
  c.fill();

  // Deep and shallow water bands
  c.fillStyle = pal.lakeDeep || '#0284C7';
  c.beginPath();
  c.ellipse(0, 3, 135, 48, -0.06, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = pal.lakeTop || '#38BDF8';
  c.beginPath();
  c.ellipse(2, 6, 129, 43, -0.06, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  // Wooden lakeside boardwalk deck on upper-left rim
  c.save();
  c.translate(-74, -38);
  c.rotate(-0.22);
  c.fillStyle = pal.woodBench || '#D97706';
  c.strokeStyle = ink;
  c.lineWidth = 1.8;
  roundRectPath(c, -26, -7, 52, 14, 3);
  c.fill();
  c.stroke();
  c.lineWidth = 1.2;
  for (let px = -18; px <= 18; px += 9) {
    c.beginPath();
    c.moveTo(px, -6);
    c.lineTo(px, 6);
    c.stroke();
  }
  c.restore();

  // Soft water reflection under arch bridge
  c.fillStyle = 'rgba(245, 158, 11, 0.28)';
  c.beginPath();
  c.ellipse(0, 34, 24, 6, 0, 0, Math.PI * 2);
  c.fill();

  // Orange 2.5D arch bridge with railings
  c.fillStyle = '#F59E0B';
  c.strokeStyle = ink;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-28, 25);
  c.quadraticCurveTo(0, 4, 28, 25);
  c.lineTo(28, 35);
  c.quadraticCurveTo(0, 16, -28, 35);
  c.closePath();
  c.fill();
  c.stroke();

  // Bridge handrails
  c.strokeStyle = ink;
  c.lineWidth = 1.8;
  c.beginPath();
  c.moveTo(-26, 20);
  c.quadraticCurveTo(0, 0, 26, 20);
  c.stroke();
  [-24, -12, 0, 12, 24].forEach((rx) => {
    const tNorm = rx / 26;
    const ry = 20 - (1 - tNorm * tNorm) * 10;
    c.beginPath();
    c.moveTo(rx, ry);
    c.lineTo(rx, ry + 6);
    c.stroke();
  });

  c.restore();
}

export function drawMeiLakeAnimated(c, lmOrX, tOrY, palOrTime, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, tOrY, palOrTime, scale, palette, label, '眉湖', true);
  const pal = args.pal;
  const ink = pal.ink || '#18181B';
  const s = args.scale;

  c.save();
  c.translate(args.x, args.y);
  c.scale(s, s);

  // Animated water shimmer lines
  c.strokeStyle = '#E0F2FE';
  c.lineWidth = 2;
  for (let i = 0; i < 5; i++) {
    const wx = -88 + i * 42 + Math.sin(args.timeSec * 2 + i * 1.1) * 6;
    const wy = -14 + (i % 2) * 20;
    c.beginPath();
    c.moveTo(wx, wy);
    c.lineTo(wx + 20, wy);
    c.stroke();
  }

  // Floating lily pads and lotus buds
  const pads = [
    { x: -86, y: 16, r: 9, lotus: true },
    { x: -64, y: 26, r: 7, lotus: false },
    { x: 64, y: -16, r: 8.5, lotus: true },
    { x: 88, y: -6, r: 7.5, lotus: false },
    { x: 76, y: 22, r: 8, lotus: false }
  ];
  pads.forEach((p, idx) => {
    const bob = Math.sin(args.timeSec * 1.6 + idx) * 1.2;
    c.fillStyle = '#22C55E';
    c.strokeStyle = ink;
    c.lineWidth = 1.6;
    c.beginPath();
    c.moveTo(p.x, p.y + bob);
    c.arc(p.x, p.y + bob, p.r, 0.35, Math.PI * 2 - 0.15);
    c.closePath();
    c.fill();
    c.stroke();

    if (p.lotus) {
      c.fillStyle = pal.lotusPink || '#F472B6';
      c.beginPath();
      c.arc(p.x, p.y + bob - 2, 3.8, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }
  });

  drawTag(c, args.label, 0, -6, '#FFFFFF', '#0369A1', ink);
  c.restore();
}

export function drawMeiLake(c, lmOrX, tOrY, palOrTime, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, tOrY, palOrTime, scale, palette, label, '眉湖', true);
  drawMeiLakeStatic(c, args.x, args.y, args.scale, args.pal, args.label);
  drawMeiLakeAnimated(c, args.x, args.y, args.timeSec, args.scale, args.pal, args.label);
}

export function drawLibrary(c, lmOrX, palOrY, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, palOrY, scale, palette, label, null, '图书馆', false);
  const pal = args.pal;
  const ink = pal.ink || '#18181B';
  const s = args.scale;

  c.save();
  c.translate(args.x, args.y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24,24,27,0.22)';
  c.beginPath();
  c.ellipse(10, 10, 76, 24, 0, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = ink;
  c.lineWidth = 2.2;

  // Terraced entrance steps
  c.fillStyle = pal.plazaStone || '#E5DEC9';
  c.fillRect(-30, 8, 60, 10);
  c.strokeRect(-30, 8, 60, 10);
  c.fillStyle = pal.plazaEdge || '#C7BEA6';
  c.fillRect(-24, 13, 48, 5);

  // Side shadow wall
  c.fillStyle = pal.brickSide || '#D6D3D1';
  c.beginPath();
  c.moveTo(58, -48);
  c.lineTo(75, -58);
  c.lineTo(75, -2);
  c.lineTo(58, 9);
  c.closePath();
  c.fill();
  c.stroke();

  // Roof overhang
  c.fillStyle = '#CBD5E1';
  c.beginPath();
  c.moveTo(-62, -48);
  c.lineTo(-44, -58);
  c.lineTo(75, -58);
  c.lineTo(58, -48);
  c.closePath();
  c.fill();
  c.stroke();

  // Rooftop skylight strip
  c.fillStyle = pal.windowBlue || '#7DD3FC';
  c.beginPath();
  c.moveTo(-26, -51);
  c.lineTo(-18, -56);
  c.lineTo(34, -56);
  c.lineTo(26, -51);
  c.closePath();
  c.fill();
  c.stroke();

  // Main facade + symmetric modern wings
  c.fillStyle = pal.brickFront || '#FFFBEB';
  c.fillRect(-62, -48, 120, 57);
  c.strokeRect(-62, -48, 120, 57);

  // Central protruding glass pavilion bay
  c.fillStyle = '#F8FAFC';
  c.fillRect(-24, -48, 48, 57);
  c.strokeRect(-24, -48, 48, 57);

  // Curtain glass strips with diagonal sky specular slashes
  const winColor = pal.windowBlue || '#7DD3FC';
  [[-54, 24], [30, 22]].forEach(([wx, ww]) => {
    for (let row = 0; row < 2; row++) {
      const wy = -38 + row * 19;
      c.fillStyle = winColor;
      c.fillRect(wx, wy, ww, 12);
      c.strokeRect(wx, wy, ww, 12);
      c.strokeStyle = 'rgba(255,255,255,0.65)';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(wx + 4, wy + 10);
      c.lineTo(wx + 11, wy + 2);
      c.stroke();
      c.strokeStyle = ink;
      c.lineWidth = 2.0;
    }
  });

  // Central curtain wall + entrance doors
  c.fillStyle = winColor;
  c.fillRect(-18, -40, 36, 26);
  c.strokeRect(-18, -40, 36, 26);
  c.strokeStyle = 'rgba(255,255,255,0.72)';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-10, -16);
  c.lineTo(4, -38);
  c.moveTo(2, -16);
  c.lineTo(13, -34);
  c.stroke();

  c.strokeStyle = ink;
  c.lineWidth = 2;
  c.fillStyle = '#334155';
  c.fillRect(-12, -8, 24, 17);
  c.strokeRect(-12, -8, 24, 17);
  c.beginPath();
  c.moveTo(0, -8);
  c.lineTo(0, 9);
  c.stroke();

  drawTag(c, args.label, -2, -62, pal.policeBlue || '#1D4ED8', '#FFFFFF', ink);
  c.restore();
}

export function drawTeachingBuilding(c, lmOrX, palOrY, scale, palette, label) {
  const args = resolveLandmarkArgs(lmOrX, palOrY, scale, palette, label, null, '核心教学楼', false);
  const pal = args.pal;
  const ink = pal.ink || '#18181B';
  const s = args.scale;

  c.save();
  c.translate(args.x, args.y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24,24,27,0.20)';
  c.beginPath();
  c.ellipse(6, 18, 62, 20, 0, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = ink;
  c.lineWidth = 2.2;

  // Side shadow wall
  c.fillStyle = pal.brickSide || '#D6D3D1';
  c.beginPath();
  c.moveTo(42, -48);
  c.lineTo(58, -58);
  c.lineTo(58, 6);
  c.lineTo(42, 16);
  c.closePath();
  c.fill();
  c.stroke();

  // Cornice overhang
  c.fillStyle = '#E2E8F0';
  c.beginPath();
  c.moveTo(-50, -48);
  c.lineTo(-34, -58);
  c.lineTo(58, -58);
  c.lineTo(42, -48);
  c.closePath();
  c.fill();
  c.stroke();

  // Facade
  c.fillStyle = '#FEF3C7';
  c.fillRect(-48, -48, 90, 64);
  c.strokeRect(-48, -48, 90, 64);

  // Multi-floor window grid with highlights
  const winColor = pal.windowBlue || '#7DD3FC';
  for (let row = 0; row < 2; row++) {
    const wy = -39 + row * 17;
    for (let col = 0; col < 4; col++) {
      const wx = -40 + col * 20;
      c.fillStyle = winColor;
      c.fillRect(wx, wy, 14, 11);
      c.strokeRect(wx, wy, 14, 11);
      c.strokeStyle = 'rgba(255,255,255,0.65)';
      c.lineWidth = 1.3;
      c.beginPath();
      c.moveTo(wx + 3, wy + 9);
      c.lineTo(wx + 8, wy + 2);
      c.stroke();
      c.strokeStyle = ink;
      c.lineWidth = 1.8;
    }
  }

  // Ground portico recessed arcade + 4 columns
  c.fillStyle = '#334155';
  c.fillRect(-42, -3, 78, 19);
  c.strokeRect(-42, -3, 78, 19);

  c.fillStyle = pal.plazaStone || '#E5DEC9';
  [-36, -15, 7, 28].forEach((cx) => {
    c.fillRect(cx, -4, 6, 20);
    c.strokeRect(cx, -4, 6, 20);
  });

  drawTag(c, args.label, -2, -60, pal.thiefOrange || '#FF5A1F', '#FFFFFF', ink);
  c.restore();
}

export function drawFinishArchPillar(c, x, y, pal) {
  const palette = pal || {};
  const ink = palette.ink || '#18181B';
  const accent = palette.thiefOrange || '#FF5A1F';

  c.save();
  c.translate(x, y);

  c.fillStyle = 'rgba(24,24,27,0.24)';
  c.beginPath();
  c.ellipse(2, 2, 10, 4.5, 0, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = ink;
  c.lineWidth = 2;
  c.fillStyle = '#334155';
  roundRectPath(c, -7, -4, 14, 7, 2);
  c.fill();
  c.stroke();

  // Alternating red/white truss column
  const h = 48;
  const segs = 4;
  const segH = h / segs;
  for (let i = 0; i < segs; i++) {
    c.fillStyle = i % 2 === 0 ? accent : '#FFFFFF';
    c.fillRect(-4, -4 - (i + 1) * segH, 8, segH);
  }
  c.strokeRect(-4, -4 - h, 8, h);

  c.fillStyle = palette.gold || '#FACC15';
  roundRectPath(c, -6, -4 - h - 4, 12, 6, 2);
  c.fill();
  c.stroke();

  c.restore();
}

export function drawFinishArchBanner(c, finishPt, roadHalfW, t, pal, label = '终点 80m') {
  if (!finishPt) return;
  const palette = pal || {};
  const ink = palette.ink || '#18181B';
  const halfSpan = (roadHalfW || 38) + 6;
  const ox = finishPt.nx * halfSpan;
  const oy = finishPt.ny * halfSpan;
  const topY = -50;
  const timeSec = t || 0;

  c.save();
  c.translate(finishPt.x, finishPt.y);

  // Elevated overhead crossbar beam
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(-ox, -oy + topY);
  c.lineTo(ox, oy + topY);
  c.lineWidth = 10;
  c.strokeStyle = ink;
  c.stroke();
  c.lineWidth = 6;
  c.strokeStyle = palette.thiefOrange || '#FF5A1F';
  c.stroke();

  // Gently fluttering triangular pennants hanging beneath crossbar
  const pennantColors = [
    palette.thiefOrange || '#FF5A1F',
    palette.gold || '#FACC15',
    palette.policeBlue || '#1D4ED8',
    '#FFFFFF'
  ];
  const count = 7;
  for (let i = 1; i <= count; i++) {
    const u = i / (count + 1);
    const px = -ox + (2 * ox) * u;
    const py = -oy + (2 * oy) * u + topY + 3;
    const flutter = Math.sin(timeSec * 4.5 + i * 0.9) * 2.5;
    c.fillStyle = pennantColors[i % pennantColors.length];
    c.strokeStyle = ink;
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(px - 4.5, py);
    c.lineTo(px + 4.5, py);
    c.lineTo(px + flutter, py + 11);
    c.closePath();
    c.fill();
    c.stroke();
  }

  // Pulsing header badge
  const pulse = 1 + Math.sin(timeSec * 5) * 0.04;
  c.save();
  c.translate(0, topY - 2);
  c.scale(pulse, pulse);
  drawTag(c, label, 0, 0, palette.gold || '#FACC15', ink, ink);
  c.restore();

  c.restore();
}

export function drawStreetLamp(c, x, y, t, pal) {
  const palette = pal || {};
  const ink = palette.ink || '#18181B';
  const glow = palette.lampGlow || '#FEF08A';
  const pulse = 0.24 + 0.08 * Math.sin((t || 0) * 2.8 + x * 0.03);

  c.save();
  c.translate(x, y);

  c.fillStyle = 'rgba(24,24,27,0.20)';
  c.beginPath();
  c.ellipse(2, 2, 7, 3.2, 0, 0, Math.PI * 2);
  c.fill();

  // Cast-iron plinth & slim post
  c.fillStyle = '#334155';
  c.strokeStyle = ink;
  c.lineWidth = 1.8;
  c.fillRect(-3.5, -5, 7, 6);
  c.strokeRect(-3.5, -5, 7, 6);

  c.beginPath();
  c.moveTo(0, -5);
  c.lineTo(0, -34);
  c.quadraticCurveTo(0, -40, 7, -39);
  c.lineWidth = 3.2;
  c.strokeStyle = ink;
  c.stroke();
  c.lineWidth = 1.8;
  c.strokeStyle = '#64748B';
  c.stroke();

  // Warm lantern glow halo
  const prevAlpha = c.globalAlpha;
  c.fillStyle = '#fef08a';
  c.globalAlpha = prevAlpha * pulse;
  c.beginPath();
  c.arc(8, -36, 11, 0, Math.PI * 2);
  c.fill();
  c.globalAlpha = prevAlpha;

  c.fillStyle = glow;
  c.strokeStyle = ink;
  c.lineWidth = 1.6;
  c.beginPath();
  c.arc(8, -36, 4.2, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.restore();
}

export function drawCampusBench(c, x, y, angle, pal) {
  const palette = pal || {};
  const ink = palette.ink || '#18181B';
  const wood = palette.woodBench || '#D97706';

  c.save();
  c.translate(x, y);
  c.rotate(angle || 0);

  c.fillStyle = 'rgba(24,24,27,0.18)';
  c.beginPath();
  c.ellipse(1, 3, 18, 6, 0, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = ink;
  c.lineWidth = 1.6;

  // Iron legs
  c.fillStyle = '#334155';
  c.fillRect(-13, -4, 3, 7);
  c.strokeRect(-13, -4, 3, 7);
  c.fillRect(10, -4, 3, 7);
  c.strokeRect(10, -4, 3, 7);

  // Wooden seat + backrest slats
  c.fillStyle = wood;
  roundRectPath(c, -16, -6, 32, 6, 2);
  c.fill();
  c.stroke();

  c.fillStyle = '#F59E0B';
  roundRectPath(c, -15, -12, 30, 5, 2);
  c.fill();
  c.stroke();

  c.restore();
}

export function drawFlowerbed(c, fb, pal) {
  if (!fb) return;
  const palette = pal || {};
  const ink = palette.ink || '#18181B';
  const x = Number(fb.x) || 0;
  const y = Number(fb.y) || 0;
  const w = Number(fb.w) || 48;
  const h = Number(fb.h) || 16;

  c.save();
  c.strokeStyle = ink;
  c.lineWidth = 1.8;

  // Brick border
  c.fillStyle = '#C2410C';
  roundRectPath(c, x, y, w, h, 4);
  c.fill();
  c.stroke();

  // Greenery bed
  c.fillStyle = palette.lawnEdge || '#4ADE80';
  roundRectPath(c, x + 3, y + 3, Math.max(4, w - 6), Math.max(4, h - 6), 2.5);
  c.fill();
  c.stroke();

  // Tiny flower dots
  const bloomCols = [
    palette.sakuraLight || '#FBCFE8',
    palette.gold || '#FACC15',
    palette.lotusPink || '#F472B6',
    '#FFFFFF'
  ];
  const count = Math.max(3, Math.floor(w / 12));
  for (let i = 0; i < count; i++) {
    const fx = x + 7 + ((w - 14) * i) / Math.max(1, count - 1);
    const fy = y + h * (i % 2 === 0 ? 0.42 : 0.60);
    c.fillStyle = bloomCols[i % bloomCols.length];
    c.beginPath();
    c.arc(fx, fy, 2.2, 0, Math.PI * 2);
    c.fill();
  }

  c.restore();
}
