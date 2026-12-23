(function () {
  "use strict";

  const STAGE_WIDTH = 1920;
  const STAGE_HEIGHT = 1080;
  const POLL_INTERVAL_MS = 2500;
  const INTERACTIVE_MOD_INDEX = 1; // Auto-hidden on Slide 01 & final Slide 08; auto-opens on Slide 02..07
  const DEFAULT_QR_URL = "https://rime.xn--0iv.gay/";

  // ---------------------------------------------------------------------------
  // Pure-JS Offline QR Encoder
  // ---------------------------------------------------------------------------
  const QR_ALGO = (function () {
    const GF_EXP = new Uint8Array(512);
    const GF_LOG = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];

    const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

    function rsCompute(data, ecCount) {
      let poly = [1];
      for (let i = 0; i < ecCount; i += 1) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j += 1) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
        }
        poly = next;
      }
      const res = new Uint8Array(data.length + ecCount);
      res.set(data, 0);
      for (let i = 0; i < data.length; i += 1) {
        const c = res[i];
        if (c !== 0) for (let j = 0; j < poly.length; j += 1) res[i + j] ^= gfMul(poly[j], c);
      }
      return res.slice(data.length);
    }

    const VERSIONS = [
      { v: 1, totalCodewords: 26, dataCw: 16, ecCw: 10, align: [] },
      { v: 2, totalCodewords: 44, dataCw: 28, ecCw: 16, align: [6, 18] },
      { v: 3, totalCodewords: 70, dataCw: 44, ecCw: 26, align: [6, 22] },
      { v: 4, totalCodewords: 100, dataCw: 64, ecCw: 36, align: [6, 26] },
      { v: 5, totalCodewords: 134, dataCw: 86, ecCw: 48, align: [6, 30] },
      { v: 6, totalCodewords: 172, dataCw: 108, ecCw: 64, align: [6, 34] },
    ];

    function bchFormatInfo(mask) {
      const data = mask & 7;
      let rem = data << 10;
      const poly = 0b10100110111;
      for (let b = 14; b >= 10; b -= 1) if ((rem >> b) & 1) rem ^= poly << (b - 10);
      return ((data << 10) | rem) ^ 0b101010000010010;
    }

    function encodeBytes(text) {
      const bytes = new TextEncoder().encode(text);
      const ver = VERSIONS.find((v) => v.dataCw >= bytes.length + 2) || VERSIONS[VERSIONS.length - 1];
      const size = ver.v * 4 + 17;
      const bits = [];
      const push = (val, len) => {
        for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
      };
      push(0b0100, 4);
      push(bytes.length, 8);
      for (let i = 0; i < bytes.length; i += 1) push(bytes[i], 8);
      push(0, Math.min(4, ver.dataCw * 8 - bits.length));
      while (bits.length % 8 !== 0) bits.push(0);

      const cw = [];
      for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i + j];
        cw.push(b);
      }
      for (let p = 0; cw.length < ver.dataCw; p += 1) cw.push(p % 2 === 0 ? 0xec : 0x11);

      const blocks = ver.v >= 5 ? 2 : 1;
      const bLen = Math.floor(ver.dataCw / blocks);
      const ecPer = Math.floor(ver.ecCw / blocks);
      const dBlocks = [];
      const eBlocks = [];
      for (let i = 0; i < blocks; i += 1) {
        const part = Uint8Array.from(cw.slice(i * bLen, (i + 1) * bLen));
        dBlocks.push(part);
        eBlocks.push(rsCompute(part, ecPer));
      }
      const stream = [];
      for (let c = 0; c < bLen; c += 1) for (let b = 0; b < blocks; b += 1) stream.push(dBlocks[b][c]);
      for (let c = 0; c < ecPer; c += 1) for (let b = 0; b < blocks; b += 1) stream.push(eBlocks[b][c]);

      const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
      const res = Array.from({ length: size }, () => new Uint8Array(size));
      const setFinder = (r0, c0) => {
        for (let dr = -1; dr <= 7; dr += 1) {
          for (let dc = -1; dc <= 7; dc += 1) {
            const r = r0 + dr;
            const c = c0 + dc;
            if (r < 0 || r >= size || c < 0 || c >= size) continue;
            res[r][c] = 1;
            const box = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const edge = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            grid[r][c] = box && (edge || core) ? 1 : 0;
          }
        }
      };
      setFinder(0, 0);
      setFinder(0, size - 7);
      setFinder(size - 7, 0);

      for (let i = 8; i < size - 8; i += 1) {
        res[6][i] = res[i][6] = 1;
        grid[6][i] = grid[i][6] = i % 2 === 0 ? 1 : 0;
      }
      if (ver.align.length >= 2) {
        const cp = ver.align[1];
        for (let dr = -2; dr <= 2; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            res[cp + dr][cp + dc] = 1;
            grid[cp + dr][cp + dc] = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (!dr && !dc) ? 1 : 0;
          }
        }
      }
      res[4 * ver.v + 9][8] = 1;
      grid[4 * ver.v + 9][8] = 1;
      for (let i = 0; i <= 8; i += 1) if (i !== 6) res[8][i] = res[i][8] = 1;
      for (let i = size - 8; i < size; i += 1) res[8][i] = 1;
      for (let i = size - 7; i < size; i += 1) res[i][8] = 1;

      let bitIdx = 0;
      let up = true;
      for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col -= 1;
        for (let i = 0; i < size; i += 1) {
          const r = up ? size - 1 - i : i;
          for (let dc = 0; dc < 2; dc += 1) {
            const c = col - dc;
            if (res[r][c]) continue;
            const bIdx = bitIdx >> 3;
            const bit = bIdx < stream.length ? (stream[bIdx] >> (7 - (bitIdx & 7))) & 1 : 0;
            bitIdx += 1;
            grid[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
          }
        }
        up = !up;
      }
      const fmt = bchFormatInfo(0);
      for (let i = 0; i < 15; i += 1) {
        const bit = (fmt >> i) & 1;
        if (i < 6) grid[i][8] = bit;
        else if (i < 8) grid[i + 1][8] = bit;
        else grid[size - 15 + i][8] = bit;
        if (i < 8) grid[8][size - 1 - i] = bit;
        else if (i < 9) grid[8][7] = bit;
        else grid[8][14 - i] = bit;
      }
      return grid;
    }

    function toSvg(text, opts) {
      const bg = (opts && opts.bg) || "#ffffff";
      const fg = (opts && opts.fg) || "#141820";
      const m = encodeBytes(text);
      const n = m.length;
      const q = 4;
      const t = n + q * 2;
      let paths = "";
      for (let r = 0; r < n; r += 1) {
        for (let c = 0; c < n; c += 1) {
          if (m[r][c] === 1) paths += `<rect x="${c + q}" y="${r + q}" width="1" height="1" />`;
        }
      }
      return `<svg viewBox="0 0 ${t} ${t}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect width="${t}" height="${t}" fill="${bg}"/><g fill="${fg}">${paths}</g></svg>`;
    }

    return { toSvg };
  })();

  // ---------------------------------------------------------------------------
  // State & DOM
  // ---------------------------------------------------------------------------
  const POLL_TIMEOUT_MS = 6000;
  const S1_KEYSTROKES = [
    { text: "z", delay: 110, cands: ["在", "这", "中", "只", "自"] },
    { text: "zh", delay: 135, cands: ["这", "中", "只", "之", "知"] },
    { text: "zhi", delay: 145, cands: ["只", "之", "知", "直", "指"] },
    { text: "zhi j", delay: 180, cands: ["直接", "指尖", "支架", "自己", "知己"] },
    { text: "zhi j s", delay: 160, cands: ["直接说", "直接算", "直接送", "自己说", "直接上"] },
    { text: "zhi j sh", delay: 135, cands: ["直接说", "直接上", "直接手", "直接书", "自己说"] },
    { text: "zhi j shu", delay: 145, cands: ["直接输", "直接书", "直接数", "自己输", "指尖输"] },
    { text: "zhi j shu r", delay: 165, cands: ["直接输入", "自己输入", "指尖输入", "直接收入", "直接书人"] },
    { text: "zhi j shu ru", delay: 145, cands: ["直接输入", "自己输入", "指尖输入", "直接输如", "直接书入"] },
    { text: "zhi j shu ru f", delay: 165, cands: ["直接输入法", "自己输入法", "指尖输入法", "直接输入发", "支架输入法"] },
  ];
  const S1_RERANK_FRAME = {
    text: "zhi j shu ru f",
    reranked: true,
    cands: ["知己输入法", "直接输入法", "自己输入法", "指尖输入法", "知己输如法"],
  };
  const S1_COMMIT_TEXT = "知己输入法";

  const state = {
    currentMod: 0,
    sidebarVisible: false,
    sidebarManualOverride: false,
    jumpStack: [],
    knownRanks: new Map(),
    apiOrigin: "",
    pollTimer: null,
    pollInFlight: false,
    lastCommentsSig: "",
    lastBoardSig: "",
    resizeRafId: 0,
    resetFocusTimer: null,
    slide06Hydrated: false,
    s1Phase: "idle",
    s1Timers: [],
    s1DoorWashTimer: null,
    hudHideTimer: null,
    hudHovering: false,
  };

  const dom = {
    shell: document.getElementById("stage-shell"),
    main: document.getElementById("stage-main"),
    stage: document.getElementById("deck-stage"),
    floatingHud: document.querySelector(".floating-hud"),
    mod1: document.getElementById("mod-1"),
    s1TypedText: document.getElementById("s1-typed-text"),
    s1Caret: document.getElementById("s1-caret"),
    s1ImePopup: document.getElementById("s1-ime-popup"),
    s1CandList: document.getElementById("s1-cand-list"),
    s1Subline: document.getElementById("s1-subline"),
    s1PortalQr: document.getElementById("s1-portal-qr"),
    s1PortalInfo: document.getElementById("s1-portal-info"),
    s1DoorWash: document.getElementById("s1-door-wash"),
    modules: Array.from(document.querySelectorAll(".module")),
    hudChapter: document.getElementById("hud-chapter-name"),
    hudLoopTag: document.getElementById("hud-loop-tag"),
    toggleMapBtn: document.getElementById("toggle-map-btn"),
    mapOverlay: document.getElementById("loop-map-overlay"),
    closeMapBtn: document.getElementById("close-map-btn"),
    topoNodes: Array.from(document.querySelectorAll(".topo-node")),
    jumpBackBtn: document.getElementById("jump-back-btn"),
    jumpBackLabel: document.getElementById("jump-back-label"),
    prevBtn: document.getElementById("prev-slide-btn"),
    nextBtn: document.getElementById("next-slide-btn"),
    toggleSidebarBtn: document.getElementById("toggle-sidebar-btn"),
    fullscreenBtn: document.getElementById("fullscreen-btn"),
    sidebar: document.getElementById("stage-right"),
    qrContainer: document.getElementById("qr-container"),
    playUrlText: document.getElementById("play-url-text"),
    copyUrlBtn: document.getElementById("copy-url-btn"),
    copyFeedback: document.getElementById("copy-url-feedback"),
    pollBadge: document.getElementById("poll-status-badge"),
    countBadge: document.getElementById("player-count-badge"),
    commentsBar: document.getElementById("recent-comments-bar"),
    commentsTrack: document.getElementById("recent-comments-track"),
    boardEmpty: document.getElementById("leaderboard-empty"),
    boardList: document.getElementById("leaderboard-list"),
    livePlayers: document.getElementById("live-total-players"),
    liveTopScore: document.getElementById("live-top-score"),
    liveTopRule: document.getElementById("live-top-rule"),
    qaTopScore: document.getElementById("qa-top-score"),
    qaTopName: document.getElementById("qa-top-name"),
    qaOnline: document.getElementById("qa-online"),
    qaMatchesMeta: document.getElementById("qa-matches-meta"),
    qaBoardSyncBadge: document.getElementById("qa-board-sync-badge"),
    qaFinalBoardEmpty: document.getElementById("qa-final-board-empty"),
    qaFinalBoardList: document.getElementById("qa-final-board-list"),
    qaFinalQr: document.getElementById("qa-final-qr"),
    openResetBtn: document.getElementById("open-reset-btn"),
    resetModal: document.getElementById("reset-modal"),
    closeResetBtn: document.getElementById("close-reset-btn"),
    cancelResetBtn: document.getElementById("cancel-reset-btn"),
    resetForm: document.getElementById("reset-form"),
    adminTokenInput: document.getElementById("admin-token-input"),
    resetErrorMsg: document.getElementById("reset-error-msg"),
  };

  // ---------------------------------------------------------------------------
  // Fixed 1920x1080 Uniform Scaling & Slide Navigation
  // ---------------------------------------------------------------------------
  function rescaleDeckStage() {
    if (!dom.main || !dom.stage) return;
    const rect = dom.main.getBoundingClientRect();
    const availW = Math.max(320, rect.width);
    const availH = Math.max(240, rect.height);
    const scale = Math.min(availW / STAGE_WIDTH, availH / STAGE_HEIGHT);
    const offsetX = (availW - STAGE_WIDTH * scale) / 2;
    const offsetY = (availH - STAGE_HEIGHT * scale) / 2;
    dom.stage.style.transform = `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px, 0) scale(${scale.toFixed(5)})`;
  }

  function setSidebarVisible(visible, isManual) {
    if (isManual) {
      state.sidebarManualOverride = true;
    }
    state.sidebarVisible = Boolean(visible);
    dom.sidebar.hidden = !state.sidebarVisible;
    dom.shell.classList.toggle("is-sidebar-hidden", !state.sidebarVisible);
    dom.toggleSidebarBtn.textContent = state.sidebarVisible ? "隐藏榜单" : "显示榜单";
    requestAnimationFrame(rescaleDeckStage);
  }

  function refreshJumpBackButton() {
    if (state.jumpStack.length === 0) {
      dom.jumpBackBtn.hidden = true;
      return;
    }
    const top = state.jumpStack[state.jumpStack.length - 1];
    dom.jumpBackLabel.textContent = top.note || `返回：${top.title}`;
    dom.jumpBackBtn.hidden = false;
  }

  function hydrateSlide06Images() {
    if (state.slide06Hydrated) return;
    const mod6 = document.getElementById("mod-6") || dom.modules[5];
    if (!mod6) return;
    const imgs = mod6.querySelectorAll("img[data-src]");
    if (!imgs.length) {
      state.slide06Hydrated = true;
      return;
    }
    imgs.forEach((img) => {
      const src = img.getAttribute("data-src");
      if (src) {
        img.setAttribute("src", src);
        img.removeAttribute("data-src");
      }
    });
    state.slide06Hydrated = true;
  }

  function scheduleRescale() {
    if (state.resizeRafId) return;
    state.resizeRafId = requestAnimationFrame(() => {
      state.resizeRafId = 0;
      rescaleDeckStage();
    });
  }

  // ---------------------------------------------------------------------------
  // Slide 01 Minimal Cursor + Pinyin Rerank Animation
  // ---------------------------------------------------------------------------
  function clearS1Timers() {
    while (state.s1Timers.length > 0) {
      clearTimeout(state.s1Timers.pop());
    }
  }

  function clearS1DoorWash() {
    if (state.s1DoorWashTimer !== null) {
      clearTimeout(state.s1DoorWashTimer);
      state.s1DoorWashTimer = null;
    }
    if (dom.s1DoorWash) {
      dom.s1DoorWash.classList.remove("is-flooding", "is-receding");
    }
  }

  function scheduleS1(fn, ms) {
    const id = setTimeout(() => {
      const i = state.s1Timers.indexOf(id);
      if (i !== -1) state.s1Timers.splice(i, 1);
      fn();
    }, ms);
    state.s1Timers.push(id);
  }

  function clearHudHideTimer() {
    if (state.hudHideTimer !== null) {
      clearTimeout(state.hudHideTimer);
      state.hudHideTimer = null;
    }
  }

  function setHudRevealed(revealed) {
    if (!dom.shell) return;
    dom.shell.classList.toggle("is-hud-revealed", Boolean(revealed));
  }

  function scheduleHudHide() {
    if (state.hudHideTimer !== null || state.hudHovering) return;
    state.hudHideTimer = setTimeout(() => {
      state.hudHideTimer = null;
      if (state.currentMod === 0 && !state.hudHovering) {
        setHudRevealed(false);
      }
    }, 1200);
  }

  function renderS1Candidates(cands, reranked) {
    if (!dom.s1CandList || !dom.s1ImePopup) return;
    const isReranked = Boolean(reranked);
    dom.s1ImePopup.classList.toggle("is-reranked", isReranked);
    dom.s1CandList.innerHTML = cands
      .map((word, idx) => {
        const classes = ["s1-cand-item"];
        if (idx === 0) classes.push("is-primary");
        if (idx === 0 && isReranked) classes.push("is-rerank-hit");
        const tag = idx === 0 && isReranked ? `<span class="s1-rerank-tag">个人重排</span>` : "";
        return `<li class="${classes.join(" ")}"><span class="s1-cand-idx">${idx + 1}</span><span class="s1-cand-word">${escapeHtml(word)}</span>${tag}</li>`;
      })
      .join("");
  }

  function resetSlide01() {
    clearS1Timers();
    clearS1DoorWash();
    state.s1Phase = "idle";
    if (dom.mod1) {
      dom.mod1.classList.remove("is-portal", "is-door-opening", "is-leaving-door");
    }
    if (dom.s1PortalInfo) {
      dom.s1PortalInfo.setAttribute("aria-hidden", "true");
    }
    if (dom.s1TypedText) {
      dom.s1TypedText.textContent = "";
      dom.s1TypedText.classList.remove("is-committed");
    }
    if (dom.s1Caret) {
      dom.s1Caret.classList.remove("is-typing", "is-committed");
    }
    if (dom.s1ImePopup) {
      dom.s1ImePopup.classList.remove("is-visible", "is-reranked");
      dom.s1ImePopup.setAttribute("aria-hidden", "true");
    }
    if (dom.s1CandList) {
      dom.s1CandList.innerHTML = "";
    }
    if (dom.s1Subline) {
      dom.s1Subline.classList.remove("is-visible");
    }
  }

  function commitSlide01(immediate) {
    if (dom.s1ImePopup) {
      dom.s1ImePopup.classList.remove("is-visible", "is-reranked");
      dom.s1ImePopup.setAttribute("aria-hidden", "true");
    }
    if (dom.s1TypedText) {
      dom.s1TypedText.textContent = S1_COMMIT_TEXT;
      dom.s1TypedText.classList.add("is-committed");
    }
    if (dom.s1Caret) {
      dom.s1Caret.classList.remove("is-typing");
      dom.s1Caret.classList.add("is-committed");
    }
    state.s1Phase = "done";
    if (immediate) {
      if (dom.s1Subline) dom.s1Subline.classList.add("is-visible");
    } else {
      scheduleS1(() => {
        if (state.currentMod === 0 && state.s1Phase === "done" && dom.s1Subline) {
          dom.s1Subline.classList.add("is-visible");
        }
      }, 220);
    }
  }

  function finishSlide01Immediate() {
    clearS1Timers();
    commitSlide01(true);
  }

  function playSlide01Sequence() {
    clearS1Timers();
    state.s1Phase = "typing";
    if (dom.s1TypedText) {
      dom.s1TypedText.classList.remove("is-committed");
      dom.s1TypedText.textContent = "";
    }
    if (dom.s1Caret) {
      dom.s1Caret.classList.remove("is-committed");
      dom.s1Caret.classList.add("is-typing");
    }
    if (dom.s1Subline) {
      dom.s1Subline.classList.remove("is-visible");
    }
    if (dom.s1ImePopup) {
      dom.s1ImePopup.classList.remove("is-reranked");
      dom.s1ImePopup.setAttribute("aria-hidden", "false");
    }

    let elapsed = 0;
    S1_KEYSTROKES.forEach((frame, idx) => {
      elapsed += frame.delay;
      scheduleS1(() => {
        if (state.currentMod !== 0 || state.s1Phase !== "typing") return;
        if (dom.s1TypedText) dom.s1TypedText.textContent = frame.text;
        renderS1Candidates(frame.cands, false);
        if (idx === 0 && dom.s1ImePopup) {
          dom.s1ImePopup.classList.add("is-visible");
        }
      }, elapsed);
    });

    elapsed += 500;
    scheduleS1(() => {
      if (state.currentMod !== 0 || state.s1Phase !== "typing") return;
      if (dom.s1TypedText) dom.s1TypedText.textContent = S1_RERANK_FRAME.text;
      renderS1Candidates(S1_RERANK_FRAME.cands, true);
    }, elapsed);

    elapsed += 720;
    scheduleS1(() => {
      if (state.currentMod !== 0 || state.s1Phase !== "typing") return;
      commitSlide01(false);
    }, elapsed);
  }

  function enterSlide01Portal() {
    clearS1Timers();
    if (dom.s1ImePopup) {
      dom.s1ImePopup.classList.remove("is-visible", "is-reranked");
      dom.s1ImePopup.setAttribute("aria-hidden", "true");
    }
    if (dom.s1TypedText) {
      dom.s1TypedText.textContent = S1_COMMIT_TEXT;
      dom.s1TypedText.classList.add("is-committed");
    }
    if (dom.s1Caret) {
      dom.s1Caret.classList.remove("is-typing");
      dom.s1Caret.classList.add("is-committed");
    }
    if (dom.s1Subline) {
      dom.s1Subline.classList.add("is-visible");
    }
    state.s1Phase = "portal";
    if (dom.mod1) {
      dom.mod1.classList.remove("is-door-opening");
      dom.mod1.classList.add("is-portal");
    }
    if (dom.s1PortalInfo) {
      dom.s1PortalInfo.setAttribute("aria-hidden", "false");
    }
  }

  function exitSlide01PortalToDone() {
    clearS1Timers();
    clearS1DoorWash();
    if (dom.mod1) {
      dom.mod1.classList.remove("is-portal", "is-door-opening");
    }
    if (dom.s1PortalInfo) {
      dom.s1PortalInfo.setAttribute("aria-hidden", "true");
    }
    if (dom.s1TypedText) {
      dom.s1TypedText.textContent = S1_COMMIT_TEXT;
      dom.s1TypedText.classList.add("is-committed");
    }
    if (dom.s1Caret) {
      dom.s1Caret.classList.remove("is-typing");
      dom.s1Caret.classList.add("is-committed");
    }
    if (dom.s1Subline) {
      dom.s1Subline.classList.add("is-visible");
    }
    state.s1Phase = "done";
  }

  function playSlide01DoorOpen() {
    clearS1Timers();
    clearS1DoorWash();
    state.s1Phase = "opening";
    if (dom.s1PortalInfo) {
      dom.s1PortalInfo.setAttribute("aria-hidden", "true");
    }
    if (dom.mod1) {
      dom.mod1.classList.add("is-door-opening");
    }
    scheduleS1(() => {
      if (state.currentMod !== 0 || state.s1Phase !== "opening") return;
      if (dom.s1DoorWash) {
        dom.s1DoorWash.classList.remove("is-receding");
        dom.s1DoorWash.classList.add("is-flooding");
      }
    }, 540);
    scheduleS1(() => {
      if (state.currentMod !== 0 || state.s1Phase !== "opening") return;
      navigateToModule(1, { direction: "forward", doorTransition: true });
    }, 1000);
  }

  function advanceSlide01Action() {
    if (state.s1Phase === "idle") {
      playSlide01Sequence();
    } else if (state.s1Phase === "typing") {
      finishSlide01Immediate();
    } else if (state.s1Phase === "done") {
      enterSlide01Portal();
    } else if (state.s1Phase === "portal") {
      playSlide01DoorOpen();
    } else if (state.s1Phase === "opening") {
      clearS1Timers();
      clearS1DoorWash();
      navigateToModule(1, { direction: "forward" });
    }
  }

  function syncSlide01CoverState(idx) {
    const isCover = idx === 0;
    if (dom.shell) dom.shell.classList.toggle("is-slide-1", isCover);
    if (document.body) document.body.classList.toggle("is-slide-1", isCover);
    clearHudHideTimer();
    if (!isCover) {
      state.hudHovering = false;
      setHudRevealed(false);
      clearS1Timers();
      state.s1Phase = "idle";
    } else {
      resetSlide01();
    }
  }

  function navigateToModule(targetIdx, { direction = "auto", recordJump = false, returnNote = "", doorTransition = false } = {}) {
    const idx = Math.max(0, Math.min(dom.modules.length - 1, targetIdx));
    if (idx === state.currentMod) return;

    const prevIdx = state.currentMod;
    const useDoorTransition = Boolean(doorTransition && prevIdx === 0 && idx === 1);

    clearS1Timers();
    if (!useDoorTransition) {
      clearS1DoorWash();
      if (dom.mod1) {
        dom.mod1.classList.remove("is-door-opening");
      }
    }

    if (recordJump) {
      const origin = dom.modules[prevIdx];
      state.jumpStack.push({
        modIdx: prevIdx,
        title: (origin && origin.dataset.title) || `0${prevIdx + 1}`,
        note: returnNote,
      });
      refreshJumpBackButton();
    }

    const forward = direction === "forward" || (direction === "auto" && idx > prevIdx);
    state.currentMod = idx;

    dom.modules.forEach((mod, i) => {
      mod.classList.remove("is-leaving-forward", "is-leaving-back", "is-leaving-door", "is-active");
      if (i === prevIdx) {
        if (useDoorTransition) {
          mod.classList.add("is-leaving-door");
        } else {
          mod.classList.add(forward ? "is-leaving-forward" : "is-leaving-back");
        }
      } else if (i === idx) {
        mod.classList.add("is-active");
      }
    });

    const active = dom.modules[idx];
    dom.hudChapter.textContent = active.dataset.title || `0${idx + 1}`;
    dom.hudLoopTag.textContent = active.dataset.loop || "";
    dom.topoNodes.forEach((n) => n.classList.toggle("is-current", Number(n.dataset.topo) === idx));

    if (idx === 5 || idx === 6) {
      hydrateSlide06Images();
    }

    syncSlide01CoverState(idx);

    if (useDoorTransition && dom.s1DoorWash) {
      if (state.s1DoorWashTimer !== null) {
        clearTimeout(state.s1DoorWashTimer);
        state.s1DoorWashTimer = null;
      }
      requestAnimationFrame(() => {
        if (!dom.s1DoorWash) return;
        dom.s1DoorWash.classList.remove("is-flooding");
        dom.s1DoorWash.classList.add("is-receding");
        state.s1DoorWashTimer = setTimeout(() => {
          state.s1DoorWashTimer = null;
          if (dom.s1DoorWash) {
            dom.s1DoorWash.classList.remove("is-receding");
          }
          if (dom.mod1 && state.currentMod !== 0) {
            dom.mod1.classList.remove("is-door-opening", "is-leaving-door");
          }
        }, 520);
      });
    }

    dom.prevBtn.disabled = idx === 0;
    dom.nextBtn.disabled = idx === dom.modules.length - 1;

    if (!state.sidebarManualOverride) {
      const shouldShowSidebar = idx >= INTERACTIVE_MOD_INDEX && idx < dom.modules.length - 1;
      if (shouldShowSidebar && !state.sidebarVisible) {
        setSidebarVisible(true, false);
      } else if (!shouldShowSidebar && state.sidebarVisible) {
        setSidebarVisible(false, false);
      }
    }
  }

  function popJumpBack() {
    if (state.jumpStack.length === 0) return false;
    const prev = state.jumpStack.pop();
    refreshJumpBackButton();
    navigateToModule(prev.modIdx, { direction: "back", recordJump: false });
    return true;
  }

  function setMapOverlayVisible(open) {
    dom.mapOverlay.hidden = !open;
  }

  // ---------------------------------------------------------------------------
  // Live Right Panel & Slide 01/07 Sync (QR + /api/arena/stats + Admin Reset)
  // ---------------------------------------------------------------------------
  function parseAllowedApiOrigin(override, epCfg) {
    if (!override || !/^https?:\/\//i.test(override)) return "";
    let parsed;
    try {
      parsed = new URL(override);
    } catch (_err) {
      return "";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    const targetOrigin = parsed.origin;
    const allow = new Set();
    if (window.location.origin && window.location.origin !== "null") {
      allow.add(window.location.origin);
    }
    const cfgRaw = String((epCfg && epCfg.api_origin) || "").trim();
    if (cfgRaw) {
      try {
        allow.add(new URL(cfgRaw).origin);
      } catch (_err) {
        // Ignore malformed configured origin
      }
    }
    const isLoopback =
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    if (isLoopback || allow.has(targetOrigin)) {
      return targetOrigin;
    }
    return "";
  }

  function resolveApiOrigin(epCfg) {
    const params = new URLSearchParams(window.location.search);
    const override = (params.get("api") || "").trim();
    if (override === "same") {
      return "";
    }
    const allowedOverride = parseAllowedApiOrigin(override, epCfg);
    if (allowedOverride) {
      return allowedOverride;
    }
    if (["localhost", "127.0.0.1", "47.122.111.202"].includes(window.location.hostname)) {
      return "";
    }
    return String((epCfg && epCfg.api_origin) || "").trim().replace(/\/+$/, "");
  }

  async function loadEndpointsConfig() {
    const params = new URLSearchParams(window.location.search);
    const override = (params.get("api") || "").trim();
    if (override === "same") {
      state.apiOrigin = "";
      return;
    }
    const host = window.location.hostname;
    const isKnownLocal = ["localhost", "127.0.0.1", "47.122.111.202"].includes(host);
    const isKnownProdAlias = ["rime.xn--0iv.gay", "rime.是.gay"].includes(host);
    if (override) {
      const quickAllowed = parseAllowedApiOrigin(
        override,
        (isKnownLocal || isKnownProdAlias) ? { api_origin: "https://47.122.111.202" } : {}
      );
      if (quickAllowed) {
        state.apiOrigin = quickAllowed;
        return;
      }
    }
    if (isKnownLocal) {
      state.apiOrigin = "";
      return;
    }
    if (isKnownProdAlias) {
      state.apiOrigin = "https://47.122.111.202";
      return;
    }
    try {
      const resp = await fetch("/static/arena/config/endpoints.json?v=1");
      const epCfg = resp.ok ? await resp.json() : {};
      state.apiOrigin = resolveApiOrigin(epCfg);
    } catch (_err) {
      state.apiOrigin = resolveApiOrigin({});
    }
  }

  function resolveQrTargetUrl() {
    const params = new URLSearchParams(window.location.search);
    if ((params.get("qr") || "").trim().toLowerCase() === "local") {
      return `${window.location.origin}/`;
    }
    return DEFAULT_QR_URL;
  }

  function initQrAndClipboard() {
    const playUrl = resolveQrTargetUrl();
    const svgMarkup = QR_ALGO.toSvg(playUrl);

    if (dom.qrContainer) {
      dom.qrContainer.innerHTML = svgMarkup;
    }
    if (dom.s1PortalQr) {
      dom.s1PortalQr.innerHTML = QR_ALGO.toSvg(playUrl, { bg: "#FAF7F0", fg: "#181A1F" });
    }
    if (dom.qaFinalQr) {
      dom.qaFinalQr.innerHTML = svgMarkup;
    }
    if (dom.playUrlText) {
      dom.playUrlText.textContent = playUrl;
    }

    if (dom.copyUrlBtn) {
      dom.copyUrlBtn.addEventListener("click", () => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard
            .writeText(playUrl)
            .then(() => {
              dom.copyFeedback.textContent = "已复制链接";
            })
            .catch(() => {
              dom.copyFeedback.textContent = playUrl;
            });
        } else {
          dom.copyFeedback.textContent = playUrl;
        }
      });
    }
  }

  function renderLeaderboard(payload) {
    const entries = Array.isArray(payload.leaderboard_top10) ? payload.leaderboard_top10 : [];
    const onlineCount = Number(payload.online_players ?? 0);
    const registeredCount = Number(payload.registered_players ?? entries.length);
    const activeRooms = Number(payload.active_rooms ?? 0);
    const completedMatches = Number(payload.completed_matches ?? 0);
    const topEntry = entries.length > 0 ? entries[0] : null;
    const topScore = topEntry ? Math.round(Number(topEntry.score ?? 0)) : 0;
    const champName = topEntry && topEntry.nickname ? String(topEntry.nickname) : "虚位以待";

    dom.countBadge.textContent = `在线 ${onlineCount} 人`;
    dom.pollBadge.textContent = "2.5s 同步中";
    dom.pollBadge.classList.remove("is-error");

    if (dom.livePlayers) dom.livePlayers.textContent = `${onlineCount} / ${registeredCount}`;
    if (dom.liveTopScore) dom.liveTopScore.textContent = String(topScore);
    if (dom.liveTopRule) dom.liveTopRule.textContent = topEntry && topEntry.nickname ? champName : "虚位以待";

    if (dom.qaTopScore) dom.qaTopScore.textContent = String(topScore);
    if (dom.qaTopName) dom.qaTopName.textContent = champName;
    if (dom.qaOnline) dom.qaOnline.textContent = `${onlineCount} / ${registeredCount}`;
    if (dom.qaMatchesMeta) {
      dom.qaMatchesMeta.textContent = (activeRooms > 0 || completedMatches > 0)
        ? `对局 ${activeRooms} 桌 · 完赛 ${completedMatches} 场`
        : "等待开局";
    }
    if (dom.qaBoardSyncBadge) {
      dom.qaBoardSyncBadge.textContent = "2.5s 自动同步";
      dom.qaBoardSyncBadge.classList.remove("is-error");
    }

    if (entries.length > 0 || activeRooms > 0 || completedMatches > 0) {
      const top3 = entries.slice(0, 3);
      const commentsSig = `${activeRooms}:${completedMatches}|` + top3
        .map((e, i) => `${i}:${e.player_id || ""}:${e.nickname || ""}:${Math.round(Number(e.score ?? 0))}`)
        .join("|");
      dom.commentsBar.hidden = false;
      if (commentsSig !== state.lastCommentsSig) {
        state.lastCommentsSig = commentsSig;
        const roomChip = `<span class="comment-chip">对局 ${activeRooms} 桌 · 完赛 ${completedMatches} 场</span>`;
        const topChips = top3
          .map((e, i) => `<span class="comment-chip"><strong>#${i + 1} ${escapeHtml(e.nickname || "匿名")}</strong> ${Math.round(Number(e.score ?? 0))}分</span>`)
          .join("");
        dom.commentsTrack.innerHTML = topChips ? `${roomChip} ${topChips}` : roomChip;
      }
    } else {
      dom.commentsBar.hidden = true;
      if (state.lastCommentsSig !== "") {
        state.lastCommentsSig = "";
        dom.commentsTrack.innerHTML = "";
      }
    }

    if (entries.length === 0) {
      dom.boardEmpty.hidden = false;
      dom.boardList.hidden = true;
      if (dom.qaFinalBoardEmpty) dom.qaFinalBoardEmpty.hidden = false;
      if (dom.qaFinalBoardList) dom.qaFinalBoardList.hidden = true;
      if (state.lastBoardSig !== "") {
        state.lastBoardSig = "";
        dom.boardList.innerHTML = "";
        if (dom.qaFinalBoardList) dom.qaFinalBoardList.innerHTML = "";
      }
      state.knownRanks.clear();
      return;
    }

    dom.boardEmpty.hidden = true;
    dom.boardList.hidden = false;
    if (dom.qaFinalBoardEmpty) dom.qaFinalBoardEmpty.hidden = true;
    if (dom.qaFinalBoardList) dom.qaFinalBoardList.hidden = false;

    const boardSig = entries
      .map((entry, idx) => {
        const rank = Number(entry.rank || idx + 1);
        return `${rank}:${entry.player_id || ""}:${entry.nickname || ""}:${Math.round(Number(entry.score ?? 0))}:${Number(entry.wins ?? 0)}:${Number(entry.losses ?? 0)}:${Number(entry.win_streak ?? 0)}:${Number(entry.bounty_coins ?? 0)}:${entry.status || ""}`;
      })
      .join("|");
    if (boardSig === state.lastBoardSig) {
      return;
    }
    state.lastBoardSig = boardSig;

    const nextKnown = new Map();
    const html = entries
      .map((entry, idx) => {
        const rank = Number(entry.rank || idx + 1);
        const id = entry.player_id || `${entry.nickname}-${idx}`;
        const prev = state.knownRanks.get(id);
        const isNew = prev === undefined || prev !== rank;
        nextKnown.set(id, rank);

        const rankClass = rank <= 3 ? ` rank-${rank}` : "";
        const wins = Number(entry.wins ?? 0);
        const losses = Number(entry.losses ?? 0);
        const streak = Number(entry.win_streak ?? 0);
        const bounty = Number(entry.bounty_coins ?? 0);
        const scoreVal = Math.round(Number(entry.score ?? 0));

        const tags = [`<span class="lb-rule-tag">${wins}胜 ${losses}负</span>`];
        if (streak > 0) tags.push(`<span class="lb-rule-tag">${streak}连胜</span>`);
        if (bounty > 0) tags.push(`<span class="lb-rule-tag">悬赏 ${bounty}</span>`);

        let badgeLabel = "";
        if (entry.status === "playing") badgeLabel = "激战中";
        else if (streak >= 2) badgeLabel = `${streak}连胜`;

        const badgeHtml = badgeLabel ? `<span class="lb-style">${escapeHtml(badgeLabel)}</span>` : "";
        const statusText = entry.status === "playing"
          ? "对局中"
          : entry.status === "offline"
          ? "离线"
          : "在线";

        return `
          <li class="lb-row${rankClass}${isNew && state.knownRanks.size > 0 ? " is-new" : ""}">
            <div class="lb-rank">${rank}</div>
            <div>
              <div class="lb-name-line">
                <span class="lb-nick">${escapeHtml(entry.nickname || "匿名")}</span>
                ${badgeHtml}
              </div>
              <div class="lb-tags">${tags.join("")}</div>
            </div>
            <div class="lb-score-col">
              <div class="lb-score">${scoreVal} 分</div>
              <div class="lb-sub">${statusText}</div>
            </div>
          </li>
        `;
      })
      .join("");
    state.knownRanks = nextKnown;
    dom.boardList.innerHTML = html;
    if (dom.qaFinalBoardList) {
      dom.qaFinalBoardList.innerHTML = entries
        .map((entry, idx) => {
          const rank = Number(entry.rank || idx + 1);
          const rankClass = rank <= 3 ? ` rank-${rank}` : "";
          const wins = Number(entry.wins ?? 0);
          const losses = Number(entry.losses ?? 0);
          const streak = Number(entry.win_streak ?? 0);
          const bounty = Number(entry.bounty_coins ?? 0);
          const scoreVal = Math.round(Number(entry.score ?? 0));

          const tags = [`<span class="s7-lb-tag">${wins}胜 ${losses}负</span>`];
          if (streak > 0) tags.push(`<span class="s7-lb-tag">${streak}连胜</span>`);
          if (bounty > 0) tags.push(`<span class="s7-lb-tag">悬赏 ${bounty}</span>`);

          let badgeLabel = "";
          if (entry.status === "playing") badgeLabel = "激战中";
          else if (streak >= 2) badgeLabel = `${streak}连胜`;
          const badgeHtml = badgeLabel ? `<span class="s7-lb-badge">${escapeHtml(badgeLabel)}</span>` : "";
          const statusText = entry.status === "playing"
            ? "对局中"
            : entry.status === "offline"
            ? "离线"
            : "在线";

          return `
            <li class="s7-lb-row${rankClass}">
              <div class="s7-lb-rank">${rank}</div>
              <div class="s7-lb-main">
                <div class="s7-lb-name-line">
                  <span class="s7-lb-nick">${escapeHtml(entry.nickname || "匿名")}</span>
                  ${badgeHtml}
                </div>
                <div class="s7-lb-tags">${tags.join("")}</div>
              </div>
              <div class="s7-lb-score-col">
                <div class="s7-lb-score">${scoreVal} 分</div>
                <div class="s7-lb-status">${statusText}</div>
              </div>
            </li>
          `;
        })
        .join("");
    }
  }

  function pollLeaderboard() {
    if (document.hidden || state.pollInFlight) return;
    state.pollInFlight = true;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), POLL_TIMEOUT_MS) : null;
    fetch(`${state.apiOrigin}/api/arena/stats`, controller ? { signal: controller.signal } : undefined)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(renderLeaderboard)
      .catch(() => {
        dom.pollBadge.textContent = "等待重连";
        dom.pollBadge.classList.add("is-error");
        if (dom.qaBoardSyncBadge) {
          dom.qaBoardSyncBadge.textContent = "等待重连";
          dom.qaBoardSyncBadge.classList.add("is-error");
        }
      })
      .finally(() => {
        if (timeoutId !== null) clearTimeout(timeoutId);
        state.pollInFlight = false;
      });
  }

  function initResetModal() {
    const open = () => {
      dom.resetModal.hidden = false;
      dom.resetErrorMsg.hidden = true;
      dom.adminTokenInput.value = "";
      if (state.resetFocusTimer !== null) {
        clearTimeout(state.resetFocusTimer);
      }
      state.resetFocusTimer = setTimeout(() => {
        state.resetFocusTimer = null;
        if (!dom.resetModal.hidden) dom.adminTokenInput.focus();
      }, 40);
    };
    const close = () => {
      if (state.resetFocusTimer !== null) {
        clearTimeout(state.resetFocusTimer);
        state.resetFocusTimer = null;
      }
      dom.resetModal.hidden = true;
    };
    dom.openResetBtn.addEventListener("click", open);
    dom.closeResetBtn.addEventListener("click", close);
    dom.cancelResetBtn.addEventListener("click", close);
    dom.resetModal.addEventListener("click", (e) => {
      if (e.target === dom.resetModal) close();
    });

    dom.resetForm.addEventListener("submit", (e) => {
      e.preventDefault();
      fetch(`${state.apiOrigin}/api/arena/admin/leaderboard/reset`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Token": dom.adminTokenInput.value.trim(),
        },
        body: JSON.stringify({ target: "arena", keep_bots: true }),
      })
        .then(async (r) => {
          if (!r.ok) {
            const err = await r.json().catch(() => ({}));
            throw new Error(err.detail || `清空失败 (${r.status})`);
          }
          return r.json();
        })
        .then(() => {
          close();
          pollLeaderboard();
        })
        .catch((err) => {
          dom.resetErrorMsg.textContent = err.message;
          dom.resetErrorMsg.hidden = false;
        });
    });
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initEvents() {
    window.addEventListener("resize", scheduleRescale);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.pollTimer) pollLeaderboard();
    });

    dom.prevBtn.addEventListener("click", () => navigateToModule(state.currentMod - 1, { direction: "back" }));
    dom.nextBtn.addEventListener("click", () => navigateToModule(state.currentMod + 1, { direction: "forward" }));
    dom.toggleSidebarBtn.addEventListener("click", () => setSidebarVisible(!state.sidebarVisible, true));
    dom.jumpBackBtn.addEventListener("click", popJumpBack);

    dom.toggleMapBtn.addEventListener("click", () => setMapOverlayVisible(dom.mapOverlay.hidden));
    dom.closeMapBtn.addEventListener("click", () => setMapOverlayVisible(false));
    dom.mapOverlay.addEventListener("click", (e) => {
      if (e.target === dom.mapOverlay) setMapOverlayVisible(false);
    });
    dom.topoNodes.forEach((n) =>
      n.addEventListener("click", () => {
        const target = Number(n.dataset.topo || 0);
        setMapOverlayVisible(false);
        navigateToModule(target, {
          recordJump: target !== state.currentMod,
          returnNote: `返回：${dom.modules[state.currentMod].dataset.title}`,
        });
      })
    );

    dom.fullscreenBtn.addEventListener("click", () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
      else document.exitFullscreen().catch(() => {});
    });

    if (dom.mod1) {
      dom.mod1.addEventListener("click", () => {
        if (!dom.resetModal.hidden || !dom.mapOverlay.hidden) return;
        if (state.currentMod === 0) advanceSlide01Action();
      });
    }

    document.addEventListener("mousemove", (e) => {
      if (state.currentMod !== 0) return;
      if (e.clientY < 64 || state.hudHovering) {
        clearHudHideTimer();
        setHudRevealed(true);
      } else if (dom.shell && dom.shell.classList.contains("is-hud-revealed")) {
        scheduleHudHide();
      }
    });

    if (dom.floatingHud) {
      dom.floatingHud.addEventListener("mouseenter", () => {
        state.hudHovering = true;
        clearHudHideTimer();
        if (state.currentMod === 0) setHudRevealed(true);
      });
      dom.floatingHud.addEventListener("mouseleave", () => {
        state.hudHovering = false;
        if (state.currentMod === 0) scheduleHudHide();
      });
    }

    document.addEventListener("keydown", (e) => {
      if (!dom.resetModal.hidden) {
        if (e.key === "Escape") dom.resetModal.hidden = true;
        return;
      }
      if (!dom.mapOverlay.hidden) {
        if (e.key === "Escape" || e.key === "m" || e.key === "M") {
          e.preventDefault();
          setMapOverlayVisible(false);
        }
        return;
      }
      if (["INPUT", "TEXTAREA"].includes(document.activeElement && document.activeElement.tagName)) return;

      if (e.key === "Escape" || e.key === "Backspace") {
        if (popJumpBack()) {
          e.preventDefault();
          return;
        }
      }
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        setMapOverlayVisible(true);
      } else if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        navigateToModule(state.currentMod + 1, { direction: "forward" });
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        if (state.currentMod === 0) {
          if (state.s1Phase === "opening") {
            clearS1Timers();
            clearS1DoorWash();
            if (dom.mod1) dom.mod1.classList.remove("is-door-opening");
            enterSlide01Portal();
          } else if (state.s1Phase === "portal") {
            exitSlide01PortalToDone();
          } else if (state.s1Phase === "done" || state.s1Phase === "typing") {
            resetSlide01();
          }
        } else {
          navigateToModule(state.currentMod - 1, { direction: "back" });
        }
      } else if (e.key === " ") {
        e.preventDefault();
        if (state.currentMod === 0) {
          advanceSlide01Action();
        } else {
          navigateToModule(state.currentMod + 1, { direction: "forward" });
        }
      } else if (e.key === "b" || e.key === "B") {
        setSidebarVisible(!state.sidebarVisible, true);
      } else if (e.key === "f" || e.key === "F") {
        dom.fullscreenBtn.click();
      }
    });
  }

  // Boot
  initQrAndClipboard();
  initResetModal();
  initEvents();

  dom.prevBtn.disabled = true;
  dom.nextBtn.disabled = dom.modules.length <= 1;
  dom.topoNodes.forEach((n) => n.classList.toggle("is-current", Number(n.dataset.topo) === 0));
  if (state.currentMod === 5 || state.currentMod === 6) {
    hydrateSlide06Images();
  }
  syncSlide01CoverState(state.currentMod);
  rescaleDeckStage();
  loadEndpointsConfig().then(() => {
    pollLeaderboard();
    state.pollTimer = setInterval(pollLeaderboard, POLL_INTERVAL_MS);
  });
})();
