export function roundRectPath(c, x, y, w, h, r) {
  const safeW = Math.max(0, w);
  const safeH = Math.max(0, h);
  const rr = Math.max(0, Math.min(r, safeW / 2, safeH / 2));
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + safeW - rr, y);
  c.quadraticCurveTo(x + safeW, y, x + safeW, y + rr);
  c.lineTo(x + safeW, y + safeH - rr);
  c.quadraticCurveTo(x + safeW, y + safeH, x + safeW - rr, y + safeH);
  c.lineTo(x + rr, y + safeH);
  c.quadraticCurveTo(x, y + safeH, x, y + safeH - rr);
  c.lineTo(x, y + rr);
  c.quadraticCurveTo(x, y, x + rr, y);
  c.closePath();
}

export function drawCircle(c, x, y, r, strokeColor = '#18181B') {
  c.save();
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = strokeColor;
  c.lineWidth = 1.8;
  c.stroke();
  c.restore();
}

const _measureTextCache = new Map();
const MAX_MEASURE_CACHE = 256;

export function measureTextCached(c, text) {
  const str = String(text ?? '');
  const key = `${c.font}|${str}`;
  const cached = _measureTextCache.get(key);
  if (cached !== undefined) return cached;
  const width = c.measureText(str).width;
  if (_measureTextCache.size >= MAX_MEASURE_CACHE) {
    _measureTextCache.clear();
  }
  _measureTextCache.set(key, width);
  return width;
}

export function drawTag(c, text, x, y, bg, fg, strokeColor = '#18181B') {
  c.save();
  c.font = '700 12px system-ui, -apple-system, sans-serif';
  const w = measureTextCached(c, text) + 14;
  const h = 22;
  roundRectPath(c, x - w / 2, y - h / 2, w, h, 6);
  c.fillStyle = bg || '#FFFFFF';
  c.fill();
  c.lineWidth = 2;
  c.strokeStyle = strokeColor;
  c.stroke();
  c.fillStyle = fg || '#18181B';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, x, y + 0.5);
  c.restore();
}

export function drawBubble(c, text, x, y, accentBg = '#FFFFFF', accentText = '#18181B', strokeColor = '#18181B') {
  c.save();
  c.translate(x, y);
  c.font = '800 12px ui-monospace, SFMono-Regular, monospace';
  const label = String(text ?? '');
  const w = Math.max(26, measureTextCached(c, label) + 14);
  const h = 21;
  const r = 7;
  const halfW = w / 2;
  c.fillStyle = accentBg;
  c.strokeStyle = strokeColor;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-halfW + r, -h);
  c.lineTo(halfW - r, -h);
  c.quadraticCurveTo(halfW, -h, halfW, -h + r);
  c.lineTo(halfW, -r);
  c.quadraticCurveTo(halfW, 0, halfW - r, 0);
  c.lineTo(4, 0);
  c.lineTo(0, 6);
  c.lineTo(-4, 0);
  c.lineTo(-halfW + r, 0);
  c.quadraticCurveTo(-halfW, 0, -halfW, -r);
  c.lineTo(-halfW, -h + r);
  c.quadraticCurveTo(-halfW, -h, -halfW + r, -h);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = accentText;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(label, 0, -h / 2 + 0.5);
  c.restore();
}
