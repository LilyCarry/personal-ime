import { roundRectPath } from './primitives.js';
import { createTrackSpline } from './spline.js';
import {
  draw25DTree,
  drawClockTower,
  drawRoadSign,
  drawMeiLake,
  drawLibrary,
  drawTeachingBuilding,
  drawFinishArchPillar,
  drawFinishArchBanner,
  drawStreetLamp,
  drawCampusBench,
  drawFlowerbed
} from './landmarks.js?v=2';

const landmarkRegistry = new Map();

export function registerLandmarkDrawer(type, drawerFn) {
  if (typeof type === 'string' && typeof drawerFn === 'function') {
    landmarkRegistry.set(type, drawerFn);
  }
}

function registerBuiltInLandmarks() {
  if (landmarkRegistry.size > 0) return;

  registerLandmarkDrawer('clock_tower', (ctx, item, _spline, timeSec, palette) => {
    drawClockTower(ctx, item, timeSec, palette);
  });
  registerLandmarkDrawer('road_sign', (ctx, item, _spline, _timeSec, palette) => {
    drawRoadSign(ctx, item, palette);
  });
  registerLandmarkDrawer('mei_lake', (ctx, item, _spline, timeSec, palette) => {
    drawMeiLake(ctx, item, timeSec, palette);
  });
  registerLandmarkDrawer('library', (ctx, item, _spline, _timeSec, palette) => {
    drawLibrary(ctx, item, palette);
  });
  registerLandmarkDrawer('teaching_building', (ctx, item, _spline, _timeSec, palette) => {
    drawTeachingBuilding(ctx, item, palette);
  });
  registerLandmarkDrawer('finish_arch', () => {});
}

registerBuiltInLandmarks();

export function createMapAdapter(mapConfig, themeConfig) {
  const palette = themeConfig.map_palette;
  const world = mapConfig.world || {
    width: 1600,
    height: 720,
    track_meters: 80,
    road_half_width: 38,
    curb_width: 9,
    sample_count: 400
  };
  const spline = createTrackSpline(
    mapConfig.spline_control_points || [{ x: 100, y: 360 }, { x: 1500, y: 360 }],
    world.sample_count || 400
  );
  const finishCfg = (mapConfig.landmarks && mapConfig.landmarks.finish_arch) || { spline_s: 0.93, label: '终点 80m' };
  const finishS = typeof finishCfg.spline_s === 'number' ? finishCfg.spline_s : 0.94;
  const finishLabel = finishCfg.label || '终点 80m';
  const renderMode = mapConfig.render_mode || (mapConfig.background_image ? 'image' : 'vector');

  let bgImage = null;
  let bgLoaded = false;
  if (renderMode === 'image' && mapConfig.background_image && typeof Image !== 'undefined') {
    bgImage = new Image();
    bgImage.onload = () => {
      bgLoaded = true;
    };
    bgImage.src = mapConfig.background_image;
  }

  function strokeSpline(ctx, width, color) {
    ctx.beginPath();
    spline.samples.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function getLandmarkItems() {
    if (Array.isArray(mapConfig.landmark_items)) {
      return mapConfig.landmark_items;
    }
    const items = [];
    const lm = mapConfig.landmarks || {};
    const order = ['mei_lake', 'clock_tower', 'road_sign', 'library', 'teaching_building'];
    order.forEach((key) => {
      if (lm[key]) items.push({ type: key, ...lm[key] });
    });
    Object.keys(lm).forEach((key) => {
      if (key === 'finish_arch' || order.includes(key)) return;
      items.push({ type: lm[key].type || key, ...lm[key] });
    });
    return items;
  }

  function drawPlazaAprons(ctx) {
    const lm = mapConfig.landmarks || {};
    const stone = palette.plazaStone || '#E5DEC9';
    const edge = palette.plazaEdge || '#C7BEA6';
    const aprons = [];
    if (lm.clock_tower) {
      aprons.push({ x: lm.clock_tower.x - 56, y: lm.clock_tower.y - 22, w: 128, h: 56, r: 12 });
    }
    if (lm.library) {
      aprons.push({ x: lm.library.x - 84, y: lm.library.y - 22, w: 176, h: 56, r: 14 });
    }
    if (lm.teaching_building) {
      aprons.push({ x: lm.teaching_building.x - 74, y: lm.teaching_building.y - 20, w: 152, h: 54, r: 14 });
    }

    ctx.save();
    ctx.fillStyle = stone;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    aprons.forEach((ap) => {
      roundRectPath(ctx, ap.x, ap.y, ap.w, ap.h, ap.r);
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawLawns(ctx) {
    const lawns = mapConfig.lawns || [];
    const accentCols = [
      palette.sakuraLight || '#FBCFE8',
      palette.gold || '#FACC15',
      '#FFFFFF'
    ];
    lawns.forEach((l, idx) => {
      ctx.save();
      roundRectPath(ctx, l.x, l.y, l.w, l.h, l.r);
      ctx.fillStyle = palette.lawn;
      ctx.fill();

      ctx.save();
      ctx.clip();
      // Subtle mowed grass stripes
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      for (let sx = l.x - l.h; sx < l.x + l.w + l.h; sx += 34) {
        ctx.beginPath();
        ctx.moveTo(sx, l.y + l.h);
        ctx.lineTo(sx + 16, l.y + l.h);
        ctx.lineTo(sx + 16 + l.h * 0.45, l.y);
        ctx.lineTo(sx + l.h * 0.45, l.y);
        ctx.closePath();
        ctx.fill();
      }
      // Deterministic tiny grass/flower tufts
      const tuftCount = Math.min(10, Math.max(4, Math.floor((l.w * l.h) / 14000)));
      for (let i = 0; i < tuftCount; i++) {
        const u = ((i * 37 + idx * 19 + 13) % 86 + 7) / 100;
        const v = ((i * 53 + idx * 29 + 17) % 74 + 13) / 100;
        const fx = l.x + l.w * u;
        const fy = l.y + l.h * v;
        if (i % 2 === 0) {
          ctx.fillStyle = accentCols[(i + idx) % accentCols.length];
          ctx.beginPath();
          ctx.arc(fx, fy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.strokeStyle = palette.lawnEdge;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(fx - 3, fy + 2);
          ctx.lineTo(fx - 1, fy - 3);
          ctx.moveTo(fx + 1, fy + 2);
          ctx.lineTo(fx + 3, fy - 3);
          ctx.stroke();
        }
      }
      ctx.restore();

      ctx.strokeStyle = palette.lawnEdge;
      ctx.lineWidth = 3;
      roundRectPath(ctx, l.x, l.y, l.w, l.h, l.r);
      ctx.stroke();
      ctx.restore();
    });
  }

  function drawCurbJoints(ctx, roadHalf, curbW) {
    const samples = spline.samples;
    if (!samples || samples.length < 2) return;
    const innerR = roadHalf + 1;
    const outerR = roadHalf + curbW - 2;
    ctx.save();
    ctx.strokeStyle = 'rgba(24, 24, 27, 0.20)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 4; i < samples.length - 4; i += 6) {
      const p = samples[i];
      const nx = -p.ty;
      const ny = p.tx;
      ctx.moveTo(p.x + nx * innerR, p.y + ny * innerR);
      ctx.lineTo(p.x + nx * outerR, p.y + ny * outerR);
      ctx.moveTo(p.x - nx * innerR, p.y - ny * innerR);
      ctx.lineTo(p.x - nx * outerR, p.y - ny * outerR);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawCrosswalks(ctx, roadHalf) {
    const crosswalks = Array.isArray(mapConfig.crosswalks) ? mapConfig.crosswalks : [];
    const spanHalf = Math.max(18, roadHalf - 11);
    const step = 10;
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.80)';
    ctx.strokeStyle = 'rgba(24, 24, 27, 0.25)';
    ctx.lineWidth = 1;
    crosswalks.forEach((sVal) => {
      const pt = spline.sampleAt(sVal);
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(pt.angle);
      for (let y = -spanHalf; y <= spanHalf - 5; y += step) {
        ctx.fillRect(-10, y, 20, 5.5);
        ctx.strokeRect(-10, y, 20, 5.5);
      }
      ctx.restore();
    });
    ctx.restore();
  }

  function drawDistanceMarkers(ctx) {
    const markers = Array.isArray(mapConfig.distance_markers) ? mapConfig.distance_markers : [];
    const trackMeters = Math.max(10, world.track_meters || 80);
    const spanS = Math.max(0.1, finishS - 0.08);

    ctx.save();
    ctx.font = '800 11px ui-monospace, SFMono-Regular, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    markers.forEach((meters) => {
      const sVal = 0.08 + (Number(meters) / trackMeters) * spanS;
      if (sVal <= 0.04 || sVal >= finishS - 0.04) return;
      const pt = spline.sampleAt(sVal);
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(pt.angle);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(14, -7);
      ctx.lineTo(20, 0);
      ctx.lineTo(14, 7);
      ctx.stroke();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
      ctx.fillText(`${meters}m`, -2, 0.5);
      ctx.restore();
    });
    ctx.restore();
  }

  function drawStartLine(ctx, roadHalf) {
    const startPt = spline.sampleAt(0.02);
    const spanHalf = Math.max(16, roadHalf - 10);
    ctx.save();
    ctx.translate(startPt.x, startPt.y);
    ctx.rotate(startPt.angle);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
    ctx.fillRect(-4, -spanHalf, 8, spanHalf * 2);
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-4, -spanHalf, 8, spanHalf * 2);

    ctx.fillStyle = 'rgba(254, 240, 138, 0.85)';
    ctx.font = '800 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('起点', 16, 0);
    ctx.restore();
  }

  function drawCheckeredFinishLine(ctx, timeSec) {
    const roadHalf = world.road_half_width || 38;
    const bandW = (roadHalf - 2) * 2;
    const rows = 8;
    const cols = 3;
    const cellH = bandW / rows;
    const cellW = 7.5;
    const totalW = cellW * cols;

    // Animated directional chevrons on asphalt guiding toward the finish line
    const pulse = 0.55 + 0.35 * Math.sin((timeSec || 0) * 5.0);
    [finishS - 0.042, finishS - 0.022].forEach((sVal) => {
      if (sVal <= 0.05) return;
      const apt = spline.sampleAt(sVal);
      ctx.save();
      ctx.translate(apt.x, apt.y);
      ctx.rotate(apt.angle);
      ctx.strokeStyle = `rgba(250, 204, 21, ${pulse.toFixed(2)})`;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-6, -12);
      ctx.lineTo(6, 0);
      ctx.lineTo(-6, 12);
      ctx.stroke();
      ctx.restore();
    });

    const finPt = spline.sampleAt(finishS);
    ctx.save();
    ctx.translate(finPt.x, finPt.y);
    ctx.rotate(finPt.angle);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-totalW / 2 - 1.5, -bandW / 2 - 1.5, totalW + 3, bandW + 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#18181B' : '#FFFFFF';
        ctx.fillRect(-totalW / 2 + c * cellW, -bandW / 2 + r * cellH, cellW, cellH);
      }
    }
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 2.4;
    ctx.strokeRect(-totalW / 2, -bandW / 2, totalW, bandW);
    ctx.restore();
  }

  function drawGround(ctx, timeSec) {
    if (renderMode === 'image') {
      drawImageTerrain(ctx, timeSec);
      return;
    }

    ctx.fillStyle = palette.ground;
    ctx.fillRect(-240, -240, world.width + 480, world.height + 480);

    ctx.strokeStyle = palette.groundGrid;
    ctx.lineWidth = 1;
    for (let gx = -160; gx <= world.width + 160; gx += 80) {
      ctx.beginPath();
      ctx.moveTo(gx, -160);
      ctx.lineTo(gx, world.height + 160);
      ctx.stroke();
    }
    for (let gy = -160; gy <= world.height + 160; gy += 80) {
      ctx.beginPath();
      ctx.moveTo(-160, gy);
      ctx.lineTo(world.width + 160, gy);
      ctx.stroke();
    }

    drawPlazaAprons(ctx);
    drawLawns(ctx);

    // Mei Lake sits in the ground terrain layer before road & vertical props
    const items = getLandmarkItems();
    items.forEach((item) => {
      if (item.type === 'mei_lake') {
        const drawer = landmarkRegistry.get('mei_lake');
        if (drawer) drawer(ctx, item, spline, timeSec, palette, mapConfig);
      }
    });

    const roadHalf = world.road_half_width || 38;
    const curbW = world.curb_width || 9;

    ctx.save();
    ctx.translate(0, 8);
    strokeSpline(ctx, (roadHalf + curbW) * 2 + 4, palette.ink);
    ctx.restore();

    ctx.save();
    ctx.translate(0, 4);
    strokeSpline(ctx, (roadHalf + curbW) * 2, palette.curbSide);
    ctx.restore();

    strokeSpline(ctx, (roadHalf + curbW) * 2, palette.ink);
    strokeSpline(ctx, (roadHalf + curbW - 2) * 2, palette.curbTop);
    drawCurbJoints(ctx, roadHalf, curbW);

    strokeSpline(ctx, roadHalf * 2, palette.ink);
    strokeSpline(ctx, (roadHalf - 2) * 2, palette.asphalt);

    // Crisp thin white road shoulder lines via kink-free layered stroke
    strokeSpline(ctx, (roadHalf - 3.5) * 2, 'rgba(255, 255, 255, 0.78)');
    strokeSpline(ctx, (roadHalf - 5.5) * 2, palette.asphalt);

    // Inner crown highlight band
    ctx.save();
    ctx.globalAlpha = 0.42;
    strokeSpline(ctx, (roadHalf - 15) * 2, palette.asphaltLight);
    ctx.restore();

    // Dashed yellow centerline
    ctx.save();
    ctx.setLineDash([20, 18]);
    strokeSpline(ctx, 3.5, palette.centerLine);
    ctx.setLineDash([]);
    ctx.restore();

    drawCrosswalks(ctx, roadHalf);
    drawDistanceMarkers(ctx);
    drawStartLine(ctx, roadHalf);
    drawCheckeredFinishLine(ctx, timeSec);

    (mapConfig.flowerbeds || []).forEach((fb) => {
      drawFlowerbed(ctx, fb, palette);
    });
  }

  function getVerticalRenderables(timeSec) {
    if (renderMode === 'image') return [];

    const list = [];
    const roadHalf = world.road_half_width || 38;
    const curbW = world.curb_width || 9;

    getLandmarkItems().forEach((item) => {
      if (item.type === 'mei_lake' || item.type === 'finish_arch') return;
      const drawer = landmarkRegistry.get(item.type);
      if (!drawer) return;
      list.push({
        sortY: Number(item.y) || 0,
        draw: (c) => drawer(c, item, spline, timeSec, palette, mapConfig)
      });
    });

    // Decoupled finish arch back & front curb pillars sorted by their own base Y
    const finPt = spline.sampleAt(finishS);
    const pillarOffset = roadHalf + 6;
    const p1x = finPt.x - finPt.nx * pillarOffset;
    const p1y = finPt.y - finPt.ny * pillarOffset;
    const p2x = finPt.x + finPt.nx * pillarOffset;
    const p2y = finPt.y + finPt.ny * pillarOffset;
    list.push({ sortY: p1y, draw: (c) => drawFinishArchPillar(c, p1x, p1y, palette) });
    list.push({ sortY: p2y, draw: (c) => drawFinishArchPillar(c, p2x, p2y, palette) });

    (mapConfig.trees || []).forEach((t) => {
      list.push({
        sortY: Number(t.y) || 0,
        draw: (c) => draw25DTree(c, t.x, t.y, t.scale, palette, t.variant || 'green', timeSec)
      });
    });

    const lampOffset = roadHalf + curbW + 7;
    (mapConfig.lamps || []).forEach((l) => {
      let lx = l.x;
      let ly = l.y;
      if (typeof l.s === 'number') {
        const pt = spline.sampleAt(l.s);
        const side = l.side === -1 ? -1 : 1;
        lx = pt.x + pt.nx * lampOffset * side;
        ly = pt.y + pt.ny * lampOffset * side;
      }
      if (typeof lx === 'number' && typeof ly === 'number') {
        list.push({
          sortY: ly,
          draw: (c) => drawStreetLamp(c, lx, ly, timeSec, palette)
        });
      }
    });

    (mapConfig.benches || []).forEach((b) => {
      list.push({
        sortY: Number(b.y) || 0,
        draw: (c) => drawCampusBench(c, b.x, b.y, b.angle || 0, palette)
      });
    });

    return list;
  }

  function drawOverhead(ctx, timeSec) {
    if (renderMode === 'image') return;
    const finPt = spline.sampleAt(finishS);
    drawFinishArchBanner(ctx, finPt, world.road_half_width || 38, timeSec, palette, finishLabel);
  }

  function drawImageTerrain(ctx, timeSec) {
    ctx.fillStyle = palette.ground;
    ctx.fillRect(-200, -200, world.width + 400, world.height + 400);

    if (bgImage && bgLoaded) {
      ctx.drawImage(bgImage, 0, 0, world.width, world.height);
    }

    if (mapConfig.draw_path_overlay !== false) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      strokeSpline(ctx, (world.road_half_width || 38) * 1.4, palette.ink);
      ctx.globalAlpha = 0.65;
      ctx.setLineDash([16, 16]);
      strokeSpline(ctx, 3, palette.centerLine);
      ctx.setLineDash([]);
      ctx.restore();
    }
    drawCheckeredFinishLine(ctx, timeSec);
  }

  function drawTerrain(ctx, timeSec) {
    if (renderMode === 'image') {
      drawImageTerrain(ctx, timeSec);
      return;
    }
    drawGround(ctx, timeSec);
    const verticals = getVerticalRenderables(timeSec).sort((a, b) => a.sortY - b.sortY);
    for (let i = 0; i < verticals.length; i++) {
      verticals[i].draw(ctx);
    }
    drawOverhead(ctx, timeSec);
  }

  return {
    id: mapConfig.id || 'default_map',
    name: mapConfig.name || 'Track',
    world,
    spline,
    finishS,
    config: mapConfig,
    sampleAt: (s) => spline.sampleAt(s),
    drawGround,
    getVerticalRenderables,
    drawOverhead,
    drawTerrain
  };
}
