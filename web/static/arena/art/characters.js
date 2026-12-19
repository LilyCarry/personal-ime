import { roundRectPath, drawTag, drawBubble } from './primitives.js?v=3';

function drawArticulatedLeg(c, hipX, hipY, footX, footY, kneeForward, inkColor) {
  const kneeX = (hipX + footX) * 0.5 + kneeForward;
  const kneeY = (hipY + footY) * 0.5 - 0.8;

  c.strokeStyle = inkColor;
  c.lineWidth = 4.2;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(hipX, hipY);
  c.lineTo(kneeX, kneeY);
  c.lineTo(footX, footY);
  c.stroke();

  c.fillStyle = inkColor;
  c.beginPath();
  c.arc(footX + 1.1, footY, 2.3, 0, Math.PI * 2);
  c.fill();
}

function drawPoliceArm(c, shoulderX, shoulderY, swingRad, inkColor) {
  const elbowX = shoulderX + Math.sin(swingRad) * 5.2 + 1.2;
  const elbowY = shoulderY + Math.cos(swingRad) * 4.8;
  const handX = shoulderX + Math.sin(swingRad) * 10.6 + 2.2;
  const handY = shoulderY + Math.cos(swingRad) * 8.6;

  c.strokeStyle = inkColor;
  c.lineWidth = 3.3;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(shoulderX, shoulderY);
  c.lineTo(elbowX, elbowY);
  c.lineTo(handX, handY);
  c.stroke();

  c.fillStyle = '#FFFFFF';
  c.strokeStyle = inkColor;
  c.lineWidth = 1.9;
  c.beginPath();
  c.arc(handX, handY, 3.4, 0, Math.PI * 2);
  c.fill();
  c.stroke();
}

export function drawRunner(c, opts, palette) {
  const {
    role,
    x,
    y,
    tx = 1,
    ty = 0,
    timeSec = 0,
    scale = 1,
    fever = false,
    slipping = false,
    stumble = false,
    panicLevel = 0,
    bubbleText = 'F',
    stridePhase = null,
    speedNorm = null,
    facing = null,
    hitPulse = 0,
    closeChase = false
  } = opts;

  const isStumble = Boolean(stumble) && !slipping;
  const resolvedFacing = facing !== null && facing !== undefined ? facing : (tx >= -0.08 ? 1 : -1);
  const dir = resolvedFacing >= 0 ? 1 : -1;
  const scaleX = resolvedFacing >= 0 ? Math.max(0.22, resolvedFacing) : Math.min(-0.22, resolvedFacing);

  const phase = stridePhase !== null && stridePhase !== undefined
    ? stridePhase
    : timeSec * (fever ? 17 : 11);
  const resolvedSpeedNorm = speedNorm !== null && speedNorm !== undefined
    ? speedNorm
    : (slipping ? 0 : (fever ? 1.2 : 0.85));
  const moveAmp = slipping ? 0 : Math.max(0, Math.min(1.25, resolvedSpeedNorm));
  const pulse = Math.max(0, Math.min(1, Number(hitPulse || 0)));
  const isIdle = !slipping && !isStumble && moveAmp < 0.08;

  const idleWeight = isIdle ? 1 : Math.max(0, 1 - (moveAmp - 0.08) / 0.14);
  const runWeight = isIdle ? 0 : Math.min(1, moveAmp / 0.25);

  const breathBob = Math.sin(timeSec * 3.2) * 0.9;
  const runBounce = Math.abs(Math.sin(phase)) * 3.8 * moveAmp;
  const bounce = slipping
    ? 0
    : (isStumble
      ? Math.abs(Math.sin(timeSec * 24)) * 0.8
      : breathBob * idleWeight + runBounce * (1 - idleWeight * 0.65));

  const panicScale = Math.min(3, Math.max(0, Number(panicLevel || 0)));
  const jitterX = isStumble ? Math.sin(timeSec * 42) * (1.8 + panicScale * 0.65) : 0;

  let worldLean;
  if (slipping) {
    worldLean = -dir * 0.44 + Math.sin(timeSec * 14) * 0.18;
  } else if (isStumble) {
    worldLean = dir * (-0.16 + Math.sin(timeSec * 28) * (0.05 + panicScale * 0.028));
  } else {
    const feverLean = fever ? 0.12 : 0;
    const chaseLean = closeChase && role === 'police' ? 0.07 : 0;
    worldLean = ty * 0.14 + dir * (moveAmp * 0.08 + pulse * 0.12 + chaseLean + feverLean);
  }

  const sx = 1 + pulse * 0.08;
  const sy = 1 - pulse * 0.06;

  c.save();
  c.translate(x + jitterX, y);
  c.scale(scale, scale);

  c.fillStyle = 'rgba(24, 24, 27, 0.28)';
  c.beginPath();
  c.ellipse(0, 12, 16, 6.5, 0, 0, Math.PI * 2);
  c.fill();

  if (fever) {
    const glowR = 23 + Math.sin(timeSec * 14) * 3 + pulse * 2.5;
    c.fillStyle = role === 'police' ? 'rgba(250, 204, 21, 0.34)' : 'rgba(255, 90, 31, 0.24)';
    c.beginPath();
    c.arc(0, -10, glowR, 0, Math.PI * 2);
    c.fill();

    c.strokeStyle = palette.gold;
    c.lineWidth = 2.2;
    for (let i = 0; i < 3; i++) {
      const ly = -22 + i * 10;
      const streakWave = Math.sin(timeSec * 22 + i * 1.7) * 3;
      c.beginPath();
      c.moveTo(-dir * 16, ly);
      c.lineTo(-dir * (28 + (i % 2) * 8 + streakWave), ly);
      c.stroke();
    }
  }

  c.save();
  c.translate(0, -bounce);
  c.translate(0, 10);
  c.rotate(worldLean);
  c.scale(scaleX * sx, sy);
  c.translate(0, -10);

  // Compute articulated leg targets
  let backFootX = -4;
  let backFootY = 10;
  let backKneeFwd = 2.2;
  let frontFootX = 4;
  let frontFootY = 10;
  let frontKneeFwd = 2.2;

  if (slipping) {
    const kick = Math.sin(timeSec * 14) * 2.5;
    backFootX = -7 + kick;
    backFootY = 8;
    backKneeFwd = 1.5;
    frontFootX = 9 - kick;
    frontFootY = 4;
    frontKneeFwd = 3.2;
  } else if (isStumble) {
    const skid = Math.sin(timeSec * 30) * 1.2;
    backFootX = -5.5 + skid;
    backFootY = 10;
    backKneeFwd = 2.4;
    frontFootX = 6.5 - skid;
    frontFootY = 10;
    frontKneeFwd = 3.0;
  } else if (!isIdle) {
    const amp = Math.min(1.15, moveAmp) * runWeight;
    const sBack = Math.sin(phase + Math.PI) * amp;
    const cBack = Math.cos(phase + Math.PI) * amp;
    backFootX = -2 + sBack * 7.8;
    backFootY = 10 - Math.max(0, -cBack) * 3.4;
    backKneeFwd = 2.5 + Math.max(0, sBack) * 1.6;

    const sFront = Math.sin(phase) * amp;
    const cFront = Math.cos(phase) * amp;
    frontFootX = 2 + sFront * 7.8;
    frontFootY = 10 - Math.max(0, -cFront) * 3.4;
    frontKneeFwd = 2.5 + Math.max(0, sFront) * 1.6;
  }

  // Back arm behind torso
  if (role === 'police') {
    const backSwing = isIdle
      ? 0.12 + pulse * 0.35
      : (isStumble ? -0.45 : (slipping ? -0.9 : Math.sin(phase) * (0.68 * moveAmp + pulse * 0.32)));
    drawPoliceArm(c, 3, -12, backSwing, palette.ink);
  } else {
    const kbBounceY = pulse > 0.05 ? -pulse * 2.4 : 0;
    const kbStumbleY = isStumble ? Math.sin(timeSec * 36) * 1.4 : 0;
    c.strokeStyle = palette.ink;
    c.lineWidth = 3.0;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(4, -12);
    c.lineTo(10, -7 + kbBounceY + kbStumbleY);
    c.stroke();
  }

  // Back leg
  drawArticulatedLeg(c, -2, 0, backFootX, backFootY, backKneeFwd, palette.ink);

  // Front leg
  drawArticulatedLeg(c, 2, 0, frontFootX, frontFootY, frontKneeFwd, palette.ink);

  c.lineWidth = 2.1;
  if (role === 'police') {
    roundRectPath(c, -10, -16, 20, 18, 6);
    c.fillStyle = palette.policeBlue;
    c.fill();
    c.stroke();

    c.fillStyle = palette.gold;
    c.fillRect(-9, -4, 18, 3.5);
    c.fillRect(2, -13, 5, 4);

    // Front swinging arm
    const frontSwing = isIdle
      ? -0.14 - pulse * 0.38
      : (isStumble ? 0.5 : (slipping ? 0.85 : Math.sin(phase + Math.PI) * (0.68 * moveAmp + pulse * 0.32)));
    drawPoliceArm(c, -1, -11, frontSwing, palette.ink);

    c.fillStyle = '#FDE68A';
    c.strokeStyle = palette.ink;
    c.lineWidth = 2.1;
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
    const sirenHaloR = 5.5 + pulse * 5.2;
    c.fillStyle = flashBlue
      ? `rgba(56, 189, 248, ${0.28 + pulse * 0.38})`
      : `rgba(239, 68, 68, ${0.26 + pulse * 0.38})`;
    c.beginPath();
    c.arc(-3, -39, sirenHaloR, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = flashBlue ? '#38BDF8' : palette.red;
    c.strokeStyle = palette.ink;
    c.lineWidth = 2.0;
    c.beginPath();
    c.arc(-3, -39, 3.3 + pulse * 0.5, 0, Math.PI * 2);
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

    // Tilted mini-keyboard in front of torso + front hand bound onto keys
    const kbBounceY = pulse > 0.05 ? -pulse * 2.4 : 0;
    const kbStumbleX = isStumble ? Math.sin(timeSec * 36) * 1.4 : 0;
    const kbStumbleY = isStumble ? Math.cos(timeSec * 32) * 1.1 : 0;
    const kx = 8.5 + kbStumbleX;
    const ky = -6.5 + kbBounceY + kbStumbleY;
    const kRot = -0.18 - pulse * 0.14 + (isStumble ? Math.sin(timeSec * 28) * 0.12 : 0);

    c.save();
    c.translate(kx, ky);
    c.rotate(kRot);
    roundRectPath(c, -7, -4, 16, 8, 2);
    c.fillStyle = '#27272A';
    c.fill();
    c.strokeStyle = palette.ink;
    c.lineWidth = 2.0;
    c.stroke();
    c.fillStyle = palette.thiefOrange;
    c.fillRect(-4, -2, 3, 2);
    c.fillStyle = '#F8FAFC';
    c.fillRect(0, -2, 6, 2);
    c.fillRect(-4, 1, 9, 1.8);

    if (pulse > 0.05) {
      c.fillStyle = 'rgba(250, 204, 21, 0.55)';
      c.beginPath();
      c.arc(2.5, -1, 4.2 + pulse * 1.8, 0, Math.PI * 2);
      c.fill();

      c.fillStyle = pulse > 0.5 ? '#FACC15' : '#FF5A1F';
      c.beginPath();
      c.arc(2.5, -1, 2.2, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();

    // Front arm reaching from shoulder onto mini keyboard
    const tapOffset = pulse > 0.05 ? pulse * 1.4 : 0;
    const handX = kx - 1.5;
    const handY = ky - 1.2 + tapOffset;
    c.strokeStyle = palette.ink;
    c.lineWidth = 3.2;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(-1, -11);
    c.lineTo(2.5, -6);
    c.lineTo(handX, handY);
    c.stroke();

    c.fillStyle = '#FDE68A';
    c.strokeStyle = palette.ink;
    c.lineWidth = 1.7;
    c.beginPath();
    c.arc(handX, handY, 2.7, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }
  c.restore();

  if (slipping) {
    for (let i = 0; i < 3; i++) {
      const a = timeSec * 8 + i * ((Math.PI * 2) / 3);
      const sxStar = Math.cos(a) * 16;
      const syStar = -44 + Math.sin(a) * 5;
      c.fillStyle = palette.gold;
      c.strokeStyle = palette.ink;
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(sxStar, syStar, 3.6, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }
    drawTag(c, '滑倒', 0, -58, '#FEF08A', palette.ink, palette.ink);
  } else if (isStumble) {
    for (let d = 0; d < 2; d++) {
      const dropX = -dir * (12 + d * 6);
      const dropY = -31 + d * 5 + Math.abs(Math.sin(timeSec * 18 + d * 1.6)) * 3;
      const dropScale = d === 0 ? 1 : 0.72;
      c.save();
      c.translate(dropX, dropY);
      c.scale(dropScale, dropScale);
      c.fillStyle = '#38BDF8';
      c.strokeStyle = palette.ink;
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(0, -5);
      c.quadraticCurveTo(4, 1, 0, 4);
      c.quadraticCurveTo(-4, 1, 0, -5);
      c.closePath();
      c.fill();
      c.stroke();
      c.restore();
    }
    drawTag(c, panicLevel > 1 ? `慌! x${panicLevel}` : '慌!', 0, -56, '#FEF3C7', '#B91C1C', palette.ink);
  } else if (bubbleText) {
    const bg = fever ? '#FEF08A' : '#FFFFFF';
    const fg = role === 'police' ? palette.policeBlue : '#C2410C';
    const bScale = 1 + pulse * 0.28;
    c.save();
    c.translate(0, -44);
    c.scale(bScale, bScale);
    drawBubble(c, bubbleText, 0, 0, bg, fg, palette.ink);
    c.restore();
  }

  c.restore();
}
