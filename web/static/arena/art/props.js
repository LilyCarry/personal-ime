import { roundRectPath } from './primitives.js';

export function drawBananaPeel(c, x, y, scale, angle, palette) {
  const s = scale || 1;
  c.save();
  c.translate(x, y);
  c.rotate(angle || 0);
  c.scale(s, s);

  c.fillStyle = 'rgba(24,24,27,0.26)';
  c.beginPath();
  c.ellipse(2, 4, 14, 6, 0, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = palette.ink;
  c.lineWidth = 2;
  c.fillStyle = palette.gold;
  c.beginPath();
  c.moveTo(0, -10);
  c.quadraticCurveTo(14, -2, 13, 6);
  c.quadraticCurveTo(4, 2, 0, 3);
  c.quadraticCurveTo(-8, 8, -14, 4);
  c.quadraticCurveTo(-11, -3, -3, -8);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = '#78350F';
  c.fillRect(-2, -13, 4, 5);
  c.strokeRect(-2, -13, 4, 5);
  c.restore();
}

export function drawPropBadgeIcon(c, type, x, y, timeSec, palette) {
  c.save();
  c.translate(x, y);
  c.strokeStyle = palette.ink;
  c.lineWidth = 2;
  if (type === 'banana') {
    drawBananaPeel(c, 0, 2, 1.35, Math.sin(timeSec * 2) * 0.12, palette);
  } else if (type === 'fault') {
    roundRectPath(c, -18, -16, 36, 32, 6);
    c.fillStyle = '#FEE2E2';
    c.fill();
    c.stroke();
    c.fillStyle = palette.red;
    c.font = '800 13px system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('x2', 0, 1);
  } else if (type === 'swap') {
    roundRectPath(c, -22, -15, 18, 28, 5);
    c.fillStyle = '#F3E8FF';
    c.fill();
    c.stroke();
    roundRectPath(c, 4, -15, 18, 28, 5);
    c.fillStyle = '#F3E8FF';
    c.fill();
    c.stroke();
    c.fillStyle = palette.purple;
    c.font = '800 12px system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('A', -13, -1);
    c.fillText('B', 13, -1);
    c.fillText('<>', 0, 1);
  } else if (type === 'blackout') {
    roundRectPath(c, -18, -16, 36, 32, 6);
    c.fillStyle = palette.ink;
    c.fill();
    c.stroke();
    c.fillStyle = '#71717A';
    c.font = '700 11px system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('无刻', 0, 0);
  }
  c.restore();
}

export function cardSvgIcon(iconId) {
  const s = 'stroke="#18181B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"';
  switch (iconId) {
    case 'zone_left':
    case 'zone_right':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="4" y="8" width="12" height="12" rx="2" fill="#4ADE80" ${s}/><rect x="20" y="8" width="12" height="12" rx="2" fill="#FF5A1F" ${s}/><rect x="12" y="18" width="12" height="12" rx="2" fill="#4ADE80" ${s}/></svg>`;
    case 'zone_vowels':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><circle cx="18" cy="18" r="11" fill="#86EFAC" ${s}/><text x="18" y="22" text-anchor="middle" font-size="12" font-weight="800" fill="#18181B">AEI</text></svg>`;
    case 'fuzzy_pinyin':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><circle cx="13" cy="18" r="8" fill="#60A5FA" ${s}/><circle cx="23" cy="18" r="8" fill="#93C5FD" fill-opacity="0.85" ${s}/></svg>`;
    case 'debounce_shield':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><path d="M18 5l11 4v8c0 7-4.5 11.5-11 14-6.5-2.5-11-7-11-14V9l11-4z" fill="#93C5FD" ${s}/><path d="M13 18l3 3 7-7" fill="none" ${s}/></svg>`;
    case 'forgive_vowel':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="5" y="7" width="26" height="22" rx="5" fill="#A7F3D0" ${s}/><path d="M12 18l4 4 8-8" fill="none" ${s}/></svg>`;
    case 'auto_complete':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="4" y="12" width="28" height="12" rx="6" fill="#FFFFFF" ${s}/><rect x="6" y="14" width="18" height="8" rx="4" fill="#4ADE80"/><path d="M25 8l4 10-4 10" fill="none" ${s}/></svg>`;
    case 'banana_peel':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><path d="M18 8c5 7 9 13 13 15-5 2-9 0-13-3-4 4-8 6-13 4 4-4 8-9 13-16z" fill="#FACC15" ${s}/><rect x="16" y="5" width="4" height="4" fill="#78350F" ${s}/></svg>`;
    case 'faulty_key':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="6" y="7" width="24" height="22" rx="5" fill="#FEE2E2" ${s}/><text x="18" y="22" text-anchor="middle" font-size="12" font-weight="900" fill="#EF4444">x2</text></svg>`;
    case 'key_swap':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="4" y="7" width="12" height="14" rx="3" fill="#E9D5FF" ${s}/><rect x="20" y="15" width="12" height="14" rx="3" fill="#C084FC" ${s}/><path d="M18 10h8m0 0l-3-3m3 3l-3 3M18 26h-8m0 0l3-3m-3 3l3 3" fill="none" ${s}/></svg>`;
    case 'dialect_drop':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="5" y="10" width="26" height="18" rx="4" fill="#DDD6FE" ${s}/><path d="M12 19h12M18 14v10" fill="none" ${s}/></svg>`;
    case 'ai_instant_word':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><path d="M20 4L9 20h8l-2 12 12-16h-8l1-12z" fill="#FACC15" ${s}/></svg>`;
    case 'blackout_caps':
      return `<svg viewBox="0 0 36 36" width="32" height="32"><rect x="5" y="7" width="26" height="22" rx="5" fill="#18181B" ${s}/><path d="M12 14h12M14 20h8" stroke="#71717A" stroke-width="2.4" stroke-linecap="round"/><circle cx="27" cy="11" r="3" fill="#FACC15"/></svg>`;
    case 'shared_fever':
    default:
      return `<svg viewBox="0 0 36 36" width="32" height="32"><polygon points="18,4 22,13 32,14 24,21 26,31 18,26 10,31 12,21 4,14 14,13" fill="#FACC15" ${s}/></svg>`;
  }
}
