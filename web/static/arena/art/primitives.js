export function roundRectPath(c, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + w - rr, y);
  c.quadraticCurveTo(x + w, y, x + w, y + rr);
  c.lineTo(x + w, y + h - rr);
  c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  c.lineTo(x + rr, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - rr);
  c.lineTo(x, y + rr);
  c.quadraticCurveTo(x, y, x + rr, y);
  c.closePath();
}

export function drawCircle(c, x, y, r, strokeColor = '#18181B') {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = strokeColor;
  c.lineWidth = 1.8;
  c.stroke();
}

export function drawTag(c, text, x, y, bg, fg, strokeColor = '#18181B') {
  c.save();
  c.font = '700 12px system-ui, -apple-system, sans-serif';
  const w = c.measureText(text).width + 14;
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
  const w = Math.max(26, text.length * 10 + 12);
  const h = 21;
  c.fillStyle = accentBg;
  c.strokeStyle = strokeColor;
  c.lineWidth = 2;
  roundRectPath(c, -w / 2, -h, w, h, 7);
  c.fill();
  c.stroke();

  c.beginPath();
  c.moveTo(-4, 0);
  c.lineTo(0, 6);
  c.lineTo(4, 0);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = accentText;
  c.font = '800 12px ui-monospace, SFMono-Regular, monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, 0, -h / 2 + 0.5);
  c.restore();
}
