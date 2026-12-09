import { roundRectPath, drawTag } from './primitives.js';

export function draw25DTree(c, x, y, scale, palette) {
  const s = scale || 1;
  c.save();
  c.translate(x, y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24, 24, 27, 0.22)';
  c.beginPath();
  c.ellipse(5, 3, 18, 9, 0, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = palette.trunk;
  c.strokeStyle = palette.ink;
  c.lineWidth = 2;
  c.fillRect(-4, -14, 8, 16);
  c.strokeRect(-4, -14, 8, 16);

  c.fillStyle = palette.treeDark;
  c.beginPath();
  c.arc(0, -24, 17, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.fillStyle = palette.treeLight;
  c.beginPath();
  c.arc(-3, -31, 13, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  c.restore();
}

export function drawClockTower(c, x, y, timeSec, scale, palette, label = '南门钟楼') {
  const s = scale || 1;
  c.save();
  c.translate(x, y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24,24,27,0.22)';
  c.beginPath();
  c.ellipse(12, 6, 42, 16, 0, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = palette.brickSide;
  c.strokeStyle = palette.ink;
  c.lineWidth = 2.2;
  c.beginPath();
  c.moveTo(22, -62);
  c.lineTo(38, -70);
  c.lineTo(38, -8);
  c.lineTo(22, 2);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = palette.brickFront;
  c.fillRect(-24, -62, 46, 64);
  c.strokeRect(-24, -62, 46, 64);

  c.fillStyle = palette.roofDark;
  c.beginPath();
  c.moveTo(0, -92);
  c.lineTo(25, -62);
  c.lineTo(40, -70);
  c.lineTo(14, -98);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = palette.roofRed;
  c.beginPath();
  c.moveTo(-28, -62);
  c.lineTo(0, -92);
  c.lineTo(25, -62);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = '#FFFFFF';
  c.beginPath();
  c.arc(-1, -40, 12, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  const mAng = timeSec * 1.4;
  c.beginPath();
  c.moveTo(-1, -40);
  c.lineTo(-1 + Math.cos(mAng) * 8, -40 + Math.sin(mAng) * 8);
  c.moveTo(-1, -40);
  c.lineTo(-1, -46);
  c.stroke();

  c.fillStyle = '#334155';
  roundRectPath(c, -10, -20, 18, 22, 7);
  c.fill();
  c.stroke();

  drawTag(c, label, 6, 18, '#FEF08A', palette.ink, palette.ink);
  c.restore();
}

export function drawRoadSign(c, x, y, scale, palette, label = '厚德大道') {
  const s = scale || 1;
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.fillStyle = 'rgba(24,24,27,0.22)';
  c.beginPath();
  c.ellipse(4, 2, 16, 6, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = palette.ink;
  c.lineWidth = 2;
  c.fillStyle = '#94A3B8';
  c.fillRect(-3, -24, 6, 26);
  c.strokeRect(-3, -24, 6, 26);
  roundRectPath(c, -38, -48, 76, 26, 5);
  c.fillStyle = '#15803D';
  c.fill();
  c.stroke();
  c.fillStyle = '#FFFFFF';
  c.font = '700 12px system-ui, -apple-system, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(label, 0, -35);
  c.restore();
}

export function drawMeiLake(c, x, y, timeSec, scale, palette, label = '眉湖') {
  const s = scale || 1;
  c.save();
  c.translate(x, y);
  c.scale(s, s);

  c.fillStyle = '#D6CFC2';
  c.strokeStyle = palette.ink;
  c.lineWidth = 2.2;
  c.beginPath();
  c.ellipse(0, 0, 146, 58, -0.06, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.fillStyle = palette.lakeDeep;
  c.beginPath();
  c.ellipse(0, 2, 134, 48, -0.06, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = palette.lakeTop;
  c.beginPath();
  c.ellipse(2, 5, 130, 44, -0.06, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.strokeStyle = '#E0F2FE';
  c.lineWidth = 2;
  for (let i = 0; i < 4; i++) {
    const wx = -75 + i * 48 + Math.sin(timeSec * 2 + i) * 6;
    const wy = -10 + (i % 2) * 18;
    c.beginPath();
    c.moveTo(wx, wy);
    c.lineTo(wx + 22, wy);
    c.stroke();
  }

  c.fillStyle = '#F59E0B';
  c.strokeStyle = palette.ink;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-26, 26);
  c.quadraticCurveTo(0, 6, 26, 26);
  c.lineTo(26, 36);
  c.quadraticCurveTo(0, 18, -26, 36);
  c.closePath();
  c.fill();
  c.stroke();

  drawTag(c, label, 0, -4, '#FFFFFF', '#0369A1', palette.ink);
  c.restore();
}

export function drawLibrary(c, x, y, scale, palette, label = '图书馆') {
  const s = scale || 1;
  c.save();
  c.translate(x, y);
  c.scale(s, s);

  c.fillStyle = 'rgba(24,24,27,0.22)';
  c.beginPath();
  c.ellipse(10, 10, 74, 24, 0, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = palette.ink;
  c.lineWidth = 2.2;

  c.fillStyle = palette.brickSide;
  c.beginPath();
  c.moveTo(56, -48);
  c.lineTo(74, -58);
  c.lineTo(74, -4);
  c.lineTo(56, 8);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = '#CBD5E1';
  c.beginPath();
  c.moveTo(-60, -48);
  c.lineTo(-42, -58);
  c.lineTo(74, -58);
  c.lineTo(56, -48);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = palette.brickFront;
  c.fillRect(-60, -48, 116, 56);
  c.strokeRect(-60, -48, 116, 56);

  c.fillStyle = palette.windowBlue;
  for (let row = 0; row < 2; row++) {
    c.fillRect(-50, -38 + row * 19, 96, 11);
    c.strokeRect(-50, -38 + row * 19, 96, 11);
  }

  drawTag(c, label, -2, -58, palette.policeBlue, '#FFFFFF', palette.ink);
  c.restore();
}

export function drawTeachingBuildingAndFinish(c, finishPt, buildingPos, timeSec, palette, bLabel = '核心教学楼', fLabel = '终点 80m') {
  c.save();
  c.translate(buildingPos.x, buildingPos.y);
  c.strokeStyle = palette.ink;
  c.lineWidth = 2.2;
  c.fillStyle = 'rgba(24,24,27,0.2)';
  c.beginPath();
  c.ellipse(6, 18, 62, 20, 0, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = palette.brickSide;
  c.beginPath();
  c.moveTo(42, -46);
  c.lineTo(58, -56);
  c.lineTo(58, 6);
  c.lineTo(42, 16);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = '#E2E8F0';
  c.beginPath();
  c.moveTo(-48, -46);
  c.lineTo(-32, -56);
  c.lineTo(58, -56);
  c.lineTo(42, -46);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = '#FEF3C7';
  c.fillRect(-48, -46, 90, 62);
  c.strokeRect(-48, -46, 90, 62);

  c.fillStyle = palette.windowBlue;
  c.fillRect(-38, -36, 70, 12);
  c.strokeRect(-38, -36, 70, 12);
  c.fillRect(-38, -18, 70, 12);
  c.strokeRect(-38, -18, 70, 12);
  drawTag(c, bLabel, -2, -56, palette.thiefOrange, '#FFFFFF', palette.ink);
  c.restore();

  c.save();
  c.translate(finishPt.x, finishPt.y);
  c.save();
  c.rotate(finishPt.angle);
  for (let r = -3; r < 3; r++) {
    for (let col = 0; col < 2; col++) {
      c.fillStyle = (r + col) % 2 === 0 ? '#FFFFFF' : palette.ink;
      c.fillRect(-8 + col * 8, r * 12, 8, 12);
    }
  }
  c.restore();

  const ox = finishPt.nx * 36;
  const oy = finishPt.ny * 36;
  c.beginPath();
  c.moveTo(-ox, -oy);
  c.lineTo(-ox, -oy - 46);
  c.lineTo(ox, oy - 46);
  c.lineTo(ox, oy);
  c.lineWidth = 8;
  c.strokeStyle = palette.ink;
  c.stroke();
  c.lineWidth = 4;
  c.strokeStyle = palette.thiefOrange;
  c.stroke();

  const pulse = 1 + Math.sin(timeSec * 5) * 0.04;
  c.save();
  c.translate(0, -48);
  c.scale(pulse, pulse);
  drawTag(c, fLabel, 0, 0, palette.gold, palette.ink, palette.ink);
  c.restore();
  c.restore();
}
