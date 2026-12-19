function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    2 * p1 +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

export function createTrackSpline(controlPts, sampleCount = 400) {
  const pts = Array.isArray(controlPts) && controlPts.length >= 2
    ? controlPts
    : [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  const count = Number.isFinite(sampleCount) ? Math.max(1, Math.round(sampleCount)) : 400;
  const raw = [];
  const segs = pts.length - 1;
  const stepsPerSeg = 60;

  for (let i = 0; i < segs; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(segs, i + 2)];
    for (let j = 0; j < stepsPerSeg; j++) {
      const t = j / stepsPerSeg;
      raw.push({
        x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRom(p0.y, p1.y, p2.y, p3.y, t)
      });
    }
  }
  raw.push(pts[pts.length - 1]);

  const cumLen = [0];
  let total = 0;
  for (let i = 1; i < raw.length; i++) {
    total += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y);
    cumLen.push(total);
  }

  const samples = [];
  let cursor = 0;
  for (let k = 0; k <= count; k++) {
    const target = (k / count) * total;
    while (cursor < cumLen.length - 2 && cumLen[cursor + 1] < target) {
      cursor++;
    }
    const span = Math.max(1e-5, cumLen[cursor + 1] - cumLen[cursor]);
    const u = (target - cumLen[cursor]) / span;
    const x = raw[cursor].x + (raw[cursor + 1].x - raw[cursor].x) * u;
    const y = raw[cursor].y + (raw[cursor + 1].y - raw[cursor].y) * u;
    samples.push({ x, y, s: k / count, tx: 1, ty: 0, angle: 0 });
  }

  for (let k = 0; k < samples.length; k++) {
    const prev = samples[Math.max(0, k - 1)];
    const next = samples[Math.min(samples.length - 1, k + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.max(1e-5, Math.hypot(dx, dy));
    samples[k].tx = dx / len;
    samples[k].ty = dy / len;
    samples[k].angle = Math.atan2(dy, dx);
  }

  function sampleAt(s) {
    const safeS = Number.isFinite(s) ? s : 0;
    const clamped = Math.max(0, Math.min(1, safeS));
    const idxF = clamped * (samples.length - 1);
    const i0 = Math.floor(idxF);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const u = idxF - i0;
    const a = samples[i0];
    const b = samples[i1];
    const tx = a.tx + (b.tx - a.tx) * u;
    const ty = a.ty + (b.ty - a.ty) * u;
    const tLen = Math.max(1e-5, Math.hypot(tx, ty));
    return {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      tx: tx / tLen,
      ty: ty / tLen,
      nx: -ty / tLen,
      ny: tx / tLen,
      angle: Math.atan2(ty, tx)
    };
  }

  return { samples, totalPx: total, sampleAt };
}
