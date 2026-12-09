import { roundRectPath, drawTag, drawBubble } from './primitives.js';

export function drawRunner(c, opts, palette) {
  const {
    role,
    x,
    y,
    tx,
    ty,
    timeSec,
    scale = 1,
    fever = false,
    slipping = false,
    bubbleText = 'F'
  } = opts;

  const facing = tx >= -0.08 ? 1 : -1;
  const speedMul = fever ? 17 : 11;
  const phase = timeSec * speedMul;
  const bounce = slipping ? 0 : Math.abs(Math.sin(phase)) * 3.5;
  const stride = slipping ? 0 : Math.sin(phase) * 7;
  const lean = slipping ? 0.55 * Math.sin(timeSec * 14) : ty * 0.14;

  c.save();
  c.translate(x, y);
  c.scale(scale, scale);

  c.fillStyle = 'rgba(24, 24, 27, 0.28)';
  c.beginPath();
  c.ellipse(0, 12, 16, 6.5, 0, 0, Math.PI * 2);
  c.fill();

  if (fever) {
    const glowR = 23 + Math.sin(timeSec * 14) * 3;
    c.fillStyle = role === 'police' ? 'rgba(250, 204, 21, 0.34)' : 'rgba(255, 90, 31, 0.24)';
    c.beginPath();
    c.arc(0, -10, glowR, 0, Math.PI * 2);
    c.fill();

    c.strokeStyle = palette.gold;
    c.lineWidth = 2.2;
    for (let i = 0; i < 3; i++) {
      const ly = -22 + i * 10;
      c.beginPath();
      c.moveTo(-facing * 16, ly);
      c.lineTo(-facing * (28 + (i % 2) * 8), ly);
      c.stroke();
    }
  }

  c.save();
  c.translate(0, -bounce);
  c.rotate(lean);
  c.scale(facing, 1);

  c.strokeStyle = palette.ink;
  c.lineWidth = 4.5;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(-2, 0);
  c.lineTo(-4 - stride, 10);
  c.stroke();

  c.beginPath();
  c.moveTo(2, 0);
  c.lineTo(4 + stride, 10);
  c.stroke();

  c.lineWidth = 2.1;
  if (role === 'police') {
    roundRectPath(c, -10, -16, 20, 18, 6);
    c.fillStyle = palette.policeBlue;
    c.fill();
    c.stroke();

    c.fillStyle = palette.gold;
    c.fillRect(-9, -4, 18, 3.5);
    c.fillRect(2, -13, 5, 4);

    c.fillStyle = '#FFFFFF';
    c.beginPath();
    c.arc(9 + stride * 0.4, -7, 4, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    c.fillStyle = '#FDE68A';
    c.beginPath();
    c.arc(1, -24, 10.5, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    c.fillStyle = palette.ink;
    c.beginPath();
    c.arc(5, -24, 1.7, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = '#1E3A8A';
    c.beginPath();
    c.ellipse(1, -33, 12, 5, -0.08, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    c.fillStyle = palette.ink;
    c.fillRect(2, -31, 11, 3);
    c.fillStyle = palette.gold;
    c.beginPath();
    c.arc(4, -34, 2.5, 0, Math.PI * 2);
    c.fill();

    const flashBlue = Math.floor(timeSec * 6) % 2 === 0;
    c.fillStyle = flashBlue ? '#38BDF8' : palette.red;
    c.beginPath();
    c.arc(-3, -39, 3.3, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  } else {
    roundRectPath(c, -10, -16, 20, 18, 6);
    c.fillStyle = palette.thiefStripe;
    c.fill();
    c.stroke();
    c.fillStyle = palette.ink;
    c.fillRect(-9, -12, 18, 3);
    c.fillRect(-9, -6, 18, 3);

    c.fillStyle = '#FDE68A';
    c.beginPath();
    c.arc(1, -24, 10, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    c.fillStyle = palette.ink;
    roundRectPath(c, -2, -28, 12, 6, 3);
    c.fill();
    c.fillStyle = '#FFFFFF';
    c.beginPath();
    c.arc(5, -25, 1.6, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = palette.thiefOrange;
    c.beginPath();
    c.arc(0, -29, 10, Math.PI, 0);
    c.closePath();
    c.fill();
    c.stroke();
    c.beginPath();
    c.arc(-2, -39, 3.2, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    c.save();
    c.translate(7, -6);
    c.rotate(-0.18);
    roundRectPath(c, -7, -4, 16, 8, 2);
    c.fillStyle = '#27272A';
    c.fill();
    c.stroke();
    c.fillStyle = palette.thiefOrange;
    c.fillRect(-4, -2, 3, 2);
    c.fillStyle = '#F8FAFC';
    c.fillRect(0, -2, 6, 2);
    c.fillRect(-4, 1, 9, 1.8);
    c.restore();
  }
  c.restore();

  if (slipping) {
    for (let i = 0; i < 3; i++) {
      const a = timeSec * 8 + i * ((Math.PI * 2) / 3);
      const sx = Math.cos(a) * 16;
      const sy = -44 + Math.sin(a) * 5;
      c.fillStyle = palette.gold;
      c.strokeStyle = palette.ink;
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(sx, sy, 3.6, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }
    drawTag(c, '滑倒 -1.2s', 0, -58, '#FEF08A', palette.ink, palette.ink);
  } else if (bubbleText) {
    const bg = fever ? '#FEF08A' : '#FFFFFF';
    const fg = role === 'police' ? palette.policeBlue : '#C2410C';
    drawBubble(c, bubbleText, 0, -44, bg, fg, palette.ink);
  }

  c.restore();
}
