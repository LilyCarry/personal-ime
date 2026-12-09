(function () {
  "use strict";

  const ROWS = [
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
    ["z", "x", "c", "v", "b", "n", "m"],
  ];

  // 局部邻键区定义
  const ZONES = {
    zoneLeft: {
      s: ["a", "d"],
      d: ["s", "f"],
      f: ["d", "g"],
      g: ["f", "h"],
    },
    zoneRight: {
      h: ["g", "j"],
      j: ["h", "k"],
      k: ["j", "l"],
      l: ["k"],
    },
    zoneVowels: {
      e: ["w", "r"],
      u: ["y", "i"],
      i: ["u", "o"],
      o: ["i", "p"],
    },
  };

  // 默认互换候选组（保证演示时能直观感受到常用中排错位）
  const SWAP_CANDIDATES = [
    ["d", "f"],
    ["j", "k"],
    ["e", "i"],
    ["s", "d"],
    ["n", "m"],
  ];

  const WORD_BANK = [
    { hanzi: "非常方便", syllables: ["fei", "chang", "fang", "bian"] },
    { hanzi: "把脏库删一下", syllables: ["ba", "zang", "ku", "shan", "yi", "xia"] },
    { hanzi: "看看哪里", syllables: ["kan", "kan", "na", "li"] },
    { hanzi: "刚刚赶到", syllables: ["gang", "gang", "gan", "dao"] },
    { hanzi: "我们先去吃饭", syllables: ["wo", "men", "xian", "qu", "chi", "fan"] },
    { hanzi: "雾凇拼音", syllables: ["wu", "song", "pin", "yin"] },
    { hanzi: "十分丝滑", syllables: ["shi", "fen", "si", "hua"] },
    { hanzi: "警察抓小偷", syllables: ["jing", "cha", "zhua", "xiao", "tou"] },
    { hanzi: "今天天气真不错", syllables: ["jin", "tian", "tian", "qi", "zhen", "bu", "cuo"] },
    { hanzi: "图书馆自习", syllables: ["tu", "shu", "guan", "zi", "xi"] },
    { hanzi: "早八起不来", syllables: ["zao", "ba", "qi", "bu", "lai"] },
    { hanzi: "算法别写崩", syllables: ["suan", "fa", "bie", "xie", "beng"] },
    { hanzi: "发光发热", syllables: ["fa", "guang", "fa", "re"] },
    { hanzi: "正在认真上课", syllables: ["zheng", "zai", "ren", "zhen", "shang", "ke"] },
    { hanzi: "输入法真好用", syllables: ["shu", "ru", "fa", "zhen", "hao", "yong"] },
    { hanzi: "打字如飞", syllables: ["da", "zi", "ru", "fei"] },
  ];

  // 模拟小偷对手异步击键词流
  const THIEF_STREAM_WORDS = [
    "kuai", "pao", "zhua", "bu", "dao", "shun", "shou", "qian",
    "jian", "pan", "xia", "yi", "bu", "fei", "de", "kuai",
  ];

  const state = {
    wordIndex: 0,
    syllables: [],
    cursor: { s: 0, c: 0 },
    forgiveQueue: [],
    toggles: {
      lookahead: true,
      zoneLeft: true,
      zoneRight: false,
      zoneVowels: false,
      forgiveInitials: false,
      fuzzyPinyin: false,
      autoComplete: false,
      debounce: false,
    },
    feverUntil: 0,
    feverHeadStartUntil: 0,
    blackoutUntil: 0,
    swapPair: null, // [a, b]
    swapUntil: 0,
    faultyKey: null,
    faultyHitsLeft: 0,
    faultyUntil: 0,
    combo: 0,
    hits: 0,
    misses: 0,
    startTime: 0,
    // 追逐跑道状态（0..100）
    policePos: 16,
    policeRenderPos: 16,
    policePace: 0,
    policePhase: 0,
    thiefPos: 58,
    thiefRenderPos: 58,
    thiefPace: 0.45,
    thiefPhase: 0,
    thiefSlipUntil: 0,
    catchBannerUntil: 0,
    // 双方头顶实时击键气泡
    policeBubble: { letters: [], tag: "", tagTone: "", updatedAt: 0 },
    thiefBubble: { letters: [], tag: "", tagTone: "", updatedAt: 0 },
    thiefStream: { wordIdx: 0, charIdx: 0, nextTickAt: 0 },
    // 跑道粒子与香蕉皮
    scrollOffset: 0,
    dustParticles: [],
    confetti: [],
    bananaPeels: [], // [{ xPct, thrownAt, hit }]
    autoRafId: 0,
    autoStartAt: 0,
    wrongFlashKey: null,
    activePointers: new Map(),
  };

  const els = {
    chaseStage: document.getElementById("chase-stage"),
    chaseCanvas: document.getElementById("chase-canvas"),
    chaseBanner: document.getElementById("chase-banner"),
    statCombo: document.getElementById("stat-combo"),
    statKpm: document.getElementById("stat-kpm"),
    statAcc: document.getElementById("stat-acc"),
    stageCard: document.getElementById("stage-card"),
    wordHanzi: document.getElementById("word-hanzi"),
    effectToast: document.getElementById("effect-toast"),
    syllableRow: document.getElementById("syllable-row"),
    autoWrap: document.getElementById("autocomplete-bar-wrap"),
    autoFill: document.getElementById("autocomplete-bar-fill"),
    autoLabel: document.getElementById("autocomplete-bar-label"),
    deckToggles: document.getElementById("deck-toggles"),
    btnFever: document.getElementById("btn-fever"),
    btnBlackout: document.getElementById("btn-blackout"),
    btnSwap: document.getElementById("btn-swap"),
    btnBanana: document.getElementById("btn-banana"),
    btnFault: document.getElementById("btn-fault"),
    btnAi: document.getElementById("btn-ai"),
    btnNext: document.getElementById("btn-next"),
    kbBoard: document.getElementById("kb-board"),
    keyBubble: document.getElementById("key-bubble"),
  };

  // slotEls: 物理位置键槽 (slotChar -> HTMLElement)
  const slotEls = new Map();
  let bubbleTimer = 0;
  let canvasCtx = null;
  let canvasCssW = 360;
  let canvasCssH = 120;
  let lastFrameAt = 0;

  function vibrateHit(ms) {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(ms || 10);
      } catch (_err) {
        // 忽略无权限环境
      }
    }
  }

  function showToast(text, tone) {
    els.effectToast.textContent = text;
    els.effectToast.classList.remove("is-good", "is-warn", "is-gold", "is-dark", "is-purple");
    if (tone === "good") els.effectToast.classList.add("is-good");
    if (tone === "warn") els.effectToast.classList.add("is-warn");
    if (tone === "gold") els.effectToast.classList.add("is-gold");
    if (tone === "dark") els.effectToast.classList.add("is-dark");
    if (tone === "purple") els.effectToast.classList.add("is-purple");
  }

  function isFeverActive() {
    return Date.now() < state.feverUntil;
  }

  function isThiefFeverActive() {
    const now = Date.now();
    return now < state.feverUntil && now >= state.feverHeadStartUntil;
  }

  function isBlackoutActive() {
    return Date.now() < state.blackoutUntil && !isFeverActive();
  }

  function isSwapActive() {
    return Boolean(state.swapPair) && Date.now() < state.swapUntil;
  }

  function isFaultActive() {
    return state.faultyKey && Date.now() < state.faultyUntil && state.faultyHitsLeft > 0;
  }

  // 物理键槽 <-> 逻辑字母映射（支持双键互换）
  function slotToLogical(slotCh) {
    if (!isSwapActive()) return slotCh;
    const [a, b] = state.swapPair;
    if (slotCh === a) return b;
    if (slotCh === b) return a;
    return slotCh;
  }

  function logicalToSlot(logicalCh) {
    return slotToLogical(logicalCh);
  }

  function getBtnForLogical(logicalCh) {
    return slotEls.get(logicalToSlot(logicalCh));
  }

  function buildKeyboard() {
    const rowNodes = els.kbBoard.querySelectorAll(".kb-row");
    ROWS.forEach((letters, rowIdx) => {
      const rowNode = rowNodes[rowIdx];
      rowNode.innerHTML = "";
      letters.forEach((slotCh) => {
        const btn = document.createElement("div");
        btn.className = "key";
        btn.dataset.slot = slotCh;
        btn.setAttribute("role", "button");
        btn.setAttribute("aria-label", slotCh.toUpperCase());
        const label = document.createElement("span");
        label.className = "key-label";
        label.textContent = slotCh.toUpperCase();
        btn.appendChild(label);
        rowNode.appendChild(btn);
        slotEls.set(slotCh, btn);
      });
    });
  }

  function pushRunnerKey(bubble, letter, tag, tagTone) {
    if (letter) {
      bubble.letters.push(letter.toUpperCase());
      if (bubble.letters.length > 4) {
        bubble.letters.shift();
      }
    }
    bubble.tag = tag || "";
    bubble.tagTone = tagTone || "";
    bubble.updatedAt = Date.now();
  }

  function spawnDust(xPct, count, color) {
    for (let i = 0; i < count; i++) {
      state.dustParticles.push({
        x: (xPct / 100) * canvasCssW - 10 - Math.random() * 10,
        y: canvasCssH - 22 - Math.random() * 8,
        vx: -1.2 - Math.random() * 1.8,
        vy: -0.4 - Math.random() * 1.1,
        r: 2.5 + Math.random() * 3.5,
        alpha: 0.9,
        color: color || "#ffffff",
      });
    }
    if (state.dustParticles.length > 50) {
      state.dustParticles.splice(0, state.dustParticles.length - 50);
    }
  }

  function spawnConfetti() {
    const colors = ["#ff5a1f", "#fde047", "#4ade80", "#38bdf8", "#a855f7"];
    for (let i = 0; i < 24; i++) {
      state.confetti.push({
        x: (state.policeRenderPos / 100) * canvasCssW + (Math.random() - 0.5) * 40,
        y: canvasCssH * 0.45,
        vx: (Math.random() - 0.5) * 5,
        vy: -2.5 - Math.random() * 3.5,
        size: 4 + Math.random() * 4,
        alpha: 1,
        color: colors[i % colors.length],
      });
    }
  }

  function loadWord(idx) {
    cancelAutoComplete();
    state.wordIndex = (idx + WORD_BANK.length) % WORD_BANK.length;
    const item = WORD_BANK[state.wordIndex];
    state.syllables = item.syllables.map((py) => ({
      text: py,
      chars: py.split("").map((ch) => ({ ch, status: "pending" })),
    }));
    state.cursor = { s: 0, c: 0 };
    state.forgiveQueue = [];
    state.wrongFlashKey = null;
    els.wordHanzi.textContent = item.hanzi;
    renderAll();
  }

  function checkCatchReset() {
    if (state.policePos >= state.thiefPos - 6) {
      state.catchBannerUntil = Date.now() + 1400;
      spawnConfetti();
      state.policePos = 16;
      state.thiefPos = 58;
      pushRunnerKey(state.policeBubble, "", "抓获!", "good");
    } else if (state.thiefPos >= 88) {
      // 拉开满距后平滑回位继续展示追逐
      state.policePos = 16;
      state.thiefPos = 58;
    }
  }

  function advanceNextWord(reasonText, tone) {
    if (reasonText) {
      showToast(reasonText, tone || "good");
    }
    const mult = isFeverActive() ? 1.25 : 1.0;
    state.policePos = Math.min(86, state.policePos + 4.5 * mult);
    state.policePace = Math.min(1.6, state.policePace + 0.5);
    spawnDust(state.policeRenderPos, 5, isFeverActive() ? "#fde047" : "#ffffff");
    checkCatchReset();
    loadWord(state.wordIndex + 1);
  }

  function getCurrentCharObj(pos) {
    if (!pos) return null;
    const syl = state.syllables[pos.s];
    if (!syl) return null;
    return syl.chars[pos.c] || null;
  }

  function findNextPendingFrom(startPos) {
    if (!startPos) return null;
    for (let s = startPos.s; s < state.syllables.length; s++) {
      const startC = s === startPos.s ? startPos.c + 1 : 0;
      const syl = state.syllables[s];
      for (let c = startC; c < syl.chars.length; c++) {
        if (syl.chars[c].status === "pending") {
          return { s, c };
        }
      }
    }
    return null;
  }

  function getUnlockedZonesSet() {
    const unlocked = new Set();
    Object.keys(ZONES).forEach((zoneKey) => {
      if (state.toggles[zoneKey]) {
        Object.keys(ZONES[zoneKey]).forEach((k) => unlocked.add(k));
      }
    });
    return unlocked;
  }

  function getNeighborsForTarget(targetLetter) {
    const out = new Set();
    if (!targetLetter) return out;
    Object.keys(ZONES).forEach((zoneKey) => {
      if (state.toggles[zoneKey] && ZONES[zoneKey][targetLetter]) {
        ZONES[zoneKey][targetLetter].forEach((n) => out.add(n));
      }
    });
    return out;
  }

  function moveCursorToNextPending(fromS, fromC) {
    for (let s = fromS; s < state.syllables.length; s++) {
      const startC = s === fromS ? fromC : 0;
      const syl = state.syllables[s];
      for (let c = startC; c < syl.chars.length; c++) {
        if (syl.chars[c].status === "pending") {
          state.cursor = { s, c };
          return true;
        }
      }
    }
    return false;
  }

  function acceptHit(pos, tappedKey, options) {
    const opts = options || {};
    const cell = getCurrentCharObj(pos);
    if (!cell) return;

    if (!state.startTime) state.startTime = Date.now();
    cell.status = "typed";
    state.hits += 1;
    state.combo += 1;
    state.wrongFlashKey = null;
    vibrateHit(opts.vibrateMs || 10);

    // 无双期间释放者拥有 1.25x 推进优势
    const mult = isFeverActive() ? 1.25 : 1.0;
    state.policePos = Math.min(86, state.policePos + 1.85 * mult);
    state.policePace = Math.min(1.6, state.policePace + 0.32);
    spawnDust(state.policeRenderPos, 3, isFeverActive() ? "#fde047" : "#ffffff");
    pushRunnerKey(state.policeBubble, tappedKey, opts.headTag || "", opts.headTone || "good");
    checkCatchReset();

    if (opts.fromForgive) {
      state.forgiveQueue.shift();
      showToast("顺手韵母已宽容 (不断连击)", "good");
      if (state.cursor.s >= state.syllables.length && state.forgiveQueue.length === 0) {
        advanceNextWord("完成词组!", "good");
        return;
      }
      checkAndTriggerAutoComplete();
      renderAll();
      return;
    }

    // 宽容省键直通下一字声母
    const currentSyl = state.syllables[pos.s];
    if (state.toggles.forgiveInitials && pos.c === 0 && currentSyl.chars.length > 1) {
      const skippedTail = [];
      for (let c = 1; c < currentSyl.chars.length; c++) {
        if (currentSyl.chars[c].status === "pending") {
          currentSyl.chars[c].status = "skipped";
          skippedTail.push({ s: pos.s, c });
        }
      }
      state.forgiveQueue = skippedTail;

      const hasNextSyl = pos.s + 1 < state.syllables.length;
      if (!hasNextSyl) {
        advanceNextWord("简拼直通完成!", "good");
        return;
      }
      state.cursor = { s: pos.s + 1, c: 0 };
      if (!opts.customToast) {
        showToast("省键直通下一字 (多打韵母也兼容)", "good");
      }
      checkAndTriggerAutoComplete();
      renderAll();
      return;
    }

    state.forgiveQueue = [];
    const hasMore = moveCursorToNextPending(pos.s, pos.c + 1);
    if (!hasMore) {
      advanceNextWord(opts.customToast || "词组完成!", opts.tone || "good");
      return;
    }

    if (opts.customToast) {
      showToast(opts.customToast, opts.tone || "good");
    }
    checkAndTriggerAutoComplete();
    renderAll();
  }

  function canSkipByFuzzy(sIdx, cIdx) {
    if (!state.toggles.fuzzyPinyin) return false;
    const syl = state.syllables[sIdx];
    if (!syl) return false;
    const ch = syl.chars[cIdx]?.ch;
    if (cIdx === 1 && ch === "h" && ["z", "c", "s"].includes(syl.chars[0]?.ch)) {
      return true;
    }
    if (
      cIdx === syl.chars.length - 1 &&
      ch === "g" &&
      cIdx >= 2 &&
      syl.chars[cIdx - 1]?.ch === "n" &&
      ["i", "a", "e", "o"].includes(syl.chars[cIdx - 2]?.ch)
    ) {
      return true;
    }
    return false;
  }

  function isKeyValidHit(ch) {
    if (!ch) return false;
    if (isFeverActive()) return true;
    const targetCell = getCurrentCharObj(state.cursor);
    if (!targetCell) return false;
    const targetCh = targetCell.ch;
    if (ch === targetCh) return true;

    if (state.toggles.forgiveInitials && state.forgiveQueue.length > 0) {
      const headCell = getCurrentCharObj(state.forgiveQueue[0]);
      if (headCell && ch === headCell.ch) return true;
    }

    if (canSkipByFuzzy(state.cursor.s, state.cursor.c)) {
      const nextAfterFuzzy = findNextPendingFrom({ s: state.cursor.s, c: state.cursor.c });
      const nextCell = getCurrentCharObj(nextAfterFuzzy);
      if (nextCell && ch === nextCell.ch) return true;
    }

    return getNeighborsForTarget(targetCh).has(ch);
  }

  function handleKeyPress(rawKey, sourceBtn) {
    const key = String(rawKey || "").toLowerCase();
    if (!/^[a-z]$/.test(key)) return;

    const btn = sourceBtn || getBtnForLogical(key);
    if (btn) {
      showKeyBubble(btn, key);
    }

    // 1. 全场乱敲无双：任意键皆命中
    if (isFeverActive()) {
      const targetPos = { ...state.cursor };
      acceptHit(targetPos, key, {
        vibrateMs: 12,
        customToast: "全场无双! 狂按任意键加速 (+25% 优势)",
        tone: "gold",
        headTag: "无双",
        headTone: "gold",
      });
      setBubbleTone("is-fever");
      return;
    }

    const targetCell = getCurrentCharObj(state.cursor);
    if (!targetCell) return;
    const targetCh = targetCell.ch;

    // 2. 坏键盘故障拦截
    if (isFaultActive() && key === state.faultyKey) {
      if (state.toggles.debounce) {
        state.faultyHitsLeft = 0;
        state.faultyKey = null;
        showToast("硬件去抖拦截故障键盘!", "good");
      } else if (state.faultyHitsLeft > 1) {
        state.faultyHitsLeft -= 1;
        vibrateHit(8);
        pushRunnerKey(state.policeBubble, key, "故障!", "warn");
        showToast("故障键位! 再按一次 " + key.toUpperCase() + " 通过", "warn");
        setBubbleTone("is-miss");
        renderKeyboard();
        return;
      } else {
        state.faultyKey = null;
        state.faultyHitsLeft = 0;
      }
    }

    // 3. 精确命中主目标
    if (key === targetCh) {
      setBubbleTone("is-hit");
      acceptHit(state.cursor, key, { vibrateMs: 10 });
      return;
    }

    // 4. 宽容省键：顺手韵母兼容
    if (state.toggles.forgiveInitials && state.forgiveQueue.length > 0) {
      const headPos = state.forgiveQueue[0];
      const headCell = getCurrentCharObj(headPos);
      if (headCell && key === headCell.ch) {
        setBubbleTone("is-hit");
        acceptHit(headPos, key, { vibrateMs: 8, fromForgive: true, headTag: "省", headTone: "good" });
        return;
      }
    }

    // 5. 模糊音滤镜
    if (canSkipByFuzzy(state.cursor.s, state.cursor.c)) {
      const curS = state.cursor.s;
      const curC = state.cursor.c;
      const nextAfterFuzzy = findNextPendingFrom({ s: curS, c: curC });
      const nextCell = getCurrentCharObj(nextAfterFuzzy);
      if (nextCell && key === nextCell.ch) {
        state.syllables[curS].chars[curC].status = "skipped";
        setBubbleTone("is-hit");
        acceptHit(nextAfterFuzzy, key, {
          vibrateMs: 10,
          customToast: "模糊音放行 (省略 " + targetCh.toUpperCase() + ")",
          tone: "good",
          headTag: "模糊",
          headTone: "good",
        });
        return;
      }
    }

    // 6. 局部邻键磁铁
    const neighbors = getNeighborsForTarget(targetCh);
    if (neighbors.has(key)) {
      setBubbleTone("is-hit");
      acceptHit(state.cursor, key, {
        vibrateMs: 10,
        customToast: "邻键纠偏: " + key.toUpperCase() + " -> " + targetCh.toUpperCase(),
        tone: "good",
        headTag: "邻!",
        headTone: "good",
      });
      return;
    }

    // 7. 未命中：绝对不震动，不锁输入
    state.misses += 1;
    state.combo = 0;
    state.policePace = Math.max(0.15, state.policePace * 0.55);
    state.wrongFlashKey = state.cursor.s + ":" + state.cursor.c;
    pushRunnerKey(state.policeBubble, key, "X", "warn");
    setBubbleTone("is-miss");
    showToast(
      isBlackoutActive()
        ? "无刻盲打未命中 (" + key.toUpperCase() + ")，目标: " + targetCh.toUpperCase()
        : "未命中，直接继续敲 " + targetCh.toUpperCase() + " 即可",
      "warn"
    );
    renderStats();
    renderSyllables();
  }

  // 读条自动补全
  function cancelAutoComplete() {
    if (state.autoRafId) {
      cancelAnimationFrame(state.autoRafId);
      state.autoRafId = 0;
    }
    els.autoWrap.classList.remove("is-active");
    els.autoFill.style.width = "0%";
  }

  function checkAndTriggerAutoComplete() {
    cancelAutoComplete();
    if (!state.toggles.autoComplete) return;

    let total = 0;
    let done = 0;
    state.syllables.forEach((syl) => {
      syl.chars.forEach((ch) => {
        total += 1;
        if (ch.status !== "pending") done += 1;
      });
    });

    const remain = total - done;
    if (total === 0 || remain <= 0 || done / total < 0.6) return;

    const DURATION_MS = 650;
    state.autoStartAt = performance.now();
    els.autoWrap.classList.add("is-active");
    els.autoLabel.textContent = "读条自动补全剩余 " + remain + " 键...";

    function tick(now) {
      const pct = Math.min(100, ((now - state.autoStartAt) / DURATION_MS) * 100);
      els.autoFill.style.width = pct.toFixed(1) + "%";
      if (pct >= 100) {
        state.autoRafId = 0;
        els.autoWrap.classList.remove("is-active");
        state.syllables.forEach((syl) => {
          syl.chars.forEach((ch) => {
            if (ch.status === "pending") ch.status = "typed";
          });
        });
        state.hits += remain;
        state.combo += 1;
        vibrateHit(12);
        pushRunnerKey(state.policeBubble, "", "补+" + remain, "good");
        advanceNextWord("读条自动补全 +" + remain + " 键!", "good");
        return;
      }
      state.autoRafId = requestAnimationFrame(tick);
    }

    state.autoRafId = requestAnimationFrame(tick);
  }

  function showKeyBubble(btn, letter) {
    const boardRect = els.kbBoard.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const centerX = btnRect.left - boardRect.left + btnRect.width / 2;
    const topY = btnRect.top - boardRect.top;

    els.keyBubble.textContent = letter.toUpperCase();
    els.keyBubble.style.left = centerX + "px";
    els.keyBubble.style.top = topY + "px";
    els.keyBubble.classList.remove("is-hit", "is-miss", "is-fever");
    els.keyBubble.classList.add("is-visible");

    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      els.keyBubble.classList.remove("is-visible");
    }, 130);
  }

  function setBubbleTone(cls) {
    els.keyBubble.classList.remove("is-hit", "is-miss", "is-fever");
    if (cls) els.keyBubble.classList.add(cls);
  }

  function renderStats() {
    els.statCombo.textContent = String(state.combo);
    const totalAttempts = state.hits + state.misses;
    const acc = totalAttempts > 0 ? Math.round((state.hits / totalAttempts) * 100) : 100;
    els.statAcc.textContent = acc + "%";

    if (state.startTime && state.hits > 0) {
      const elapsedMin = Math.max((Date.now() - state.startTime) / 60000, 0.05);
      els.statKpm.textContent = String(Math.round(state.hits / elapsedMin));
    } else {
      els.statKpm.textContent = "0";
    }
  }

  function renderSyllables() {
    const nextPos = state.toggles.lookahead ? findNextPendingFrom(state.cursor) : null;
    const forgivePos = state.toggles.forgiveInitials ? state.forgiveQueue[0] || null : null;

    els.syllableRow.innerHTML = "";
    state.syllables.forEach((syl, sIdx) => {
      const group = document.createElement("div");
      const allDone = syl.chars.every((ch) => ch.status !== "pending");
      group.className = "syllable-group" + (allDone ? " is-done" : "");

      syl.chars.forEach((cell, cIdx) => {
        const span = document.createElement("span");
        span.className = "syllable-char";
        span.textContent = cell.ch;

        if (cell.status === "typed") {
          span.classList.add("is-typed");
        } else if (cell.status === "skipped") {
          if (forgivePos && forgivePos.s === sIdx && forgivePos.c === cIdx) {
            span.classList.add("is-forgive");
          } else {
            span.classList.add("is-skipped");
          }
        } else if (state.cursor.s === sIdx && state.cursor.c === cIdx) {
          span.classList.add("is-current");
          if (state.wrongFlashKey === sIdx + ":" + cIdx) {
            span.classList.add("is-wrong");
          }
        } else if (nextPos && nextPos.s === sIdx && nextPos.c === cIdx) {
          span.classList.add("is-next");
        }
        group.appendChild(span);
      });

      els.syllableRow.appendChild(group);
    });
  }

  function renderKeyboard() {
    const fever = isFeverActive();
    const blackout = isBlackoutActive();
    const swapped = isSwapActive();
    const fault = isFaultActive();

    const targetCell = getCurrentCharObj(state.cursor);
    const targetKey = targetCell ? targetCell.ch : null;

    const nextPos = state.toggles.lookahead ? findNextPendingFrom(state.cursor) : null;
    const nextCell = getCurrentCharObj(nextPos);
    const nextKey = nextCell ? nextCell.ch : null;

    const forgivePos = state.toggles.forgiveInitials ? state.forgiveQueue[0] || null : null;
    const forgiveCell = getCurrentCharObj(forgivePos);
    const forgiveKey = forgiveCell ? forgiveCell.ch : null;

    const unlockedZones = getUnlockedZonesSet();
    const activeNeighbors = getNeighborsForTarget(targetKey);

    els.stageCard.classList.toggle("is-fever-glow", fever);

    slotEls.forEach((btn, slotCh) => {
      const logicalCh = slotToLogical(slotCh);
      const labelEl = btn.querySelector(".key-label");
      if (labelEl) {
        labelEl.textContent = logicalCh.toUpperCase();
      }

      btn.className = "key";
      btn.querySelectorAll(".key-badge").forEach((b) => b.remove());

      if (fever) {
        btn.classList.add("is-fever");
        return;
      }

      if (blackout) {
        btn.classList.add("is-blackout");
        return;
      }

      if (unlockedZones.has(logicalCh)) {
        btn.classList.add("is-zone-upgraded");
      }

      if (swapped && (slotCh === state.swapPair[0] || slotCh === state.swapPair[1])) {
        btn.classList.add("is-swapped");
        addBadge(btn, "换", "badge-swap");
      }

      if (fault && logicalCh === state.faultyKey) {
        btn.classList.add("is-faulty");
        addBadge(btn, "x" + state.faultyHitsLeft, "badge-fault");
      }

      if (logicalCh === targetKey) {
        btn.classList.add("is-target");
        if (nextKey === targetKey) {
          addBadge(btn, "x2", "badge-double");
        }
      } else if (activeNeighbors.has(logicalCh)) {
        btn.classList.add("is-neighbor");
        addBadge(btn, "邻", "badge-neighbor");
      } else if (nextKey && logicalCh === nextKey) {
        btn.classList.add("is-next");
        addBadge(btn, "2", "badge-next");
      } else if (forgiveKey && logicalCh === forgiveKey) {
        btn.classList.add("is-forgive");
        addBadge(btn, "宽", "badge-forgive");
      }
    });
  }

  function addBadge(btn, label, cls) {
    const badge = document.createElement("span");
    badge.className = "key-badge " + cls;
    badge.textContent = label;
    btn.appendChild(badge);
  }

  function renderAll() {
    renderStats();
    renderSyllables();
    renderKeyboard();
  }

  function distanceToRect(x, y, rect) {
    const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    return Math.hypot(dx, dy);
  }

  // 多指零延迟 pointer 事件 + 动态热区吸附
  function bindPointerKeyboard() {
    els.kbBoard.addEventListener("pointerdown", (e) => {
      const directBtn = e.target.closest(".key");
      const targetCell = getCurrentCharObj(state.cursor);
      const targetKey = targetCell ? targetCell.ch : null;
      const magnetPx = isBlackoutActive() ? 6 : 10;

      let chosenBtn = null;
      if (directBtn && isKeyValidHit(slotToLogical(directBtn.dataset.slot))) {
        chosenBtn = directBtn;
      } else if (targetKey) {
        const targetBtn = getBtnForLogical(targetKey);
        if (targetBtn && distanceToRect(e.clientX, e.clientY, targetBtn.getBoundingClientRect()) <= magnetPx) {
          chosenBtn = targetBtn;
        }
      }

      if (!chosenBtn) {
        chosenBtn = directBtn;
      }
      if (!chosenBtn) return;

      e.preventDefault();
      const logicalCh = slotToLogical(chosenBtn.dataset.slot);
      state.activePointers.set(e.pointerId, chosenBtn);
      chosenBtn.classList.add("is-pressed");
      handleKeyPress(logicalCh, chosenBtn);
    });

    function releasePointer(e) {
      const btn = state.activePointers.get(e.pointerId);
      if (btn) {
        btn.classList.remove("is-pressed");
        state.activePointers.delete(e.pointerId);
      }
    }

    window.addEventListener("pointerup", releasePointer);
    window.addEventListener("pointercancel", releasePointer);
  }

  function bindPhysicalKeyboard() {
    window.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const ch = String(e.key || "").toLowerCase();
      if (!/^[a-z]$/.test(ch)) return;
      const btn = getBtnForLogical(ch);
      if (btn) {
        btn.classList.add("is-pressed");
        setTimeout(() => btn.classList.remove("is-pressed"), 90);
      }
      handleKeyPress(ch, btn);
    });
  }

  function bindControls() {
    els.deckToggles.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-toggle]");
      if (!btn) return;
      const key = btn.dataset.toggle;
      state.toggles[key] = !state.toggles[key];
      btn.classList.toggle("is-on", state.toggles[key]);
      if (key === "autoComplete" && !state.toggles[key]) {
        cancelAutoComplete();
      } else if (key === "autoComplete" && state.toggles[key]) {
        checkAndTriggerAutoComplete();
      }
      showToast((state.toggles[key] ? "已开启: " : "已关闭: ") + btn.textContent, "good");
      renderAll();
    });

    els.btnFever.addEventListener("click", () => {
      const now = Date.now();
      state.feverUntil = now + 4000;
      state.feverHeadStartUntil = now + 400;
      showToast("全场乱敲无双! 双方同时狂按 (你享 +25% 优势)", "gold");
      renderKeyboard();
      updateActionTimers();
    });

    els.btnBlackout.addEventListener("click", () => {
      state.blackoutUntil = Date.now() + 3500;
      showToast("关灯无刻 3.5s! 键帽清空，靠盲打记忆敲字", "dark");
      renderKeyboard();
      updateActionTimers();
    });

    els.btnSwap.addEventListener("click", () => {
      // 优先选择包含当前目标键的交换对，确保玩家立刻感受到影响
      const targetCh = getCurrentCharObj(state.cursor)?.ch;
      let pair = SWAP_CANDIDATES.find((p) => p[0] === targetCh || p[1] === targetCh);
      if (!pair) {
        pair = SWAP_CANDIDATES[Math.floor(Math.random() * SWAP_CANDIDATES.length)];
      }
      state.swapPair = pair;
      state.swapUntil = Date.now() + 4000;
      showToast(
        "双键互换! " + pair[0].toUpperCase() + " <-> " + pair[1].toUpperCase() + " 位置已对调 4s",
        "purple"
      );
      renderKeyboard();
      updateActionTimers();
    });

    els.btnBanana.addEventListener("click", () => {
      const dropPct = Math.min(92, state.thiefRenderPos + 8);
      state.bananaPeels.push({ xPct: dropPct, hit: false, vx: 0, vy: 0, spin: 0 });
      showToast("扔出香蕉皮! 对手即将原地打滑", "gold");
    });

    els.btnFault.addEventListener("click", () => {
      const target = getCurrentCharObj(state.cursor);
      state.faultyKey = target ? target.ch : "f";
      state.faultyHitsLeft = 2;
      state.faultyUntil = Date.now() + 4000;
      showToast(
        "坏键盘干扰: " + state.faultyKey.toUpperCase() + " 需按 2 次 (开去抖可免疫)",
        "warn"
      );
      renderKeyboard();
      updateActionTimers();
    });

    els.btnAi.addEventListener("click", () => {
      vibrateHit(14);
      pushRunnerKey(state.policeBubble, "", "AI秒!", "good");
      advanceNextWord("AI 兜底卡触发: 秒过当前词!", "good");
    });

    els.btnNext.addEventListener("click", () => {
      showToast("已切换演示词组", "good");
      loadWord(state.wordIndex + 1);
    });
  }

  function updateActionTimers() {
    const now = Date.now();

    if (now < state.feverUntil) {
      els.btnFever.textContent = "无双 " + ((state.feverUntil - now) / 1000).toFixed(1) + "s";
      els.btnFever.classList.add("is-running");
    } else {
      els.btnFever.textContent = "全场无双 4s";
      els.btnFever.classList.remove("is-running");
    }

    if (now < state.blackoutUntil) {
      els.btnBlackout.textContent = "关灯 " + ((state.blackoutUntil - now) / 1000).toFixed(1) + "s";
      els.btnBlackout.classList.add("is-running");
    } else {
      els.btnBlackout.textContent = "关灯无刻 3.5s";
      els.btnBlackout.classList.remove("is-running");
    }

    if (isSwapActive()) {
      els.btnSwap.textContent = "互换 " + ((state.swapUntil - now) / 1000).toFixed(1) + "s";
      els.btnSwap.classList.add("is-running");
    } else {
      state.swapPair = null;
      els.btnSwap.textContent = "双键互换 4s";
      els.btnSwap.classList.remove("is-running");
    }

    if (isFaultActive()) {
      els.btnFault.textContent = "故障 " + ((state.faultyUntil - now) / 1000).toFixed(1) + "s";
      els.btnFault.classList.add("is-running");
    } else {
      state.faultyKey = null;
      els.btnFault.textContent = "坏键盘 4s";
      els.btnFault.classList.remove("is-running");
    }

    updateChaseBanner(now);
  }

  function updateChaseBanner(now) {
    els.chaseBanner.className = "chase-banner";
    if (now < state.catchBannerUntil) {
      els.chaseBanner.textContent = "抓获小偷! 连胜 +1";
      els.chaseBanner.classList.add("is-visible", "is-catch");
    } else if (now < state.feverUntil) {
      els.chaseBanner.textContent = "全场乱敲无双! 双方拼手速 (你享 +25% 优势)";
      els.chaseBanner.classList.add("is-visible");
    } else if (now < state.blackoutUntil) {
      els.chaseBanner.textContent = "关灯无刻盲打中! 键帽已抹空";
      els.chaseBanner.classList.add("is-visible", "is-dark");
    } else if (now < state.thiefSlipUntil) {
      els.chaseBanner.textContent = "小偷踩中香蕉皮原地打滑! 快追!";
      els.chaseBanner.classList.add("is-visible");
    }
  }

  // ==================== 2D 金山打字通式卷轴追逐 Canvas ====================
  function resizeCanvas() {
    if (!els.chaseCanvas || !els.chaseStage) return;
    const rect = els.chaseStage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvasCssW = Math.max(260, rect.width);
    canvasCssH = Math.max(88, rect.height);
    els.chaseCanvas.width = Math.round(canvasCssW * dpr);
    els.chaseCanvas.height = Math.round(canvasCssH * dpr);
    canvasCtx = els.chaseCanvas.getContext("2d");
    if (canvasCtx) {
      canvasCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function stepThiefSimulation(now, dtSec) {
    // 稍微异步的小偷敲键流（240~380ms/键，无双时加快到 110ms/键，滑倒时暂停）
    if (now < state.thiefSlipUntil) {
      state.thiefPace = 0;
      return;
    }

    const thiefFever = isThiefFeverActive();
    if (now >= state.thiefStream.nextTickAt) {
      const word = THIEF_STREAM_WORDS[state.thiefStream.wordIdx];
      const ch = word[state.thiefStream.charIdx];
      const isMiss = !thiefFever && Math.random() < 0.08;

      if (isMiss) {
        pushRunnerKey(state.thiefBubble, ch, "X", "warn");
        state.thiefPace = 0.15;
      } else {
        pushRunnerKey(
          state.thiefBubble,
          ch,
          thiefFever ? "无双" : "",
          thiefFever ? "gold" : "normal"
        );
        state.thiefPos = Math.min(88, state.thiefPos + (thiefFever ? 1.55 : 0.72));
        state.thiefPace = thiefFever ? 1.5 : 0.75;
        spawnDust(state.thiefRenderPos, thiefFever ? 3 : 1, thiefFever ? "#fde047" : "#ffffff");
      }

      state.thiefStream.charIdx += 1;
      if (state.thiefStream.charIdx >= word.length) {
        state.thiefStream.charIdx = 0;
        state.thiefStream.wordIdx = (state.thiefStream.wordIdx + 1) % THIEF_STREAM_WORDS.length;
      }

      const interval = thiefFever ? 115 : 250 + Math.random() * 140;
      state.thiefStream.nextTickAt = now + interval;
    }

    // 自然基准缓慢向前跑，防止闲置死盯
    state.thiefPos = Math.min(88, state.thiefPos + dtSec * 0.45);
    checkCatchReset();
  }

  function stepPhysics(now, dtSec) {
    // 平滑插值到目标百分比位置
    state.policeRenderPos += (state.policePos - state.policeRenderPos) * Math.min(1, dtSec * 10);
    state.thiefRenderPos += (state.thiefPos - state.thiefRenderPos) * Math.min(1, dtSec * 10);

    state.policePace = Math.max(0.22, state.policePace - dtSec * 0.8);
    state.thiefPace = Math.max(0.22, state.thiefPace - dtSec * 0.5);

    const worldSpeed = (55 + (state.policePace + state.thiefPace) * 58) * dtSec;
    state.scrollOffset += worldSpeed;
    state.policePhase += dtSec * (7 + state.policePace * 11);
    state.thiefPhase += dtSec * (now < state.thiefSlipUntil ? 1.5 : 7 + state.thiefPace * 10);

    // 香蕉皮碰撞检测
    state.bananaPeels.forEach((peel) => {
      if (!peel.hit && Math.abs(peel.xPct - state.thiefRenderPos) < 4.5) {
        peel.hit = true;
        peel.vx = 2.6;
        peel.vy = -3.8;
        state.thiefSlipUntil = now + 1200;
        pushRunnerKey(state.thiefBubble, "", "滑倒!", "warn");
        spawnDust(state.thiefRenderPos, 7, "#fde047");
      } else if (peel.hit) {
        peel.xPct += peel.vx * dtSec * 20;
        peel.vy += dtSec * 14;
        peel.spin += dtSec * 12;
      }
    });
    state.bananaPeels = state.bananaPeels.filter((p) => !p.hit || p.vy < 6);

    // 更新尘土和彩纸粒子
    state.dustParticles.forEach((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.alpha -= dtSec * 2.1;
    });
    state.dustParticles = state.dustParticles.filter((p) => p.alpha > 0.05);

    state.confetti.forEach((c) => {
      c.x += c.vx;
      c.y += c.vy;
      c.vy += dtSec * 9;
      c.alpha -= dtSec * 0.9;
    });
    state.confetti = state.confetti.filter((c) => c.alpha > 0.05);
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  function drawRunnerPolice(ctx, x, groundY, phase, fever) {
    const legSwing = Math.sin(phase) * 7;
    const armSwing = Math.cos(phase) * 6;
    const bob = Math.abs(Math.sin(phase)) * 2.5;
    const baseY = groundY - bob;

    ctx.save();
    ctx.translate(x, baseY);

    // 脚底阴影
    ctx.fillStyle = "rgba(24,24,27,0.2)";
    ctx.beginPath();
    ctx.ellipse(0, bob + 1, 13, 3.5, 0, 0, Math.PI * 2);
    ctx.fill();

    if (fever) {
      ctx.fillStyle = "rgba(253,224,71,0.45)";
      ctx.beginPath();
      ctx.arc(0, -18, 22, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#18181b";
    ctx.lineCap = "round";

    // 后腿
    ctx.beginPath();
    ctx.moveTo(-2, -10);
    ctx.lineTo(-2 - legSwing, 0);
    ctx.stroke();

    // 身体（蓝警服）
    ctx.fillStyle = "#2563eb";
    drawRoundedRect(ctx, -8, -24, 16, 15, 4);
    ctx.fill();
    ctx.stroke();

    // 前腿
    ctx.beginPath();
    ctx.moveTo(2, -10);
    ctx.lineTo(2 + legSwing, 0);
    ctx.stroke();

    // 手臂 + 警棍
    ctx.beginPath();
    ctx.moveTo(4, -20);
    ctx.lineTo(9 + armSwing, -14);
    ctx.stroke();

    // 头
    ctx.fillStyle = "#fde68a";
    ctx.beginPath();
    ctx.arc(1, -30, 7.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 警帽
    ctx.fillStyle = "#1d4ed8";
    drawRoundedRect(ctx, -7, -38, 16, 5.5, 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#18181b";
    ctx.fillRect(4, -34, 7, 2.2);

    // 帽徽警灯交替闪烁
    const sirenRed = Math.floor(Date.now() / 160) % 2 === 0;
    ctx.fillStyle = sirenRed ? "#ef4444" : "#38bdf8";
    ctx.beginPath();
    ctx.arc(1, -39.5, 2.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawRunnerThief(ctx, x, groundY, phase, now, gapPct) {
    const slipping = now < state.thiefSlipUntil;
    const fever = isThiefFeverActive();
    const legSwing = slipping ? 9 : Math.sin(phase) * 7;
    const bob = slipping ? 3 : Math.abs(Math.sin(phase)) * 2.5;
    const baseY = groundY - bob;

    ctx.save();
    ctx.translate(x, baseY);
    if (slipping) {
      ctx.rotate(-0.32 + Math.sin(now * 0.03) * 0.12);
    }

    ctx.fillStyle = "rgba(24,24,27,0.2)";
    ctx.beginPath();
    ctx.ellipse(0, bob + 1, 13, 3.5, 0, 0, Math.PI * 2);
    ctx.fill();

    if (fever) {
      ctx.fillStyle = "rgba(253,224,71,0.45)";
      ctx.beginPath();
      ctx.arc(0, -18, 22, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#18181b";
    ctx.lineCap = "round";

    // 后腿
    ctx.beginPath();
    ctx.moveTo(-2, -10);
    ctx.lineTo(-2 - legSwing, 0);
    ctx.stroke();

    // 背上的迷你机械键盘麻袋
    ctx.fillStyle = "#ffffff";
    ctx.save();
    ctx.translate(-9, -20);
    ctx.rotate(-0.3);
    drawRoundedRect(ctx, -5, -7, 9, 14, 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ff5a1f";
    ctx.fillRect(-3, -4, 2.5, 2.5);
    ctx.fillStyle = "#4ade80";
    ctx.fillRect(-3, 1, 2.5, 2.5);
    ctx.restore();

    // 橙白条纹囚服身躯
    ctx.fillStyle = "#f97316";
    drawRoundedRect(ctx, -8, -24, 16, 15, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(-6, -19, 12, 3);

    // 前腿
    ctx.beginPath();
    ctx.moveTo(2, -10);
    ctx.lineTo(2 + legSwing, 0);
    ctx.stroke();

    // 头 + 盗贼眼罩
    ctx.fillStyle = "#fde68a";
    ctx.beginPath();
    ctx.arc(1, -30, 7.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#18181b";
    ctx.fillRect(-4, -33, 12, 4);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(3, -32, 2, 2);

    // 被追近冒冷汗
    if (gapPct < 18 && !slipping) {
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(-9, -32 + (Math.sin(now * 0.02) * 2), 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawKeyBubble(ctx, x, topY, roleLabel, bubble, now) {
    const activeRecent = now - bubble.updatedAt < 1300;
    const textLetters = bubble.letters.length > 0 ? bubble.letters.join(" ") : "...";
    const hasTag = activeRecent && bubble.tag;
    const fullText = hasTag ? textLetters + " " + bubble.tag : textLetters;

    ctx.save();
    ctx.font = "900 10px ui-monospace, Menlo, Consolas, sans-serif";
    const textW = ctx.measureText(fullText).width;
    const boxW = Math.max(46, textW + 14);
    const boxH = 19;
    const bx = Math.max(4, Math.min(canvasCssW - boxW - 4, x - boxW / 2));
    const by = Math.max(4, topY);

    let bg = "#ffffff";
    if (hasTag && bubble.tagTone === "good") bg = "#bbf7d0";
    if (hasTag && bubble.tagTone === "warn") bg = "#fecaca";
    if (hasTag && bubble.tagTone === "gold") bg = "#fde047";

    ctx.fillStyle = bg;
    ctx.strokeStyle = "#18181b";
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();

    // 气泡小尖角
    const tailX = Math.max(bx + 8, Math.min(bx + boxW - 8, x));
    ctx.beginPath();
    ctx.moveTo(tailX - 4, by + boxH);
    ctx.lineTo(tailX, by + boxH + 4);
    ctx.lineTo(tailX + 4, by + boxH);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#18181b";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(roleLabel + ":" + fullText, bx + boxW / 2, by + boxH / 2 + 0.5);
    ctx.restore();
  }

  function renderChaseCanvas(now) {
    if (!canvasCtx) return;
    const ctx = canvasCtx;
    const w = canvasCssW;
    const h = canvasCssH;
    const groundY = h - 22;
    const blackout = isBlackoutActive();
    const fever = isFeverActive();

    // 1. 天空背景（平时明快蓝天，关灯切夜空，无双切暖金）
    if (blackout) {
      ctx.fillStyle = "#1e1b4b";
      ctx.fillRect(0, 0, w, groundY);
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      for (let i = 0; i < 12; i++) {
        const sx = ((i * 53 + state.scrollOffset * 0.05) % w);
        const sy = 10 + (i * 19) % Math.max(20, groundY - 40);
        ctx.fillRect(sx, sy, 2, 2);
      }
    } else if (fever) {
      const grad = ctx.createLinearGradient(0, 0, 0, groundY);
      grad.addColorStop(0, "#fef08a");
      grad.addColorStop(1, "#fdba74");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, groundY);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, groundY);
      grad.addColorStop(0, "#7dd3fc");
      grad.addColorStop(1, "#e0f2fe");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, groundY);
    }

    // 2. 远景楼房视差滚动 (0.25x)
    const bStep = 54;
    const bOffset = (state.scrollOffset * 0.25) % bStep;
    const bHeights = [34, 46, 28, 52, 38, 44, 30];
    for (let i = -1; i * bStep - bOffset < w + bStep; i++) {
      const bx = i * bStep - bOffset;
      const idx = Math.abs(i + Math.floor((state.scrollOffset * 0.25) / bStep)) % bHeights.length;
      const bh = Math.min(groundY - 12, bHeights[idx]);
      ctx.fillStyle = blackout ? "#312e81" : "#cbd5e1";
      ctx.strokeStyle = "#18181b";
      ctx.lineWidth = 1.6;
      ctx.fillRect(bx, groundY - bh, bStep - 8, bh);
      ctx.strokeRect(bx, groundY - bh, bStep - 8, bh);
    }

    // 3. 中景路灯/绿植滚动 (0.55x)
    const pStep = 84;
    const pOffset = (state.scrollOffset * 0.55) % pStep;
    for (let i = -1; i * pStep - pOffset < w + pStep; i++) {
      const px = i * pStep - pOffset;
      ctx.strokeStyle = "#18181b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px + 8, groundY);
      ctx.lineTo(px + 8, groundY - 26);
      ctx.stroke();
      ctx.fillStyle = blackout ? "#fde047" : "#fef08a";
      ctx.beginPath();
      ctx.arc(px + 8, groundY - 28, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 4. 马路与滚动画线 (1.0x)
    ctx.fillStyle = "#3f3f46";
    ctx.fillRect(0, groundY, w, h - groundY);
    ctx.fillStyle = "#18181b";
    ctx.fillRect(0, groundY, w, 2.5);

    const dashStep = 36;
    const dashOffset = state.scrollOffset % dashStep;
    ctx.fillStyle = "#ffffff";
    for (let x = -dashOffset; x < w + dashStep; x += dashStep) {
      ctx.fillRect(x, groundY + 9, 18, 3);
    }

    // 5. 香蕉皮道具
    state.bananaPeels.forEach((peel) => {
      const px = (peel.xPct / 100) * w;
      const py = groundY - (peel.hit ? Math.max(0, 12 - peel.vy * 2) : 2);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(peel.spin);
      ctx.fillStyle = "#fde047";
      ctx.strokeStyle = "#18181b";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(0, 0, 7, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });

    // 6. 尘土粒子
    state.dustParticles.forEach((p) => {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    // 7. 警察 & 小偷角色 + 头顶实时击键气泡
    const policeX = (state.policeRenderPos / 100) * w;
    const thiefX = (state.thiefRenderPos / 100) * w;
    const gapPct = state.thiefRenderPos - state.policeRenderPos;

    drawRunnerPolice(ctx, policeX, groundY, state.policePhase, fever);
    drawRunnerThief(ctx, thiefX, groundY, state.thiefPhase, now, gapPct);

    drawKeyBubble(ctx, policeX, groundY - 68, "警", state.policeBubble, now);
    drawKeyBubble(ctx, thiefX, groundY - 68, "贼", state.thiefBubble, now);

    // 8. 抓获彩纸
    state.confetti.forEach((c) => {
      ctx.save();
      ctx.globalAlpha = Math.max(0, c.alpha);
      ctx.fillStyle = c.color;
      ctx.fillRect(c.x, c.y, c.size, c.size);
      ctx.restore();
    });
  }

  function animationLoop(ts) {
    const now = Date.now();
    const dtSec = lastFrameAt ? Math.min(0.05, (ts - lastFrameAt) / 1000) : 0.016;
    lastFrameAt = ts;

    stepThiefSimulation(now, dtSec);
    stepPhysics(now, dtSec);
    renderChaseCanvas(now);

    requestAnimationFrame(animationLoop);
  }

  function init() {
    buildKeyboard();
    bindPointerKeyboard();
    bindPhysicalKeyboard();
    bindControls();
    resizeCanvas();
    window.addEventListener("resize", resizeCanvas);

    state.thiefStream.nextTickAt = Date.now() + 260;
    loadWord(0);
    requestAnimationFrame(animationLoop);

    setInterval(() => {
      const wasFever = els.btnFever.classList.contains("is-running");
      const wasBlackout = els.btnBlackout.classList.contains("is-running");
      const wasSwap = els.btnSwap.classList.contains("is-running");
      const wasFault = els.btnFault.classList.contains("is-running");

      updateActionTimers();

      const nowFever = els.btnFever.classList.contains("is-running");
      const nowBlackout = els.btnBlackout.classList.contains("is-running");
      const nowSwap = els.btnSwap.classList.contains("is-running");
      const nowFault = els.btnFault.classList.contains("is-running");

      if (
        wasFever !== nowFever ||
        wasBlackout !== nowBlackout ||
        wasSwap !== nowSwap ||
        wasFault !== nowFault
      ) {
        renderKeyboard();
      }
    }, 100);
  }

  init();
})();
