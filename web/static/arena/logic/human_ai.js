// Biomechanical human typing AI and live lobby bot ecosystem.
// Dependency-free ES module compatible with both browser and Node.js ESM.

const DEFAULT_WORD_BANK = [
  { hanzi: '厚德大道', syllables: ['hou', 'de', 'da', 'dao'] },
  { hanzi: '十分丝滑', syllables: ['shi', 'fen', 'si', 'hua'] },
  { hanzi: '警察抓小偷', syllables: ['jing', 'cha', 'zhua', 'xiao', 'tou'] },
  { hanzi: '非常方便', syllables: ['fei', 'chang', 'fang', 'bian'] },
  { hanzi: '图书馆自习', syllables: ['tu', 'shu', 'guan', 'zi', 'xi'] },
  { hanzi: '早八起不来', syllables: ['zao', 'ba', 'qi', 'bu', 'lai'] },
  { hanzi: '眉湖吹风', syllables: ['mei', 'hu', 'chui', 'feng'] },
  { hanzi: '键盘着火', syllables: ['jian', 'pan', 'zhao', 'huo'] },
  { hanzi: '智能纠错', syllables: ['zhi', 'neng', 'jiu', 'cuo'] },
  { hanzi: '快跑别回头', syllables: ['kuai', 'pao', 'bie', 'hui', 'tou'] }
];

const DIALECT_EXTRA_SYLLABLES = [
  'zhuang',
  'chuang',
  'shuang',
  'qiong',
  'xiong',
  'nuan',
  'luan',
  'guang',
  'kuang',
  'huang'
];

const ZONES = {
  zone_left: { s: ['a', 'd'], d: ['s', 'f'], f: ['d', 'g'], g: ['f', 'h'] },
  zone_right: { h: ['g', 'j'], j: ['h', 'k'], k: ['j', 'l'], l: ['k'] },
  zone_vowels: { e: ['w', 'r'], u: ['y', 'i'], i: ['u', 'o'], o: ['i', 'p'] }
};

const LEFT_HAND_KEYS = new Set([
  'q', 'w', 'e', 'r', 't',
  'a', 's', 'd', 'f', 'g',
  'z', 'x', 'c', 'v', 'b'
]);

const QWERTY_NEIGHBORS = {
  q: ['w', 'a', 's'],
  w: ['q', 'e', 'a', 's', 'd'],
  e: ['w', 'r', 's', 'd', 'f'],
  r: ['e', 't', 'd', 'f', 'g'],
  t: ['r', 'y', 'f', 'g', 'h'],
  y: ['t', 'u', 'g', 'h', 'j'],
  u: ['y', 'i', 'h', 'j', 'k'],
  i: ['u', 'o', 'j', 'k', 'l'],
  o: ['i', 'p', 'k', 'l'],
  p: ['o', 'l'],
  a: ['q', 'w', 's', 'z'],
  s: ['q', 'w', 'e', 'a', 'd', 'z', 'x'],
  d: ['w', 'e', 'r', 's', 'f', 'x', 'c'],
  f: ['e', 'r', 't', 'd', 'g', 'c', 'v'],
  g: ['r', 't', 'y', 'f', 'h', 'v', 'b'],
  h: ['t', 'y', 'u', 'g', 'j', 'b', 'n'],
  j: ['y', 'u', 'i', 'h', 'k', 'n', 'm'],
  k: ['u', 'i', 'o', 'j', 'l', 'm'],
  l: ['i', 'o', 'p', 'k'],
  z: ['a', 's', 'x'],
  x: ['s', 'd', 'z', 'c'],
  c: ['d', 'f', 'x', 'v'],
  v: ['f', 'g', 'c', 'b'],
  b: ['g', 'h', 'v', 'n'],
  n: ['h', 'j', 'b', 'm'],
  m: ['j', 'k', 'n']
};

const SWAP_CANDIDATES = [
  ['e', 'r'],
  ['d', 'f'],
  ['j', 'k'],
  ['u', 'i'],
  ['s', 'd']
];

const FAULTY_KEY_POOL = ['e', 'i', 'n', 'g', 'a', 'o'];

const ARCHETYPE_PRESETS = {
  '稳健': {
    baseIkiMs: 196,
    ikiSigma: 0.19,
    baseTypoRate: 0.034,
    reactionDelayMs: [340, 520],
    wordPauseMs: [190, 290],
    syllablePauseMs: [45, 80],
    mistakePauseMs: [145, 220],
    activeDelayMs: [400, 750],
    burstiness: 0.35,
    aggression: 0.62
  },
  '爆发': {
    baseIkiMs: 184,
    ikiSigma: 0.28,
    baseTypoRate: 0.06,
    reactionDelayMs: [350, 580],
    wordPauseMs: [185, 310],
    syllablePauseMs: [42, 88],
    mistakePauseMs: [150, 240],
    activeDelayMs: [370, 740],
    burstiness: 0.82,
    aggression: 0.78
  },
  '手速王': {
    baseIkiMs: 170,
    ikiSigma: 0.22,
    baseTypoRate: 0.044,
    reactionDelayMs: [320, 480],
    wordPauseMs: [180, 260],
    syllablePauseMs: [40, 74],
    mistakePauseMs: [140, 210],
    activeDelayMs: [350, 640],
    burstiness: 0.56,
    aggression: 0.82
  },
  '整活怪': {
    baseIkiMs: 204,
    ikiSigma: 0.3,
    baseTypoRate: 0.076,
    reactionDelayMs: [380, 660],
    wordPauseMs: [200, 350],
    syllablePauseMs: [48, 98],
    mistakePauseMs: [165, 275],
    activeDelayMs: [360, 820],
    burstiness: 0.76,
    aggression: 0.9
  }
};

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function randRange(rng, lo, hi) {
  return lo + rng() * (hi - lo);
}

function sampleRangeOrNum(rng, val, fallbackLo, fallbackHi) {
  if (Array.isArray(val) && val.length >= 2) {
    return randRange(rng, val[0], val[1]);
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val;
  }
  return randRange(rng, fallbackLo, fallbackHi);
}

function sampleNormal(rng) {
  let u1 = rng();
  let u2 = rng();
  if (u1 < 1e-9) u1 = 1e-9;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function sampleLogNormal(rng, medianMs, sigma) {
  const z = sampleNormal(rng);
  const raw = medianMs * Math.exp(sigma * z);
  return clamp(raw, medianMs * 0.48, medianMs * 2.35);
}

function normalizeSlots(slots) {
  const rawPassives = Array.isArray(slots?.passives) ? slots.passives : [];
  const passives = [0, 1, 2, 3].map((idx) => {
    const item = rawPassives[idx];
    if (!item) return null;
    if (typeof item === 'string') return { id: item, lv: 1 };
    if (typeof item.id === 'string') return { id: item.id, lv: Math.max(1, item.lv || 1) };
    return null;
  });
  let active = null;
  if (slots?.active) {
    if (typeof slots.active === 'string') active = { id: slots.active, lv: 1 };
    else if (typeof slots.active.id === 'string') active = { id: slots.active.id, lv: Math.max(1, slots.active.lv || 1) };
  }
  return { passives, active };
}

function resolvePersona(personaInput) {
  if (typeof personaInput === 'string') {
    const preset = ARCHETYPE_PRESETS[personaInput] || ARCHETYPE_PRESETS['稳健'];
    return { archetype: personaInput, ...preset };
  }
  const p = personaInput || {};
  const preset = ARCHETYPE_PRESETS[p.archetype] || ARCHETYPE_PRESETS['稳健'];
  return {
    archetype: p.archetype || '稳健',
    baseIkiMs: p.baseIkiMs ?? preset.baseIkiMs,
    ikiSigma: p.ikiSigma ?? preset.ikiSigma,
    baseTypoRate: clamp(p.baseTypoRate ?? preset.baseTypoRate, 0.03, 0.09),
    reactionDelayMs: p.reactionDelayMs ?? preset.reactionDelayMs,
    wordPauseMs: p.wordPauseMs ?? preset.wordPauseMs,
    syllablePauseMs: p.syllablePauseMs ?? preset.syllablePauseMs,
    mistakePauseMs: p.mistakePauseMs ?? preset.mistakePauseMs,
    activeDelayMs: p.activeDelayMs ?? preset.activeDelayMs,
    burstiness: p.burstiness ?? preset.burstiness,
    aggression: p.aggression ?? preset.aggression
  };
}

/**
 * Creates a biomechanical human-like pinyin typing agent for 20s 1v1 matches.
 */
export function createHumanTypingAgent({
  persona,
  role = 'police',
  wordBank,
  cardsById = {},
  slots,
  startTimeMs = 0,
  rng = Math.random
} = {}) {
  const bank = Array.isArray(wordBank) && wordBank.length > 0 ? wordBank : DEFAULT_WORD_BANK;
  const cfg = resolvePersona(persona);
  const normSlots = normalizeSlots(slots);

  const maxCharge = 6;
  const baseStepS = 0.0125;
  const feverStepS = 0.0155;
  const wavePhase = rng() * Math.PI * 2;

  function getPassiveLv(cardId) {
    const found = normSlots.passives.find((s) => s && s.id === cardId);
    return found ? found.lv : 0;
  }

  function computePassiveSpeedMultiplier() {
    let bonus = 0;
    for (const s of normSlots.passives) {
      if (!s) continue;
      const card = cardsById[s.id];
      const lvCfg = card?.levels?.[String(s.lv)];
      const sb = typeof lvCfg?.speed_bonus === 'number' ? lvCfg.speed_bonus : 0.05 * s.lv;
      bonus += sb;
    }
    // Respect rules.json speed_multiplier_cap = 1.6 while keeping 20s pace balanced.
    return Math.min(1.6, 1 + bonus * 0.55);
  }

  const passiveSpeedMul = computePassiveSpeedMultiplier();
  const debounceLv = getPassiveLv('debounce_shield');
  const initialShieldCharges = debounceLv > 0
    ? (cardsById.debounce_shield?.levels?.[String(debounceLv)]?.miss_shield_charges ?? debounceLv)
    : 0;

  const state = {
    internalNowMs: startTimeMs,
    wordIdx: Math.floor(rng() * bank.length),
    syllables: [],
    curS: 0,
    curC: 0,
    prevKey: '',
    combo: 0,
    hits: 0,
    misses: 0,
    charge: 0,
    shieldCharges: initialShieldCharges,
    lastKeyBubble: '',
    nextActionAt: startTimeMs + sampleRangeOrNum(rng, cfg.reactionDelayMs, 320, 680),
    pendingRecovery: false,
    autoCompleteAt: 0,
    autoTriggeredWordIdx: -1,
    activeDecisionAt: 0,
    // Debuffs and active states
    slippingUntil: 0,
    blackoutUntil: 0,
    swapUntil: 0,
    swapPair: null,
    faultyUntil: 0,
    faultyKey: '',
    faultyTapPending: false,
    feverUntil: 0,
    feverReactionUntil: 0,
    feverIsCaster: false,
    dialectSlowUntil: 0
  };

  function loadWord(idx) {
    const entry = bank[idx % bank.length];
    state.syllables = entry.syllables.slice();
    state.curS = 0;
    state.curC = 0;
    state.autoCompleteAt = 0;
    state.faultyTapPending = false;
  }

  loadWord(state.wordIdx);

  function getTargetAndNext() {
    const curSyl = state.syllables[state.curS] || '';
    const target = curSyl[state.curC] || '';
    let next = '';
    if (state.curC + 1 < curSyl.length) {
      next = curSyl[state.curC + 1];
    } else if (state.curS + 1 < state.syllables.length) {
      next = state.syllables[state.curS + 1][0] || '';
    }
    return { curSyl, target, next };
  }

  function getUnlockedNeighborSet(targetKey) {
    const set = new Set();
    ['zone_left', 'zone_right', 'zone_vowels'].forEach((zid) => {
      if (getPassiveLv(zid) > 0 && ZONES[zid] && ZONES[zid][targetKey]) {
        ZONES[zid][targetKey].forEach((k) => set.add(k));
      }
    });
    return set;
  }

  function computeBiomechIkiMs(targetKey, nowMs, context, isWordStart, isSylStart) {
    const trackMeters = context.trackMeters || 80;
    const policeS = context.policeS ?? 0.1;
    const thiefS = context.thiefS ?? 0.225;
    const remainSec = context.remainSec ?? 20;
    const gapMeters = Math.abs((thiefS - policeS) * trackMeters);
    const elapsedSec = Math.max(0, (nowMs - startTimeMs) / 1000);

    // Base log-normal IKI scaled by passive speed bonuses.
    let median = cfg.baseIkiMs / Math.pow(passiveSpeedMul, 0.72);

    // QWERTY hand-alternation bonus (~18% faster) vs same-hand / same-key penalty (~20% slower).
    if (state.prevKey && targetKey) {
      if (targetKey === state.prevKey) {
        median *= 1.22;
      } else {
        const prevLeft = LEFT_HAND_KEYS.has(state.prevKey);
        const curLeft = LEFT_HAND_KEYS.has(targetKey);
        median *= (prevLeft !== curLeft) ? 0.82 : 1.20;
      }
    }

    // Emotional pressure dynamics: adrenaline speed-up when gap < 4m or remainSec < 5s.
    const underPressure = gapMeters < 4 || remainSec < 5;
    if (underPressure) {
      median *= 0.87;
    }

    // Subtle burst / fatigue waves over the 20s match.
    const burstWave = Math.sin(elapsedSec * 1.15 + wavePhase) * 0.08 * cfg.burstiness
      + Math.sin(elapsedSec * 0.45 + wavePhase * 0.5) * 0.05;
    const lateFatigue = (!underPressure && elapsedSec > 13.5) ? (elapsedSec - 13.5) * 0.012 : 0;
    median *= clamp(1 - burstWave + lateFatigue, 0.82, 1.24);

    // Debuff slowdowns.
    if (nowMs < state.blackoutUntil) median *= 1.42;
    if (nowMs < state.swapUntil) median *= 1.26;
    if (nowMs < state.slippingUntil) median *= 1.55;
    if (nowMs < state.dialectSlowUntil) median *= 1.24;

    let iki = sampleLogNormal(rng, median, cfg.ikiSigma);

    if (isWordStart) {
      iki += sampleRangeOrNum(rng, cfg.wordPauseMs, 180, 360);
    } else if (isSylStart) {
      iki += sampleRangeOrNum(rng, cfg.syllablePauseMs, 40, 100);
    }

    return clamp(iki, 65, 950);
  }

  function advanceCursor(nowMs) {
    const curSyl = state.syllables[state.curS] || '';
    let wordCompleted = false;
    state.curC += 1;
    if (state.curC >= curSyl.length) {
      state.curS += 1;
      state.curC = 0;
    }
    if (state.curS >= state.syllables.length) {
      state.wordIdx += 1;
      loadWord(state.wordIdx);
      wordCompleted = true;
    } else {
      const autoLv = getPassiveLv('auto_complete');
      const nextSyl = state.syllables[state.curS] || '';
      if (autoLv > 0 && state.autoTriggeredWordIdx !== state.wordIdx && nextSyl.length >= 3) {
        const autoCfg = cardsById.auto_complete?.levels?.[String(autoLv)];
        const ratio = autoCfg?.trigger_ratio ?? 0.6;
        const completeMs = autoCfg?.complete_ms ?? 650;
        if (state.curC / nextSyl.length >= ratio) {
          state.autoTriggeredWordIdx = state.wordIdx;
          state.autoCompleteAt = nowMs + completeMs;
        }
      }
    }
    return wordCompleted;
  }

  function computeEffectiveTypoRate(nowMs, context) {
    const trackMeters = context.trackMeters || 80;
    const gapMeters = Math.abs(((context.thiefS ?? 0.225) - (context.policeS ?? 0.1)) * trackMeters);
    const remainSec = context.remainSec ?? 20;

    let rate = cfg.baseTypoRate;
    if (gapMeters < 4 || remainSec < 5) {
      rate += 0.025;
    }
    if (nowMs < state.blackoutUntil) {
      rate += 0.18;
    }
    if (nowMs < state.slippingUntil) {
      rate += 0.08;
    }
    return clamp(rate, 0.02, 0.45);
  }

  function pickFatFingerNeighbor(target) {
    const list = QWERTY_NEIGHBORS[target];
    if (!list || list.length === 0) return target;
    return list[Math.floor(rng() * list.length)];
  }

  function tryTacticalActiveCard(nowMs, context, events) {
    const activeSlot = normSlots.active;
    if (!activeSlot || state.charge < maxCharge) {
      state.activeDecisionAt = 0;
      return null;
    }

    if (state.activeDecisionAt === 0) {
      state.activeDecisionAt = nowMs + sampleRangeOrNum(rng, cfg.activeDelayMs, 350, 900);
      return null;
    }

    if (nowMs < state.activeDecisionAt) {
      return null;
    }

    const cardId = activeSlot.id;
    const trackMeters = context.trackMeters || 80;
    const policeS = context.policeS ?? 0.1;
    const thiefS = context.thiefS ?? 0.225;
    const gapMeters = (thiefS - policeS) * trackMeters;
    const absGapMeters = Math.abs(gapMeters);
    const remainSec = context.remainSec ?? 20;
    const elapsedSec = Math.max(0, (nowMs - startTimeMs) / 1000);
    const isTrailing = role === 'police' ? gapMeters > 3.5 : gapMeters < 7.5;

    let shouldFire = remainSec < 3.5;
    if (!shouldFire) {
      if (cardId === 'ai_instant_word') {
        shouldFire = state.syllables.length >= 4 || remainSec < 6.5;
      } else if (cardId === 'shared_fever') {
        shouldFire = isTrailing || remainSec < 8;
      } else {
        // chaos / interference cards: banana_peel, blackout_caps, key_swap, faulty_key, dialect_drop
        shouldFire = absGapMeters < 8 || elapsedSec >= (9 - cfg.aggression * 3) || remainSec < 9;
      }
    }

    if (!shouldFire) return null;

    state.charge = 0;
    state.activeDecisionAt = 0;

    let instantAdvanceS = 0;
    if (cardId === 'ai_instant_word') {
      const dashMeters = cardsById.ai_instant_word?.levels?.['1']?.dash_meters ?? 2.4;
      instantAdvanceS = Math.max(0.045, dashMeters / trackMeters);
      state.wordIdx += 1;
      loadWord(state.wordIdx);
    } else if (cardId === 'shared_fever') {
      const durMs = (cardsById.shared_fever?.levels?.['1']?.duration_sec ?? 4.0) * 1000;
      state.feverUntil = Math.max(state.feverUntil, nowMs + durMs);
      state.feverReactionUntil = nowMs;
      state.feverIsCaster = true;
    }

    const fired = {
      cardId,
      casterRole: role,
      atMs: nowMs,
      instantAdvanceS
    };
    events.push({ type: 'active_card', cardId, casterRole: role, atMs: nowMs });
    return fired;
  }

  function stepOneKeystroke(nowMs, context, events) {
    const isFever = nowMs < state.feverUntil;
    const isSlipping = nowMs < state.slippingUntil;
    const slipPenalty = isSlipping
      ? 1 - (cardsById.banana_peel?.levels?.['1']?.speed_penalty_pct ?? 65) / 100
      : 1;

    // Fever reaction delay (400ms shock before mashing).
    if (isFever && nowMs < state.feverReactionUntil) {
      state.nextActionAt = state.feverReactionUntil + randRange(rng, 40, 80);
      return 0;
    }

    // Frantic mashing during shared_fever.
    if (isFever) {
      const { target } = getTargetAndNext();
      const mashPool = QWERTY_NEIGHBORS[target] || ['a', 's', 'd', 'f', 'j', 'k'];
      const pressed = rng() < 0.45 ? target : mashPool[Math.floor(rng() * mashPool.length)];
      const bubble = (pressed || 'f').toUpperCase();
      state.lastKeyBubble = bubble;
      state.prevKey = pressed || state.prevKey;
      state.hits += 1;
      state.combo += 1;
      state.charge = Math.min(maxCharge, state.charge + 1);

      const pushBonus = state.feverIsCaster
        ? (1 + (cardsById.shared_fever?.levels?.['1']?.caster_push_bonus ?? 0.25))
        : 1;
      const stepDelta = feverStepS * pushBonus * slipPenalty;
      const wordDone = advanceCursor(nowMs);
      events.push({ type: 'hit', key: bubble, fever: true, atMs: nowMs, deltaS: stepDelta });
      if (wordDone) events.push({ type: 'word_complete', atMs: nowMs });

      state.nextActionAt = nowMs + randRange(rng, 95, 145);
      return stepDelta;
    }

    const { curSyl, target, next } = getTargetAndNext();
    if (!target) {
      state.wordIdx += 1;
      loadWord(state.wordIdx);
      state.nextActionAt = nowMs + sampleRangeOrNum(rng, cfg.wordPauseMs, 180, 360);
      return 0;
    }

    // Handle faulty_key double-tap requirement unless debounce_shield is equipped.
    const hasDebounce = getPassiveLv('debounce_shield') > 0;
    if (!hasDebounce && nowMs < state.faultyUntil && target === state.faultyKey) {
      if (!state.faultyTapPending) {
        state.faultyTapPending = true;
        const bubble = target.toUpperCase();
        state.lastKeyBubble = bubble;
        events.push({ type: 'faulty_tap', key: bubble, atMs: nowMs });
        state.nextActionAt = nowMs + randRange(rng, 95, 145);
        return 0;
      }
      state.faultyTapPending = false;
    }

    // Check key_swap confusion on swapped keys.
    const isSwap = nowMs < state.swapUntil && Array.isArray(state.swapPair);
    let swapMisfire = false;
    if (isSwap && (target === state.swapPair[0] || target === state.swapPair[1])) {
      swapMisfire = rng() < 0.36;
    }

    const typoRate = computeEffectiveTypoRate(nowMs, context);
    const didFatFinger = !state.pendingRecovery && (swapMisfire || rng() < typoRate);

    let pressedKey = target;
    let skipStep = false;
    let fuzzyStep = false;

    if (didFatFinger) {
      if (swapMisfire) {
        pressedKey = target === state.swapPair[0] ? state.swapPair[1] : state.swapPair[0];
      } else {
        pressedKey = pickFatFingerNeighbor(target);
      }
    } else {
      state.pendingRecovery = false;
      // Passive: forgive_vowel shortcut to next syllable initial.
      const forgiveLv = getPassiveLv('forgive_vowel');
      if (forgiveLv > 0 && state.curC >= 1 && state.curS + 1 < state.syllables.length) {
        const nextIni = state.syllables[state.curS + 1][0];
        if (nextIni && rng() < 0.4 + 0.14 * forgiveLv) {
          pressedKey = nextIni;
          skipStep = true;
        }
      }
      // Passive: fuzzy_pinyin skips silent/ambiguous h or g.
      const fuzzyLv = getPassiveLv('fuzzy_pinyin');
      if (!skipStep && fuzzyLv > 0 && (target === 'h' || target === 'g')) {
        const nextCh = curSyl[state.curC + 1] || '';
        if (nextCh && rng() < 0.5 + 0.12 * fuzzyLv) {
          pressedKey = nextCh;
          fuzzyStep = true;
        }
      }
    }

    const neighbors = getUnlockedNeighborSet(target);
    const isHit = pressedKey === target || neighbors.has(pressedKey) || skipStep || fuzzyStep;
    const bubble = pressedKey.toUpperCase();
    state.lastKeyBubble = bubble;
    state.prevKey = pressedKey;

    if (isHit) {
      state.hits += 1;
      state.combo += 1;
      state.charge = Math.min(maxCharge, state.charge + 1);
      const stepDelta = baseStepS * slipPenalty;

      let wordDone = false;
      if (skipStep) {
        state.curS += 1;
        state.curC = 1;
        if (state.curS >= state.syllables.length || state.curC >= (state.syllables[state.curS] || '').length) {
          wordDone = advanceCursor(nowMs);
        }
      } else if (fuzzyStep) {
        wordDone = advanceCursor(nowMs) || wordDone;
        if (!wordDone) wordDone = advanceCursor(nowMs);
      } else {
        wordDone = advanceCursor(nowMs);
      }

      events.push({
        type: 'hit',
        key: bubble,
        neighborSaved: neighbors.has(pressedKey) && pressedKey !== target,
        shortcut: skipStep || fuzzyStep,
        atMs: nowMs,
        deltaS: stepDelta
      });
      if (wordDone) events.push({ type: 'word_complete', atMs: nowMs });

      const isWordStart = state.curS === 0 && state.curC === 0;
      const isSylStart = !isWordStart && state.curC === 0;
      const nextTarget = getTargetAndNext().target || next || pressedKey;
      state.nextActionAt = nowMs + computeBiomechIkiMs(nextTarget, nowMs, context, isWordStart, isSylStart);
      return stepDelta;
    }

    // Typo path: check debounce_shield first.
    if (state.shieldCharges > 0) {
      state.shieldCharges -= 1;
      state.hits += 1;
      state.combo += 1;
      state.charge = Math.min(maxCharge, state.charge + 1);
      const stepDelta = baseStepS * slipPenalty;
      const wordDone = advanceCursor(nowMs);
      events.push({ type: 'shield', key: bubble, target: target.toUpperCase(), atMs: nowMs, deltaS: stepDelta });
      if (wordDone) events.push({ type: 'word_complete', atMs: nowMs });

      const nextTarget = getTargetAndNext().target || target;
      state.nextActionAt = nowMs + computeBiomechIkiMs(nextTarget, nowMs, context, false, false);
      return stepDelta;
    }

    // Real human mistake + realization/recovery hesitation (140-280ms).
    state.misses += 1;
    state.combo = 0;
    state.pendingRecovery = true;
    events.push({ type: 'typo', key: bubble, expected: target.toUpperCase(), atMs: nowMs });
    state.nextActionAt = nowMs + sampleRangeOrNum(rng, cfg.mistakePauseMs, 140, 280);
    return 0;
  }

  function receiveDebuff(cardId, nowMs = state.internalNowMs, durationMs) {
    if (cardId === 'blackout_caps') {
      const dur = durationMs ?? (cardsById.blackout_caps?.levels?.['1']?.duration_sec ?? 3.5) * 1000;
      state.blackoutUntil = Math.max(state.blackoutUntil, nowMs + dur);
      state.nextActionAt = Math.max(state.nextActionAt, nowMs + randRange(rng, 280, 480));
    } else if (cardId === 'key_swap') {
      const dur = durationMs ?? (cardsById.key_swap?.levels?.['1']?.duration_sec ?? 4.0) * 1000;
      state.swapUntil = Math.max(state.swapUntil, nowMs + dur);
      state.swapPair = SWAP_CANDIDATES[Math.floor(rng() * SWAP_CANDIDATES.length)];
      state.nextActionAt = Math.max(state.nextActionAt, nowMs + randRange(rng, 240, 400));
    } else if (cardId === 'banana_peel') {
      const dur = durationMs ?? (cardsById.banana_peel?.levels?.['1']?.slip_sec ?? 1.2) * 1000;
      state.slippingUntil = Math.max(state.slippingUntil, nowMs + dur);
      state.nextActionAt = Math.max(state.nextActionAt, nowMs + randRange(rng, 220, 380));
    } else if (cardId === 'faulty_key') {
      const dur = durationMs ?? (cardsById.faulty_key?.levels?.['1']?.duration_sec ?? 4.0) * 1000;
      state.faultyUntil = Math.max(state.faultyUntil, nowMs + dur);
      state.faultyKey = FAULTY_KEY_POOL[Math.floor(rng() * FAULTY_KEY_POOL.length)];
      state.faultyTapPending = false;
    } else if (cardId === 'shared_fever') {
      const dur = durationMs ?? (cardsById.shared_fever?.levels?.['1']?.duration_sec ?? 4.0) * 1000;
      const headStartMs = (cardsById.shared_fever?.levels?.['1']?.head_start_sec ?? 0.4) * 1000;
      state.feverIsCaster = false;
      state.feverReactionUntil = nowMs + headStartMs;
      state.feverUntil = Math.max(state.feverUntil, nowMs + dur);
      state.nextActionAt = Math.max(state.nextActionAt, state.feverReactionUntil);
    } else if (cardId === 'dialect_drop') {
      const extraCount = cardsById.dialect_drop?.levels?.['1']?.extra_syllables ?? 2;
      for (let i = 0; i < extraCount; i++) {
        const extra = DIALECT_EXTRA_SYLLABLES[Math.floor(rng() * DIALECT_EXTRA_SYLLABLES.length)];
        state.syllables.push(extra);
      }
      const dur = durationMs ?? 3500;
      state.dialectSlowUntil = Math.max(state.dialectSlowUntil, nowMs + dur);
      state.nextActionAt = Math.max(state.nextActionAt, nowMs + randRange(rng, 200, 340));
    }
  }

  function step(nowMs, dt = 0.016, context = {}) {
    const resolvedNow = typeof nowMs === 'number' && Number.isFinite(nowMs)
      ? nowMs
      : state.internalNowMs + Math.max(0, dt) * 1000;
    state.internalNowMs = resolvedNow;

    const events = [];
    let advanceS = 0;
    let activeCardFired = null;

    if (resolvedNow >= startTimeMs) {
      // Check auto_complete completion.
      if (state.autoCompleteAt > 0 && resolvedNow >= state.autoCompleteAt) {
        state.autoCompleteAt = 0;
        const autoAdvance = 0.022;
        advanceS += autoAdvance;
        state.wordIdx += 1;
        loadWord(state.wordIdx);
        events.push({ type: 'auto_complete', atMs: resolvedNow, deltaS: autoAdvance });
        state.nextActionAt = Math.max(state.nextActionAt, resolvedNow + sampleRangeOrNum(rng, cfg.wordPauseMs, 180, 320));
      }

      // Process scheduled keystrokes up to resolvedNow (bounded to guard large dt spikes).
      let guard = 0;
      while (resolvedNow >= state.nextActionAt && guard < 12) {
        const tickAt = state.nextActionAt;
        advanceS += stepOneKeystroke(tickAt, context, events);
        guard += 1;
      }

      // Check tactical active card activation.
      const fired = tryTacticalActiveCard(resolvedNow, context, events);
      if (fired) {
        activeCardFired = fired;
        if (fired.instantAdvanceS > 0) {
          advanceS += fired.instantAdvanceS;
        }
      }
    }

    return {
      events,
      keyBubble: state.lastKeyBubble,
      slipping: resolvedNow < state.slippingUntil,
      feverActive: resolvedNow < state.feverUntil && resolvedNow >= state.feverReactionUntil,
      blackoutActive: resolvedNow < state.blackoutUntil,
      swapActive: resolvedNow < state.swapUntil,
      advanceS,
      activeCardFired
    };
  }

  function getStats() {
    const total = Math.max(1, state.hits + state.misses);
    return {
      hits: state.hits,
      misses: state.misses,
      combo: state.combo,
      accuracy: state.hits / total,
      charge: state.charge,
      maxCharge
    };
  }

  return {
    step,
    receiveDebuff,
    getStats
  };
}

const BOT_ROSTER_TEMPLATES = [
  {
    id: 'hydrogen',
    name: 'Hydrogen',
    isFeaturedBot: true,
    archetype: '手速王',
    wins: 7,
    losses: 2,
    streak: 3,
    slots: {
      passives: [{ id: 'forgive_vowel', lv: 2 }, { id: 'zone_vowels', lv: 1 }, { id: 'auto_complete', lv: 1 }, null],
      active: { id: 'ai_instant_word', lv: 1 }
    }
  },
  {
    id: 'bot_lin',
    name: '林子涵',
    isFeaturedBot: false,
    archetype: '稳健',
    wins: 8,
    losses: 3,
    streak: 4,
    slots: {
      passives: [{ id: 'zone_left', lv: 2 }, { id: 'fuzzy_pinyin', lv: 2 }, { id: 'debounce_shield', lv: 1 }, null],
      active: { id: 'blackout_caps', lv: 1 }
    }
  },
  {
    id: 'bot_chen',
    name: '陈思远',
    isFeaturedBot: false,
    archetype: '爆发',
    wins: 5,
    losses: 2,
    streak: 2,
    slots: {
      passives: [{ id: 'forgive_vowel', lv: 1 }, { id: 'zone_right', lv: 2 }, null, null],
      active: { id: 'shared_fever', lv: 1 }
    }
  },
  {
    id: 'bot_wang',
    name: '王嘉豪',
    isFeaturedBot: false,
    archetype: '手速王',
    wins: 6,
    losses: 4,
    streak: 2,
    slots: {
      passives: [{ id: 'auto_complete', lv: 2 }, { id: 'zone_vowels', lv: 1 }, null, null],
      active: { id: 'key_swap', lv: 1 }
    }
  },
  {
    id: 'bot_zhao',
    name: '赵雨桐',
    isFeaturedBot: false,
    archetype: '稳健',
    wins: 4,
    losses: 3,
    streak: 1,
    slots: {
      passives: [{ id: 'zone_left', lv: 1 }, { id: 'debounce_shield', lv: 2 }, null, null],
      active: { id: 'banana_peel', lv: 1 }
    }
  },
  {
    id: 'bot_zhou',
    name: '周明轩',
    isFeaturedBot: false,
    archetype: '整活怪',
    wins: 4,
    losses: 4,
    streak: 1,
    slots: {
      passives: [{ id: 'fuzzy_pinyin', lv: 1 }, { id: 'zone_right', lv: 1 }, null, null],
      active: { id: 'banana_peel', lv: 1 }
    }
  },
  {
    id: 'bot_li',
    name: '李想',
    isFeaturedBot: false,
    archetype: '爆发',
    wins: 3,
    losses: 3,
    streak: 1,
    slots: {
      passives: [{ id: 'forgive_vowel', lv: 1 }, null, null, null],
      active: { id: 'faulty_key', lv: 1 }
    }
  },
  {
    id: 'bot_wu',
    name: '吴浩然',
    isFeaturedBot: false,
    archetype: '整活怪',
    wins: 2,
    losses: 4,
    streak: 0,
    slots: {
      passives: [{ id: 'zone_vowels', lv: 1 }, null, null, null],
      active: { id: 'dialect_drop', lv: 1 }
    }
  }
];

function cloneSlots(slots) {
  return {
    passives: (slots?.passives || [null, null, null, null]).map((s) => (s ? { id: s.id, lv: s.lv } : null)),
    active: slots?.active ? { id: slots.active.id, lv: slots.active.lv } : null
  };
}

/**
 * Manages classroom bots (including featured bot Hydrogen), live simulated rooms,
 * dynamic drafting/idle transitions, and sorted leaderboard rankings.
 */
export function createLobbyBotEcosystem({
  wordBank,
  cardsById = {},
  rng = Math.random
} = {}) {
  const bank = Array.isArray(wordBank) && wordBank.length > 0 ? wordBank : DEFAULT_WORD_BANK;
  const trackMeters = 80;
  const roundDurationSec = 20;
  const targetLiveRooms = 2;

  let internalNowMs = 0;
  let roomSeq = 1;

  const bots = BOT_ROSTER_TEMPLATES.map((tpl) => ({
    id: tpl.id,
    rank: 1,
    name: tpl.name,
    isFeaturedBot: tpl.isFeaturedBot,
    streak: tpl.streak,
    wins: tpl.wins,
    losses: tpl.losses,
    status: 'idle',
    roomId: null,
    idleUntilMs: 0,
    slots: cloneSlots(tpl.slots),
    persona: resolvePersona(tpl.archetype)
  }));

  const botById = Object.fromEntries(bots.map((b) => [b.id, b]));
  const rooms = new Map();

  function recomputeRanks() {
    const sorted = bots.slice().sort((a, b) => {
      if (b.streak !== a.streak) return b.streak - a.streak;
      if (b.wins !== a.wins) return b.wins - a.wins;
      const diffA = a.wins - a.losses;
      const diffB = b.wins - b.losses;
      if (diffB !== diffA) return diffB - diffA;
      if (a.isFeaturedBot !== b.isFeaturedBot) return a.isFeaturedBot ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
    sorted.forEach((b, idx) => {
      b.rank = idx + 1;
    });
  }

  function formatOppSummary(bot) {
    if (!bot) return null;
    return {
      id: bot.id,
      rank: bot.rank,
      name: bot.name,
      isFeaturedBot: bot.isFeaturedBot,
      streak: bot.streak
    };
  }

  function formatBotEntry(bot) {
    let roomOpp = null;
    if (bot.roomId && rooms.has(bot.roomId)) {
      const room = rooms.get(bot.roomId);
      const oppBot = room.policeId === bot.id ? botById[room.thiefId] : botById[room.policeId];
      roomOpp = formatOppSummary(oppBot);
    }
    return {
      id: bot.id,
      rank: bot.rank,
      name: bot.name,
      isFeaturedBot: bot.isFeaturedBot,
      streak: bot.streak,
      wins: bot.wins,
      losses: bot.losses,
      status: bot.status,
      roomId: bot.roomId,
      roomOpp,
      slots: cloneSlots(bot.slots),
      persona: { ...bot.persona }
    };
  }

  function createRoom(policeBot, thiefBot, nowMs, preProgressSec = 0) {
    const roomId = `room_${roomSeq++}`;
    const startMs = nowMs - preProgressSec * 1000;

    const policeAgent = createHumanTypingAgent({
      persona: policeBot.persona,
      role: 'police',
      wordBank: bank,
      cardsById,
      slots: policeBot.slots,
      startTimeMs: startMs,
      rng
    });
    const thiefAgent = createHumanTypingAgent({
      persona: thiefBot.persona,
      role: 'thief',
      wordBank: bank,
      cardsById,
      slots: thiefBot.slots,
      startTimeMs: startMs,
      rng
    });

    policeBot.status = 'live';
    policeBot.roomId = roomId;
    thiefBot.status = 'live';
    thiefBot.roomId = roomId;

    const room = {
      id: roomId,
      policeId: policeBot.id,
      thiefId: thiefBot.id,
      policeAgent,
      thiefAgent,
      policeS: 0.1,
      thiefS: 0.225,
      remainSec: roundDurationSec,
      policeKey: 'F',
      thiefKey: 'J',
      bananaS: null,
      bananaUntil: 0,
      thiefSlipping: false,
      fxMode: 'normal',
      phase: 'live',
      winner: null,
      draftEndAt: 0
    };

    rooms.set(roomId, room);

    // Fast-forward slightly if initialized mid-match so lobby live rooms feel active immediately.
    if (preProgressSec > 0) {
      const steps = Math.floor(preProgressSec / 0.1);
      for (let i = 1; i <= steps; i++) {
        stepRoom(room, startMs + i * 100, 0.1);
        if (room.phase !== 'live') break;
      }
    }
    return room;
  }

  function applyCardUpgradeForBot(bot) {
    const allCards = Object.values(cardsById);
    if (allCards.length === 0) return;
    const passives = allCards.filter((c) => c.slot_type === 'passive');
    if (passives.length === 0) return;

    const pick = passives[Math.floor(rng() * passives.length)];
    const ownedIdx = bot.slots.passives.findIndex((s) => s && s.id === pick.id);
    if (ownedIdx >= 0) {
      if (bot.slots.passives[ownedIdx].lv < 3) {
        bot.slots.passives[ownedIdx].lv += 1;
      }
      return;
    }
    const emptyIdx = bot.slots.passives.findIndex((s) => s === null);
    if (emptyIdx >= 0) {
      bot.slots.passives[emptyIdx] = { id: pick.id, lv: 1 };
    }
  }

  function stepRoom(room, nowMs, dt) {
    if (room.phase === 'drafting') {
      if (nowMs >= room.draftEndAt) {
        const pBot = botById[room.policeId];
        const tBot = botById[room.thiefId];
        if (pBot) {
          pBot.status = 'idle';
          pBot.roomId = null;
          pBot.idleUntilMs = nowMs + randRange(rng, 1400, 2800);
        }
        if (tBot) {
          tBot.status = 'idle';
          tBot.roomId = null;
          tBot.idleUntilMs = nowMs + randRange(rng, 1400, 2800);
        }
        rooms.delete(room.id);
      }
      return;
    }

    if (room.phase !== 'live') return;

    room.remainSec = Math.max(0, room.remainSec - dt);
    const ctx = {
      policeS: room.policeS,
      thiefS: room.thiefS,
      remainSec: room.remainSec,
      trackMeters
    };

    const pOut = room.policeAgent.step(nowMs, dt, ctx);
    const tOut = room.thiefAgent.step(nowMs, dt, ctx);

    room.policeS = clamp(room.policeS + pOut.advanceS, 0, 0.95);
    room.thiefS = clamp(room.thiefS + tOut.advanceS, 0, 0.95);
    if (pOut.keyBubble) room.policeKey = pOut.keyBubble;
    if (tOut.keyBubble) room.thiefKey = tOut.keyBubble;

    // Route fired active cards between the two bots.
    if (pOut.activeCardFired) {
      const cid = pOut.activeCardFired.cardId;
      if (cid === 'banana_peel') {
        room.bananaS = Math.min(0.94, room.thiefS + 0.015);
        room.thiefAgent.receiveDebuff('banana_peel', nowMs, 1200);
      } else if (cid !== 'ai_instant_word') {
        room.thiefAgent.receiveDebuff(cid, nowMs);
      }
    }
    if (tOut.activeCardFired) {
      const cid = tOut.activeCardFired.cardId;
      if (cid === 'banana_peel') {
        room.bananaS = Math.min(0.94, room.policeS + 0.015);
        room.policeAgent.receiveDebuff('banana_peel', nowMs, 1200);
      } else if (cid !== 'ai_instant_word') {
        room.policeAgent.receiveDebuff(cid, nowMs);
      }
    }

    room.thiefSlipping = tOut.slipping;
    if (!tOut.slipping && !pOut.slipping) room.bananaS = null;

    if (pOut.feverActive || tOut.feverActive) room.fxMode = 'fever';
    else if (pOut.blackoutActive || tOut.blackoutActive) room.fxMode = 'blackout';
    else if (tOut.slipping || pOut.slipping) room.fxMode = 'banana';
    else room.fxMode = 'normal';

    const caught = room.policeS >= room.thiefS;
    const escaped = room.thiefS >= 0.94 || room.remainSec <= 0;

    if (caught || escaped) {
      const winnerRole = caught ? 'police' : 'thief';
      room.phase = 'drafting';
      room.winner = winnerRole;
      room.draftEndAt = nowMs + 2200;

      const pBot = botById[room.policeId];
      const tBot = botById[room.thiefId];
      if (pBot && tBot) {
        const winBot = winnerRole === 'police' ? pBot : tBot;
        const loseBot = winnerRole === 'police' ? tBot : pBot;
        winBot.wins += 1;
        winBot.streak += 1;
        loseBot.losses += 1;
        loseBot.streak = 0;
        pBot.status = 'drafting';
        tBot.status = 'drafting';
        applyCardUpgradeForBot(winBot);
        recomputeRanks();
      }
    }
  }

  function pairIdleBotsIntoRooms(nowMs) {
    if (rooms.size >= targetLiveRooms) return;
    const readyIdle = bots.filter((b) => b.status === 'idle' && nowMs >= b.idleUntilMs);
    while (rooms.size < targetLiveRooms && readyIdle.length >= 2) {
      const i1 = Math.floor(rng() * readyIdle.length);
      const b1 = readyIdle.splice(i1, 1)[0];
      const i2 = Math.floor(rng() * readyIdle.length);
      const b2 = readyIdle.splice(i2, 1)[0];
      createRoom(b1, b2, nowMs, 0);
    }
  }

  // Initial setup: compute ranks and launch 2 live rooms (keep Hydrogen idle initially for instant challenge).
  recomputeRanks();
  const initialClassmates = bots.filter((b) => !b.isFeaturedBot);
  if (initialClassmates.length >= 4) {
    createRoom(initialClassmates[0], initialClassmates[3], 0, 5.5);
    createRoom(initialClassmates[2], initialClassmates[4], 0, 2.5);
  }

  function tick(nowMs, dt = 0.016) {
    const resolvedNow = typeof nowMs === 'number' && Number.isFinite(nowMs)
      ? nowMs
      : internalNowMs + Math.max(0, dt) * 1000;
    const safeDt = clamp(dt, 0.001, 0.25);
    internalNowMs = resolvedNow;

    for (const room of Array.from(rooms.values())) {
      stepRoom(room, resolvedNow, safeDt);
    }
    pairIdleBotsIntoRooms(resolvedNow);
  }

  function getLeaderboard() {
    recomputeRanks();
    return bots
      .slice()
      .sort((a, b) => a.rank - b.rank)
      .map((b) => formatBotEntry(b));
  }

  function getLiveRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) return null;
    const pBot = botById[room.policeId];
    const tBot = botById[room.thiefId];
    return {
      id: room.id,
      police: pBot ? formatBotEntry(pBot) : null,
      thief: tBot ? formatBotEntry(tBot) : null,
      policeS: room.policeS,
      thiefS: room.thiefS,
      remainSec: room.remainSec,
      policeKey: room.policeKey,
      thiefKey: room.thiefKey,
      bananaS: room.bananaS,
      thiefSlipping: room.thiefSlipping,
      fxMode: room.fxMode,
      phase: room.phase,
      winner: room.winner
    };
  }

  function getBotById(id) {
    const bot = botById[id];
    return bot ? formatBotEntry(bot) : null;
  }

  function recordHumanResult({ botId, humanWon }) {
    const bot = botById[botId];
    if (!bot) return null;
    if (humanWon) {
      bot.losses += 1;
      bot.streak = 0;
    } else {
      bot.wins += 1;
      bot.streak += 1;
    }
    recomputeRanks();
    return formatBotEntry(bot);
  }

  function pickChallenger(excludeId) {
    const idlePool = bots.filter((b) => b.id !== excludeId && b.status === 'idle');
    const pool = idlePool.length > 0 ? idlePool : bots.filter((b) => b.id !== excludeId);
    if (pool.length === 0) return null;
    const chosen = pool[Math.floor(rng() * pool.length)];
    return formatBotEntry(chosen);
  }

  return {
    tick,
    getLeaderboard,
    getLiveRoom,
    getBotById,
    recordHumanResult,
    pickChallenger
  };
}
