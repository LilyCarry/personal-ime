import { roundRectPath } from './primitives.js';
import { createTrackSpline } from './spline.js';
import {
  draw25DTree,
  drawClockTower,
  drawRoadSign,
  drawMeiLake,
  drawLibrary,
  drawTeachingBuildingAndFinish
} from './landmarks.js';

const landmarkRegistry = new Map();

export function registerLandmarkDrawer(type, drawerFn) {
  if (typeof type === 'string' && typeof drawerFn === 'function') {
    landmarkRegistry.set(type, drawerFn);
  }
}

function registerBuiltInLandmarks() {
  if (landmarkRegistry.size > 0) return;

  registerLandmarkDrawer('clock_tower', (ctx, item, _spline, timeSec, palette) => {
    drawClockTower(ctx, item.x, item.y, timeSec, item.scale || 1, palette, item.label || '南门钟楼');
  });
  registerLandmarkDrawer('road_sign', (ctx, item, _spline, _timeSec, palette) => {
    drawRoadSign(ctx, item.x, item.y, item.scale || 1, palette, item.label || '厚德大道');
  });
  registerLandmarkDrawer('mei_lake', (ctx, item, _spline, timeSec, palette) => {
    drawMeiLake(ctx, item.x, item.y, timeSec, item.scale || 1, palette, item.label || '眉湖');
  });
  registerLandmarkDrawer('library', (ctx, item, _spline, _timeSec, palette) => {
    drawLibrary(ctx, item.x, item.y, item.scale || 1, palette, item.label || '图书馆');
  });
  registerLandmarkDrawer('teaching_building', (ctx, item, spline, timeSec, palette, mapConfig) => {
    const finishCfg = (mapConfig.landmarks && mapConfig.landmarks.finish_arch) || { spline_s: 0.93, label: '终点 80m' };
    const finishPt = spline.sampleAt(typeof finishCfg.spline_s === 'number' ? finishCfg.spline_s : 0.93);
    drawTeachingBuildingAndFinish(
      ctx,
      finishPt,
      { x: item.x, y: item.y },
      timeSec,
      palette,
      item.label || '核心教学楼',
      finishCfg.label || '终点 80m'
    );
  });
  // finish_arch is rendered together with teaching_building when both are in legacy map_houde.json;
  // when used standalone via landmark_items[], it can still be skipped or paired explicitly.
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
  const spline = createTrackSpline(mapConfig.spline_control_points || [{ x: 100, y: 360 }, { x: 1500, y: 360 }], world.sample_count || 400);
  const finishS =
    mapConfig.landmarks && mapConfig.landmarks.finish_arch && typeof mapConfig.landmarks.finish_arch.spline_s === 'number'
      ? mapConfig.landmarks.finish_arch.spline_s
      : 0.94;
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
    // Order matters for 2.5D painter layering: background lakes/buildings before trees, or explicit order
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

  function drawVectorTerrain(ctx, timeSec) {
    ctx.fillStyle = palette.ground;
    ctx.fillRect(-200, -200, world.width + 400, world.height + 400);

    ctx.strokeStyle = palette.groundGrid;
    ctx.lineWidth = 1;
    for (let gx = 0; gx <= world.width; gx += 80) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, world.height);
      ctx.stroke();
    }
    for (let gy = 0; gy <= world.height; gy += 80) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(world.width, gy);
      ctx.stroke();
    }

    ctx.fillStyle = palette.lawn;
    ctx.strokeStyle = palette.lawnEdge;
    ctx.lineWidth = 3;
    (mapConfig.lawns || []).forEach((l) => {
      roundRectPath(ctx, l.x, l.y, l.w, l.h, l.r);
      ctx.fill();
      ctx.stroke();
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
    strokeSpline(ctx, roadHalf * 2, palette.ink);
    strokeSpline(ctx, (roadHalf - 2) * 2, palette.asphalt);

    ctx.save();
    ctx.setLineDash([20, 18]);
    strokeSpline(ctx, 3.5, palette.centerLine);
    ctx.setLineDash([]);
    ctx.restore();

    const startPt = spline.sampleAt(0.02);
    ctx.save();
    ctx.translate(startPt.x, startPt.y);
    ctx.rotate(startPt.angle);
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    for (let i = -2; i <= 2; i++) {
      ctx.fillRect(-10, i * 11 - 3, 20, 6);
    }
    ctx.restore();

    drawCheckeredFinishLine(ctx, timeSec);

    const items = getLandmarkItems();
    const tailItems = [];
    items.forEach((item) => {
      if (item.type === 'teaching_building') {
        tailItems.push(item);
        return;
      }
      const drawer = landmarkRegistry.get(item.type);
      if (drawer) drawer(ctx, item, spline, timeSec, palette, mapConfig);
    });

    (mapConfig.trees || []).forEach((t) => {
      draw25DTree(ctx, t.x, t.y, t.scale, palette);
    });

    tailItems.forEach((item) => {
      const drawer = landmarkRegistry.get(item.type);
      if (drawer) drawer(ctx, item, spline, timeSec, palette, mapConfig);
    });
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
    } else {
      drawVectorTerrain(ctx, timeSec);
    }
  }

  return {
    id: mapConfig.id || 'default_map',
    name: mapConfig.name || 'Track',
    world,
    spline,
    finishS,
    config: mapConfig,
    sampleAt: (s) => spline.sampleAt(s),
    drawTerrain
  };
}
