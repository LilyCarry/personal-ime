import { createMapAdapter } from '/static/arena/art/map_adapter.js?v=3';
import { createTrackRenderer } from '/static/arena/art/track_renderer.js?v=6';
import { cardSvgIcon } from '/static/arena/art/props.js';
import { createCardVfxEngine } from '/static/arena/art/card_vfx.js?v=2';

const STORAGE_PROFILE_KEY = 'arena_profile_v1';
const STORAGE_GUIDE_KEY = 'arena_guide_done_v1';
const MAX_ACTIVE_STOCK = 5;
const ACTIVE_CAST_COOLDOWN_MS = 6000;
const TIER_RANK = { A: 1, S: 2, SS: 3, SSR: 4 };

const KB_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm']
];

const ZONES = {
  zone_left: {
    a: ['s', 'q', 'z'],
    s: ['a', 'd', 'w', 'x'],
    d: ['s', 'f', 'e', 'c'],
    f: ['d', 'g', 'r', 'v'],
    g: ['f', 'h', 't', 'b']
  },
  zone_right: {
    h: ['g', 'j', 'y', 'n'],
    j: ['h', 'k', 'u', 'm'],
    k: ['j', 'l', 'i'],
    l: ['k', 'o', 'p']
  },
  zone_vowels: {
    a: ['s', 'q', 'z'],
    e: ['w', 'r', 'd'],
    u: ['y', 'i', 'j'],
    i: ['u', 'o', 'k'],
    o: ['i', 'p', 'l']
  }
};

const FALLBACK_WORD_BANK = [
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

const FALLBACK_CHAOS_BANK = [
  { hanzi: '黑化肥发灰会挥发', syllables: ['hei', 'hua', 'fei', 'fa', 'hui', 'hui', 'hui', 'fa'] },
  { hanzi: '红鲤鱼与绿鲤鱼与驴', syllables: ['hong', 'li', 'yu', 'yu', 'lv', 'li', 'yu', 'yu', 'lv'] },
  { hanzi: '扁担长板凳宽', syllables: ['bian', 'dan', 'chang', 'ban', 'deng', 'kuan'] },
  { hanzi: '四是四十是十', syllables: ['si', 'shi', 'si', 'shi', 'shi', 'shi'] },
  { hanzi: '八百标兵奔北坡', syllables: ['ba', 'bai', 'biao', 'bing', 'ben', 'bei', 'po'] },
  { hanzi: '刘奶奶找牛奶奶', syllables: ['liu', 'nai', 'nai', 'zhao', 'niu', 'nai', 'nai'] }
];

const FALLBACK_CHAOS_CHUNKS = [
  ['撞', 'zhuang'],
  ['窗', 'chuang'],
  ['霜', 'shuang'],
  ['虐', 'nve'],
  ['略', 'lve'],
  ['窘', 'jiong'],
  ['穷', 'qiong'],
  ['熊', 'xiong'],
  ['蹿', 'cuan'],
  ['攥', 'zuan']
];

function buildShuffledIndices(len) {
  const arr = [];
  for (let i = 0; i < len; i++) arr.push(i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

const SWAP_PAIRS_FIVE = [
  ['q', 'p'],
  ['e', 'r'],
  ['d', 'f'],
  ['j', 'k'],
  ['u', 'i']
];

function pickFaultyRedKey(excludeKey) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const pool = letters.split('').filter((ch) => ch !== excludeKey);
  return pool[Math.floor(Math.random() * pool.length)] || 'q';
}

const GUIDE_SEQUENCE = ['p', 'a', 'o'];
const GUIDE_KEYS = ['p', 'a', 'o', 's', 'd'];

async function loadJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error('Failed to load ' + path);
  return res.json();
}

function makePlayerId() {
  return 'p_' + Math.random().toString(36).slice(2, 10);
}

function defaultProfile() {
  return {
    playerId: makePlayerId(),
    nickname: '',
    rolePref: 'auto',
    wins: 0,
    losses: 0,
    winStreak: 0,
    loseStreak: 0,
    score: 100,
    coins: 40,
    bountyCoins: 0,
    nextMatchBuffs: [],
    rank: 0,
    slots: {
      passives: [null, null, null, null],
      active: null
    }
  };
}

function loadProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
    if (!raw) return defaultProfile();
    const parsed = JSON.parse(raw);
    const base = defaultProfile();
    return {
      ...base,
      ...parsed,
      slots: {
        passives: Array.isArray(parsed.slots?.passives) ? parsed.slots.passives.slice(0, 4) : [null, null, null, null],
        active: parsed.slots?.active && Number(parsed.slots.active.stock ?? 1) > 0
          ? { id: parsed.slots.active.id, lv: 1, stock: Math.max(1, Number(parsed.slots.active.stock ?? 1)) }
          : null
      }
    };
  } catch {
    return defaultProfile();
  }
}

function saveProfile(profile) {
  try {
    localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

function hasGuideDone() {
  try {
    return localStorage.getItem(STORAGE_GUIDE_KEY) === '1';
  } catch {
    return false;
  }
}

function markGuideDone() {
  try {
    localStorage.setItem(STORAGE_GUIDE_KEY, '1');
  } catch {
    // Ignore storage quota errors
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function metersToS(meters, trackLen, finishS = 0.94) {
  const len = Math.max(10, Number(trackLen) || 80);
  const ratio = clamp(Number(meters || 0) / len, 0, 1);
  return 0.08 + ratio * Math.max(0.1, finishS - 0.08);
}

function resolveEndpoints(epCfg) {
  const params = new URLSearchParams(location.search);
  const override = (params.get('api') || '').trim();
  if (override === 'same') {
    return { apiOrigin: '', wsOrigin: '' };
  }
  if (/^https?:\/\//i.test(override)) {
    const cleanApi = override.replace(/\/+$/, '');
    return { apiOrigin: cleanApi, wsOrigin: cleanApi.replace(/^http/i, 'ws') };
  }
  if (['localhost', '127.0.0.1', '47.122.111.202'].includes(location.hostname)) {
    return { apiOrigin: '', wsOrigin: '' };
  }
  const apiOrigin = String(epCfg?.api_origin || '').trim().replace(/\/+$/, '');
  const rawWs = String(epCfg?.ws_origin || '').trim().replace(/\/+$/, '');
  const wsOrigin = rawWs || (apiOrigin ? apiOrigin.replace(/^http/i, 'ws') : '');
  return { apiOrigin, wsOrigin };
}

(async function bootstrap() {
  const epCfg = await loadJson('/static/arena/config/endpoints.json?v=1').catch(() => ({}));
  const { apiOrigin, wsOrigin } = resolveEndpoints(epCfg);

  const [publicCfgRes, mapCfg, themeCfg, wordBankCfg] = await Promise.all([
    loadJson(`${apiOrigin}/api/arena/public-config`).catch(async () => {
      const [rules, cardsObj] = await Promise.all([
        loadJson('/static/arena/config/rules.json?v=3'),
        loadJson('/static/arena/config/cards.json?v=2')
      ]);
      return { rules, cards: cardsObj.cards };
    }),
    loadJson('/static/arena/config/map_houde.json?v=2'),
    loadJson('/static/arena/config/theme.json?v=3'),
    loadJson('/static/arena/config/word_bank.json?v=1').catch(() => ({}))
  ]);

  const normalWordBank = Array.isArray(wordBankCfg?.normal) && wordBankCfg.normal.length
    ? wordBankCfg.normal
    : FALLBACK_WORD_BANK;
  const chaosWordBank = Array.isArray(wordBankCfg?.chaos) && wordBankCfg.chaos.length
    ? wordBankCfg.chaos
    : FALLBACK_CHAOS_BANK;
  const chaosChunks = Array.isArray(wordBankCfg?.chaos_chunks) && wordBankCfg.chaos_chunks.length
    ? wordBankCfg.chaos_chunks
    : FALLBACK_CHAOS_CHUNKS;

  function buildChaosWord() {
    if (Math.random() < 0.75) {
      return chaosWordBank[Math.floor(Math.random() * chaosWordBank.length)];
    }
    const count = 5 + Math.floor(Math.random() * 3);
    let hanzi = '';
    const syllables = [];
    for (let i = 0; i < count; i++) {
      const pair = chaosChunks[Math.floor(Math.random() * chaosChunks.length)];
      hanzi += pair[0];
      syllables.push(pair[1]);
    }
    return { hanzi, syllables };
  }

  const rulesCfg = publicCfgRes.rules;
  const cardsList = Array.isArray(publicCfgRes.cards) ? publicCfgRes.cards : [];
  const shopCatalog = Array.isArray(publicCfgRes.shop) ? publicCfgRes.shop : [];
  const cardById = Object.fromEntries(cardsList.map((c) => [c.id, c]));
  function getCardTierRank(cardOrId) {
    const card = typeof cardOrId === 'string' ? cardById[cardOrId] : cardOrId;
    return TIER_RANK[String(card?.tier || 'A').toUpperCase()] || 1;
  }
  const mapAdapter = createMapAdapter(mapCfg, themeCfg);
  const profile = loadProfile();

  // DOM Elements
  const wxBanner = document.getElementById('wx-banner');
  const btnWxClose = document.getElementById('btn-wx-close');
  const globalTickerLayer = document.getElementById('global-ticker-layer');
  const onlinePill = document.getElementById('online-pill');
  const wsStatusPill = document.getElementById('ws-status-pill');
  const views = {
    lobby: document.getElementById('view-lobby'),
    matching: document.getElementById('view-matching'),
    spectate: document.getElementById('view-spectate'),
    match: document.getElementById('view-match'),
    draft: document.getElementById('view-draft')
  };

  // Lobby DOM
  const nicknameInput = document.getElementById('nickname-input');
  const nickInputWrap = document.getElementById('nick-input-wrap');
  const nickError = document.getElementById('nick-error');
  const myRankBadge = document.getElementById('my-rank-badge');
  const roleButtons = Array.from(document.querySelectorAll('.role-btn'));
  const btnQuickPlay = document.getElementById('btn-quick-play');
  const btnOpenGuide = document.getElementById('btn-open-guide');
  const btnResetDeck = document.getElementById('btn-reset-deck');
  const myCoinPill = document.getElementById('my-coin-pill');
  const btnOpenShop = document.getElementById('btn-open-shop');
  const lobbyDeckPills = document.getElementById('lobby-deck-pills');
  const lobbyBoardList = document.getElementById('lobby-board-list');

  // Shop Modal DOM
  const modalShop = document.getElementById('modal-shop');
  const btnCloseShop = document.getElementById('btn-close-shop');
  const shopBalance = document.getElementById('shop-balance');
  const shopFeedback = document.getElementById('shop-feedback');
  const shopMegaphoneInput = document.getElementById('shop-megaphone-input');
  const btnSendMegaphone = document.getElementById('btn-send-megaphone');
  const shopBountySelect = document.getElementById('shop-bounty-select');
  const btnPlaceBounty = document.getElementById('btn-place-bounty');
  const shopItemsGrid = document.getElementById('shop-items-grid');

  // Matching DOM
  const matchingBadge = document.getElementById('matching-badge');
  const matchingTitle = document.getElementById('matching-title');
  const matchingSub = document.getElementById('matching-sub');
  const matchingVsBox = document.getElementById('matching-vs-box');
  const vsPoliceName = document.getElementById('vs-police-name');
  const vsThiefName = document.getElementById('vs-thief-name');
  const btnCancelMatch = document.getElementById('btn-cancel-match');

  // Spectate DOM
  const spectateTitle = document.getElementById('spectate-title');
  const specPoliceInfo = document.getElementById('spec-police-info');
  const specThiefInfo = document.getElementById('spec-thief-info');
  const spectateBanner = document.getElementById('spectate-banner');
  const specQueueStatus = document.getElementById('spec-queue-status');
  const specQueueHint = document.getElementById('spec-queue-hint');
  const btnQueueChallenge = document.getElementById('btn-queue-challenge');
  const btnCancelQueue = document.getElementById('btn-cancel-queue');
  const btnLeaveSpectate = document.getElementById('btn-leave-spectate');

  // Match DOM
  const matchRoleTag = document.getElementById('match-role-tag');
  const matchVsLabel = document.getElementById('match-vs-label');
  const matchComboEl = document.getElementById('match-combo');
  const matchAccEl = document.getElementById('match-acc');
  const btnQuitMatch = document.getElementById('btn-quit-match');
  const matchResultBanner = document.getElementById('match-result-banner');
  const matchHanzi = document.getElementById('match-hanzi');
  const matchToast = document.getElementById('match-toast');
  const matchSyllables = document.getElementById('match-syllables');
  const matchAutoFill = document.getElementById('match-auto-fill');
  const matchAutoText = document.getElementById('match-auto-text');
  const btnUseActive = document.getElementById('btn-use-active');
  const activeSkillName = document.getElementById('active-skill-name');
  const activeSkillCharge = document.getElementById('active-skill-charge');
  const matchKbRows = document.getElementById('match-kb-rows');

  // Draft DOM
  const draftStage = document.getElementById('draft-stage');
  const draftCardArena = document.getElementById('draft-card-arena');
  const draftPickBackdrop = document.getElementById('draft-pick-backdrop');
  const draftCardGrid = document.getElementById('draft-card-grid');
  const draftSlotDock = document.getElementById('draft-slot-dock');
  const draftBanner = document.getElementById('draft-banner');
  const draftCountdownFill = document.getElementById('draft-countdown-fill');
  const draftMiniKb = document.getElementById('draft-mini-kb');
  const draftStatusText = document.getElementById('draft-status-text');
  const draftActiveChoice = document.getElementById('draft-active-choice');
  const draftActiveChoiceTitle = document.getElementById('draft-active-choice-title');
  const btnDraftActiveMerge = document.getElementById('btn-draft-active-merge');
  const btnDraftActiveReplace = document.getElementById('btn-draft-active-replace');
  const btnDraftActiveCancel = document.getElementById('btn-draft-active-cancel');
  const btnDraftSkip = document.getElementById('btn-draft-skip');
  const btnDraftRematch = document.getElementById('btn-draft-rematch');
  const btnDraftLobby = document.getElementById('btn-draft-lobby');

  // Modals DOM
  const modalGuide = document.getElementById('modal-guide');
  const btnGuideSkip = document.getElementById('btn-guide-skip');
  const guideProgress = document.getElementById('guide-progress');
  const guidePoliceIcon = document.getElementById('guide-police-icon');
  const guideThiefIcon = document.getElementById('guide-thief-icon');
  const guidePrompt = document.getElementById('guide-prompt');
  const guideKeysEl = document.getElementById('guide-keys');

  const modalChallenge = document.getElementById('modal-challenge');
  const challengeBadge = document.getElementById('challenge-badge');
  const challengeTimerEl = document.getElementById('challenge-timer');
  const challengerRankEl = document.getElementById('challenger-rank');
  const challengerNameEl = document.getElementById('challenger-name');
  const challengerStatsEl = document.getElementById('challenger-stats');
  const challengeDescEl = document.getElementById('challenge-desc');
  const challengeBarFill = document.getElementById('challenge-bar-fill');
  const challengeActionsEl = document.getElementById('challenge-actions');
  const btnAcceptChallenge = document.getElementById('btn-accept-challenge');
  const btnDeclineChallenge = document.getElementById('btn-decline-challenge');

  // Decoupled Map Renderers sharing the same MapAdapter
  const lobbyRenderer = createTrackRenderer({
    canvas: document.getElementById('lobby-map-canvas'),
    mapAdapter,
    themeConfig: themeCfg
  });
  const spectateRenderer = createTrackRenderer({
    canvas: document.getElementById('spectate-canvas'),
    mapAdapter,
    themeConfig: themeCfg
  });
  const matchRenderer = createTrackRenderer({
    canvas: document.getElementById('match-canvas'),
    mapAdapter,
    themeConfig: themeCfg
  });

  // 3D Draft VFX Engine
  const draftVfx = createCardVfxEngine({
    stageEl: draftStage,
    arenaEl: draftCardArena,
    fxCanvas: document.getElementById('draft-fx-canvas'),
    rayCanvas: document.getElementById('draft-ray-canvas'),
    themeConfig: themeCfg
  });

  let currentView = 'lobby';
  let transientTimers = [];
  function addTimer(fn, ms) {
    const id = setTimeout(fn, ms);
    transientTimers.push(id);
    return id;
  }
  function clearTransientTimers() {
    transientTimers.forEach((id) => clearTimeout(id));
    transientTimers = [];
  }

  let floatingToastEl = null;
  let floatingToastTimer = null;
  function showToast(text) {
    if (!text) return;
    if (!floatingToastEl) {
      floatingToastEl = document.createElement('div');
      floatingToastEl.setAttribute('role', 'status');
      floatingToastEl.style.cssText = [
        'position:fixed',
        'top:14px',
        'left:50%',
        'transform:translateX(-50%)',
        'z-index:9999',
        'max-width:90vw',
        'padding:8px 14px',
        'border-radius:10px',
        'border:2px solid #18181B',
        'background:#FFFDF9',
        'color:#18181B',
        'font-size:13px',
        'font-weight:800',
        'box-shadow:0 6px 18px rgba(24,24,27,0.18)',
        'pointer-events:none',
        'text-align:center',
        'transition:opacity 0.18s ease'
      ].join(';');
      document.body.appendChild(floatingToastEl);
    }
    floatingToastEl.textContent = text;
    floatingToastEl.style.opacity = '1';
    floatingToastEl.style.display = 'block';
    if (floatingToastTimer) clearTimeout(floatingToastTimer);
    floatingToastTimer = setTimeout(() => {
      if (floatingToastEl) {
        floatingToastEl.style.opacity = '0';
        floatingToastEl.style.display = 'none';
      }
    }, 3200);
  }

  // 触感震动引擎：Android 22ms 短脉冲 + 节流防取消 + 首次手势抬起补震，iOS 17.4+ switch 触感兜底（全程无声）
  const iosHapticLabel = document.createElement('label');
  iosHapticLabel.setAttribute('aria-hidden', 'true');
  iosHapticLabel.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';
  const iosHapticSwitch = document.createElement('input');
  iosHapticSwitch.type = 'checkbox';
  iosHapticSwitch.setAttribute('switch', '');
  iosHapticSwitch.tabIndex = -1;
  iosHapticLabel.appendChild(iosHapticSwitch);
  document.body.appendChild(iosHapticLabel);

  let lastVibrateAt = 0;
  let pendingAndroidVibrateMs = 0;
  let pendingIosHaptic = false;

  function vibrateHit() {
    const ms = Number(rulesCfg.input_feedback?.vibrate_on_hit_ms ?? 22);
    if (ms <= 0) return;
    const now = performance.now();
    if (now - lastVibrateAt < 28) return;
    lastVibrateAt = now;
    if (typeof navigator.vibrate === 'function') {
      try {
        const ok = navigator.vibrate(ms);
        if (!ok) pendingAndroidVibrateMs = ms;
      } catch (_) {}
    } else {
      pendingIosHaptic = true;
    }
  }

  function flushPendingVibrate() {
    if (pendingAndroidVibrateMs > 0 && typeof navigator.vibrate === 'function') {
      const ms = pendingAndroidVibrateMs;
      pendingAndroidVibrateMs = 0;
      try { navigator.vibrate(ms); } catch (_) {}
    }
    if (pendingIosHaptic) {
      pendingIosHaptic = false;
      try { iosHapticLabel.click(); } catch (_) {}
    }
  }
  window.addEventListener('pointerup', flushPendingVibrate, { passive: true });
  window.addEventListener('touchend', flushPendingVibrate, { passive: true });

  function resizeActiveCanvases() {
    requestAnimationFrame(() => {
      if (currentView === 'lobby') lobbyRenderer.resize();
      if (currentView === 'spectate') spectateRenderer.resize();
      if (currentView === 'match') matchRenderer.resize(158);
      if (currentView === 'draft') draftVfx.resize();
    });
  }

  function showView(name) {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    currentView = name;
    if (globalTickerLayer) {
      globalTickerLayer.classList.toggle('is-in-match', name === 'match');
    }
    Object.entries(views).forEach(([k, el]) => el.classList.toggle('is-active', k === name));
    resizeActiveCanvases();
  }

  function syncSlotsFromServer(passivesMap, activeCardId, activeStock = null) {
    const passArr = [null, null, null, null];
    if (passivesMap && typeof passivesMap === 'object') {
      Object.entries(passivesMap).slice(0, 4).forEach(([id, lv], idx) => {
        passArr[idx] = { id, lv: Number(lv) || 1 };
      });
    }
    let nextActive = null;
    if (activeCardId && (typeof activeStock !== 'number' || activeStock > 0)) {
      const fallbackStock = profile.slots.active?.id === activeCardId
        ? Number(profile.slots.active?.stock ?? 1)
        : 1;
      nextActive = {
        id: activeCardId,
        lv: 1,
        stock: typeof activeStock === 'number' ? activeStock : fallbackStock
      };
    }
    profile.slots = {
      passives: passArr,
      active: nextActive
    };
    saveProfile(profile);
    renderLobbyDeck();
  }

  // ------------------------------------------------------------------
  // WebSocket 实时连线管理
  // ------------------------------------------------------------------
  const wsState = {
    ws: null,
    connected: false,
    reconnectAttempt: 0,
    reconnectTimer: null,
    onlineCount: 0,
    activeRoomsCount: 0,
    leaderboard: [],
    rooms: []
  };

  const BACKOFF_MS = rulesCfg.sync?.reconnect_backoff_ms || [500, 1000, 2000];

  function updateWsBadges() {
    onlinePill.textContent = `在线 ${wsState.onlineCount} 人`;
    wsStatusPill.classList.remove('is-online', 'is-offline');
    if (wsState.connected) {
      wsStatusPill.classList.add('is-online');
      wsStatusPill.textContent = wsState.activeRoomsCount > 0
        ? `已连线 · ${wsState.activeRoomsCount} 房激战`
        : '已连线 · 实时同步';
    } else {
      wsStatusPill.classList.add('is-offline');
      wsStatusPill.textContent = '重连中...';
    }
  }

  function sendWs(payload) {
    if (wsState.ws && wsState.ws.readyState === WebSocket.OPEN) {
      wsState.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function sendJoin() {
    return sendWs({
      type: 'join',
      player_id: profile.playerId,
      nickname: (profile.nickname || '').trim(),
      role_pref: profile.rolePref || 'auto'
    });
  }

  function connectWs() {
    if (wsState.reconnectTimer) {
      clearTimeout(wsState.reconnectTimer);
      wsState.reconnectTimer = null;
    }
    if (wsState.ws && (wsState.ws.readyState === WebSocket.OPEN || wsState.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsBase = wsOrigin || `${proto}//${location.host}`;
    const ws = new WebSocket(`${wsBase}/ws/arena`);
    wsState.ws = ws;

    ws.addEventListener('open', () => {
      wsState.connected = true;
      wsState.reconnectAttempt = 0;
      updateWsBadges();
      sendJoin();
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      handleServerMessage(msg);
    });

    const onCloseOrErr = () => {
      wsState.connected = false;
      wsState.ws = null;
      updateWsBadges();
      if (!wsState.reconnectTimer) {
        const delay = BACKOFF_MS[Math.min(wsState.reconnectAttempt, BACKOFF_MS.length - 1)] || 2000;
        wsState.reconnectAttempt += 1;
        wsState.reconnectTimer = setTimeout(connectWs, delay);
      }
    };

    ws.addEventListener('close', onCloseOrErr);
    ws.addEventListener('error', () => {
      try { ws.close(); } catch {}
    });
  }

  // ------------------------------------------------------------------
  // 微信提示条
  // ------------------------------------------------------------------
  if (/MicroMessenger/i.test(navigator.userAgent)) {
    wxBanner.classList.remove('is-hidden');
  }
  btnWxClose.addEventListener('click', () => {
    wxBanner.classList.add('is-hidden');
    resizeActiveCanvases();
  });

  // ------------------------------------------------------------------
  // 首次进入 3 键交互微引导
  // ------------------------------------------------------------------
  let guideStep = 0;
  function renderGuideStep() {
    const finished = guideStep >= GUIDE_SEQUENCE.length;
    guideProgress.textContent = `${Math.min(guideStep, 3)} / 3`;
    guidePoliceIcon.style.left = `${16 + guideStep * 18}%`;
    guideThiefIcon.style.left = `${76 + guideStep * 2}%`;

    const curKey = GUIDE_SEQUENCE[guideStep] || '';
    const nextKey = GUIDE_SEQUENCE[guideStep + 1] || '';

    if (finished) {
      guidePrompt.innerHTML = '<strong>手感就绪，进大厅起名开追！</strong>';
    } else {
      guidePrompt.innerHTML = `请点按下方高亮橙键：<strong id="guide-target-letter">${curKey.toUpperCase()}</strong>`;
    }

    guideKeysEl.innerHTML = '';
    GUIDE_KEYS.forEach((k) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'guide-key';
      btn.textContent = k.toUpperCase();
      if (k === curKey) btn.classList.add('is-target');
      else if (k === nextKey) btn.classList.add('is-next');
      else if (curKey === 'a' && k === 's') btn.classList.add('is-neighbor');

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (guideStep >= GUIDE_SEQUENCE.length) return;
        const ok = k === curKey || (curKey === 'a' && k === 's');
        if (!ok) return;
        vibrateHit();
        guideStep += 1;
        renderGuideStep();
        if (guideStep >= GUIDE_SEQUENCE.length) {
          markGuideDone();
          setTimeout(() => {
            modalGuide.classList.add('is-hidden');
          }, 560);
        }
      });
      guideKeysEl.appendChild(btn);
    });
  }

  function openGuide() {
    guideStep = 0;
    renderGuideStep();
    modalGuide.classList.remove('is-hidden');
  }

  btnGuideSkip.addEventListener('click', () => {
    markGuideDone();
    modalGuide.classList.add('is-hidden');
  });
  btnOpenGuide.addEventListener('click', openGuide);

  // ------------------------------------------------------------------
  // 大厅：必填昵称、阵营偏好、卡槽展示、实时服务器风云榜
  // ------------------------------------------------------------------
  const BUFF_LABELS = {
    start_rocket: '火箭+5m',
    full_charge: '满充能',
    first_shield: '免疫盾'
  };

  function updateCoinDisplay() {
    const c = Math.max(0, Number(profile.coins ?? 0));
    myCoinPill.textContent = `金币 ${c}`;
    shopBalance.textContent = `金币 ${c}`;
  }

  function renderLobbyDeck() {
    updateCoinDisplay();
    lobbyDeckPills.innerHTML = '';
    profile.slots.passives.forEach((slot, idx) => {
      const sp = document.createElement('span');
      sp.className = 'deck-pill' + (slot ? '' : ' is-empty');
      if (slot && cardById[slot.id]) {
        const c = cardById[slot.id];
        sp.textContent = slot.lv > 1 ? `${c.short_name}Lv${slot.lv}` : c.short_name;
      } else {
        sp.textContent = `被动${idx + 1}`;
      }
      lobbyDeckPills.appendChild(sp);
    });
    const act = document.createElement('span');
    act.className = 'deck-pill is-active-slot' + (profile.slots.active ? '' : ' is-empty');
    if (profile.slots.active && cardById[profile.slots.active.id]) {
      const stk = Number(profile.slots.active.stock ?? 0);
      act.textContent = stk > 0
        ? `${cardById[profile.slots.active.id].short_name} x${stk}`
        : cardById[profile.slots.active.id].short_name;
    } else {
      act.textContent = '主动位';
    }
    lobbyDeckPills.appendChild(act);

    (profile.nextMatchBuffs || []).forEach((bk) => {
      const b = document.createElement('span');
      b.className = 'deck-pill is-buff-slot';
      b.textContent = BUFF_LABELS[bk] || bk;
      lobbyDeckPills.appendChild(b);
    });
  }

  function updateRankBadge() {
    if (profile.winStreak > 0) {
      myRankBadge.textContent = `${profile.winStreak}连胜`;
      myRankBadge.style.background = '#FACC15';
    } else if (profile.wins + profile.losses > 0) {
      myRankBadge.textContent = `${profile.wins}胜${profile.losses}负`;
      myRankBadge.style.background = '#E7E5E4';
    } else if (profile.rank > 0) {
      myRankBadge.textContent = `#${profile.rank}`;
      myRankBadge.style.background = '#EDE6D6';
    } else {
      myRankBadge.textContent = '新秀';
      myRankBadge.style.background = '#EDE6D6';
    }
  }

  function ensureNickname() {
    const val = nicknameInput.value.trim();
    if (!val) {
      nickError.textContent = '请先输入自定义昵称（将显示在大屏与榜单）';
      nickError.classList.remove('is-hidden');
      nickInputWrap.classList.remove('is-invalid');
      void nickInputWrap.offsetWidth;
      nickInputWrap.classList.add('is-invalid');
      if (currentView !== 'lobby') showView('lobby');
      nicknameInput.focus();
      return false;
    }
    nickError.classList.add('is-hidden');
    nickInputWrap.classList.remove('is-invalid');
    profile.nickname = val;
    saveProfile(profile);
    sendJoin();
    return true;
  }

  let nickDebounceId = null;
  nicknameInput.value = profile.nickname || '';
  nicknameInput.addEventListener('input', () => {
    profile.nickname = nicknameInput.value.trim();
    if (profile.nickname) {
      nickError.classList.add('is-hidden');
      nickInputWrap.classList.remove('is-invalid');
    }
    saveProfile(profile);
    if (nickDebounceId) clearTimeout(nickDebounceId);
    nickDebounceId = setTimeout(() => {
      if (profile.nickname) sendJoin();
    }, 450);
  });
  nicknameInput.addEventListener('blur', () => {
    if (profile.nickname) sendJoin();
  });

  function syncRoleButtons() {
    roleButtons.forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.role === profile.rolePref);
    });
  }
  roleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      profile.rolePref = btn.dataset.role;
      saveProfile(profile);
      syncRoleButtons();
      if (profile.nickname) sendJoin();
    });
  });

  btnResetDeck.addEventListener('click', () => {
    profile.slots = { passives: [null, null, null, null], active: null };
    saveProfile(profile);
    renderLobbyDeck();
    sendWs({ type: 'reset_deck' });
  });

  let lastBoardSignature = '';
  function renderLeaderboard(force = false) {
    const entries = wsState.leaderboard || [];
    const sig = entries
      .map((p) => `${p.player_id}:${p.rank}:${p.score}:${p.bounty_coins || 0}:${p.win_streak}:${p.status}:${p.room_id || ''}:${p.is_bot ? 1 : 0}`)
      .join('|');
    if (!force && sig === lastBoardSignature) return;
    lastBoardSignature = sig;

    lobbyBoardList.innerHTML = '';
    if (!entries.length) {
      lobbyBoardList.innerHTML =
        '<div class="board-empty">当前服务器大厅暂无其他在线玩家或机器人。<br>点击上方「立刻开追」等待 3 秒将自动接入幽灵分身，或在后台创建陪跑机器人。</div>';
      return;
    }

    entries.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'board-row';
      const rankCls = p.rank <= 3 ? ` top${p.rank}` : '';
      const isSelf = p.player_id === profile.playerId;
      const isPlaying = p.status === 'playing' || p.status === 'drafting';
      const isOffline = p.status === 'offline';
      const aiBadge = p.is_bot ? '<span class="ai-bot-tag">AI</span>' : '';
      const selfBadge = isSelf ? '<span class="ai-bot-tag">我</span>' : '';
      const bountyBadge = Number(p.bounty_coins || 0) > 0
        ? `<span class="bounty-tag">悬赏+${p.bounty_coins}</span>`
        : '';

      let actionLabel = '空闲 · 约战';
      let actionCls = 'is-idle';
      if (isPlaying && p.room_id) {
        actionLabel = p.status === 'drafting' ? '抽卡中 · 观战' : '激战中 · 观战';
        actionCls = 'is-live';
      } else if (isSelf) {
        actionLabel = '我自己';
      } else if (isOffline) {
        actionLabel = '离线';
      }

      const subParts = [`${p.score}分`];
      if (p.win_streak > 0) subParts.push(`${p.win_streak}连胜`);
      else if (p.wins > 0) subParts.push(`${p.wins}胜`);

      row.innerHTML = `
        <div class="board-row-left">
          <span class="rank-num${rankCls}">#${p.rank}</span>
          <div class="player-meta">
            <span class="player-name">${escapeHtml(p.nickname)}${aiBadge}${selfBadge}${bountyBadge} · ${subParts.join(' · ')}</span>
          </div>
        </div>
        <span class="status-action-btn ${actionCls}">${actionLabel}</span>
      `;

      row.addEventListener('click', () => {
        if (isPlaying && p.room_id) {
          sendWs({ type: 'spectate', room_id: p.room_id });
          return;
        }
        if (isSelf || isOffline) return;
        if (!ensureNickname()) return;
        startDirectInvite(p);
      });
      lobbyBoardList.appendChild(row);
    });
  }

  // ------------------------------------------------------------------
  // 匹配 & 约战等待（服务端驱动）
  // ------------------------------------------------------------------
  function startQuickMatchmaking() {
    if (!ensureNickname()) return;
    if (!wsState.connected) {
      connectWs();
      nickError.textContent = '正在连接服务器，请稍候 1 秒重试...';
      nickError.classList.remove('is-hidden');
      return;
    }
    clearTransientTimers();
    showView('matching');
    matchingBadge.textContent = '雷达搜人中';
    matchingTitle.textContent = '正在匹配在线同学...';
    matchingSub.textContent = `偏好：${profile.rolePref === 'police' ? '警察' : (profile.rolePref === 'thief' ? '小偷' : '快速随机')} · 3秒无真人接入幽灵`;
    matchingVsBox.classList.add('is-hidden');

    sendWs({ type: 'queue', role_pref: profile.rolePref });
  }

  function startDirectInvite(targetPlayer) {
    if (!wsState.connected) return;
    clearTransientTimers();
    showView('matching');
    matchingBadge.textContent = '约战发出';
    matchingTitle.textContent = `正在向 #${targetPlayer.rank} ${targetPlayer.nickname} 发起约战...`;
    matchingSub.textContent = targetPlayer.is_bot ? '机器人正在应战...' : '等待对方确认接战（5秒内有效）';
    matchingVsBox.classList.add('is-hidden');
    sendWs({ type: 'challenge', target_id: targetPlayer.player_id });
  }

  btnQuickPlay.addEventListener('click', startQuickMatchmaking);
  btnCancelMatch.addEventListener('click', () => {
    clearTransientTimers();
    sendWs({ type: 'cancel_queue' });
    showView('lobby');
  });

  // ------------------------------------------------------------------
  // 2.5D 实时观战 + 排队踢馆（由服务端 room_tick 驱动）
  // ------------------------------------------------------------------
  const spectateState = {
    active: false,
    roomId: null,
    queued: false,
    queuePos: 0,
    trackLength: 80,
    thiefPosMeters: 14,
    policeName: '警察',
    thiefName: '小偷',
    policeS: 0.08,
    thiefS: 0.23,
    targetPoliceS: 0.08,
    targetThiefS: 0.23,
    remainSec: 60,
    policeKey: '',
    thiefKey: '',
    fxMode: 'normal',
    bananaS: null,
    thiefSlipping: false,
    thiefStumble: false,
    thiefPanic: 0,
    policeStumble: false,
    policeHitSeq: 0,
    thiefHitSeq: 0,
    lastServerPoliceHits: 0,
    lastServerThiefHits: 0
  };

  function renderSpectateQueueUi() {
    if (spectateState.queued) {
      specQueueStatus.textContent = `已预约踢馆 · 当前排在队列第 ${spectateState.queuePos} 位`;
      specQueueHint.textContent = '本局结束且胜者抽完肉鸽卡后，将弹出你的排名并向 TA 发起确认';
      btnQueueChallenge.classList.add('is-hidden');
      btnCancelQueue.classList.remove('is-hidden');
    } else {
      specQueueStatus.textContent = '当前可预约下局踢馆';
      specQueueHint.textContent = '点击预约后，待房内胜者抽完卡即发起 1v1 踢馆';
      btnQueueChallenge.classList.remove('is-hidden');
      btnCancelQueue.classList.add('is-hidden');
    }
  }

  function stepSpectate(dt, timeSec) {
    if (!spectateState.active) return;
    spectateState.remainSec = Math.max(0, spectateState.remainSec - dt);
    const k = clamp(dt * 10, 0, 1);
    spectateState.policeS += (spectateState.targetPoliceS - spectateState.policeS) * k;
    spectateState.thiefS += (spectateState.targetThiefS - spectateState.thiefS) * k;

    spectateRenderer.render({
      viewMode: 'spectate',
      match: {
        policeS: spectateState.policeS,
        thiefS: spectateState.thiefS,
        remainSec: spectateState.remainSec,
        finishMeters: Math.max(0, spectateState.trackLength - spectateState.thiefPosMeters),
        policeName: spectateState.policeName,
        thiefName: spectateState.thiefName,
        policeKey: spectateState.policeKey,
        thiefKey: spectateState.thiefKey,
        bananaS: spectateState.bananaS,
        thiefSlipping: spectateState.thiefSlipping,
        thiefStumble: spectateState.thiefStumble,
        thiefPanic: spectateState.thiefPanic,
        policeStumble: spectateState.policeStumble,
        policeHitSeq: spectateState.policeHitSeq,
        thiefHitSeq: spectateState.thiefHitSeq,
        fxMode: spectateState.fxMode
      }
    }, timeSec, dt);
  }

  btnQueueChallenge.addEventListener('click', () => {
    if (!ensureNickname()) return;
    if (!spectateState.roomId) return;
    sendWs({ type: 'queue_challenge', room_id: spectateState.roomId });
  });
  btnCancelQueue.addEventListener('click', () => {
    spectateState.queued = false;
    renderSpectateQueueUi();
  });
  btnLeaveSpectate.addEventListener('click', () => {
    spectateState.active = false;
    spectateState.roomId = null;
    clearTransientTimers();
    sendWs({ type: 'leave_spectate' });
    showView('lobby');
  });

  // ------------------------------------------------------------------
  // 20s 1v1 实战与 26 键虚拟键盘（服务端状态同步 + 60fps 平滑插值）
  // ------------------------------------------------------------------
  const match = {
    active: false,
    roomId: null,
    myRole: 'police',
    oppName: '对手',
    trackLength: 80,
    thiefPosMeters: 14,
    oppSlipping: false,
    policeS: 0.08,
    thiefS: 0.23,
    targetPoliceS: 0.08,
    targetThiefS: 0.23,
    remainSec: 60,
    wordIdx: 0,
    wordOrder: [],
    syllables: [],
    curS: 0,
    curC: 0,
    combo: 0,
    hits: 0,
    sentHits: 0,
    misses: 0,
    charge: 0,
    maxCharge: 8,
    activeStock: 0,
    activeCooldownUntil: 0,
    lastCdText: '',
    shieldCharges: 0,
    feverUntil: 0,
    blackoutUntil: 0,
    dialectUntil: 0,
    swapUntil: 0,
    swapPairs: null,
    faultyUntil: 0,
    faultyRedKey: '',
    stunnedUntil: 0,
    thiefSlipUntil: 0,
    myAllowBackUntil: 0,
    oppAllowBackUntil: 0,
    bananaS: null,
    myKeyBubble: '',
    oppKeyBubble: '',
    autoStartAt: 0,
    autoCompleteMs: 420,
    shakeCur: false,
    lastVisFlags: '',
    missStreak: 0,
    lastMissAt: 0,
    missLockUntil: 0,
    thiefStumble: false,
    thiefPanic: 0,
    policeStumble: false,
    policeHitSeq: 0,
    thiefHitSeq: 0,
    lastServerPoliceHits: 0,
    lastServerThiefHits: 0,
    lastTickAt: 0,
    panicLockTimer: null,
    keyMap: {}
  };

  function clearPanicLockTimer() {
    if (match.panicLockTimer) {
      clearTimeout(match.panicLockTimer);
      match.panicLockTimer = null;
    }
    matchKbRows.classList.remove('is-panic-locked');
  }

  function getPassiveLv(cardId) {
    const found = profile.slots.passives.find((s) => s && s.id === cardId);
    return found ? found.lv : 0;
  }

  function getSpeedMultiplier() {
    let bonus = 0;
    profile.slots.passives.forEach((slot) => {
      if (!slot) return;
      const card = cardById[slot.id];
      if (!card) return;
      const lvData = card.levels?.[String(slot.lv)] || {};
      bonus += Number(lvData.speed_bonus ?? 0.05);
    });
    const cap = Number(rulesCfg.roguelike?.speed_multiplier_cap || 2.2);
    return Math.min(cap, 1.0 + bonus);
  }

  function estimateHitMeters(wordDone, now) {
    if (now < match.stunnedUntil) return 0;
    let m = 0.52 * getSpeedMultiplier() + (wordDone ? 0.48 : 0);
    if (now < match.blackoutUntil || now < match.dialectUntil) {
      m *= 0.68;
    } else if (now < match.swapUntil || now < match.faultyUntil) {
      m *= 0.65;
    }
    if (now < match.feverUntil) {
      m *= 0.85;
    }
    return m;
  }

  function reconcileMatchPositions(msg, now) {
    const finS = mapAdapter.finishS || 0.94;
    const spanS = Math.max(0.1, finS - 0.08);
    const trackLen = Math.max(10, match.trackLength);
    const serverPoliceS = metersToS(msg.police_pos, trackLen, finS);
    const serverThiefS = metersToS(msg.thief_pos, trackLen, finS);

    const myIsPolice = match.myRole === 'police';
    if (typeof msg.police_hits === 'number') {
      if (!myIsPolice && msg.police_hits > match.lastServerPoliceHits) {
        match.policeHitSeq += Math.max(1, msg.police_hits - match.lastServerPoliceHits);
      }
      match.lastServerPoliceHits = msg.police_hits;
    }
    if (typeof msg.thief_hits === 'number') {
      if (myIsPolice && msg.thief_hits > match.lastServerThiefHits) {
        match.thiefHitSeq += Math.max(1, msg.thief_hits - match.lastServerThiefHits);
      }
      match.lastServerThiefHits = msg.thief_hits;
    }
    const serverMyHits = myIsPolice ? msg.police_hits : msg.thief_hits;
    const inFlightHits = typeof serverMyHits === 'number'
      ? Math.max(0, Math.min(6, match.sentHits - serverMyHits))
      : 0;
    const inFlightS = ((inFlightHits * estimateHitMeters(false, now) * 0.92) / trackLen) * spanS;
    const reconciledMyS = Math.min(finS, (myIsPolice ? serverPoliceS : serverThiefS) + inFlightS);

    const curTargetMyS = myIsPolice ? match.targetPoliceS : match.targetThiefS;
    const myBackAllowed = now < match.myAllowBackUntil;
    if (reconciledMyS >= curTargetMyS || myBackAllowed || (curTargetMyS - reconciledMyS) > 0.045) {
      if (myIsPolice) {
        match.targetPoliceS = reconciledMyS;
      } else {
        match.targetThiefS = reconciledMyS;
      }
    }

    const serverOppS = myIsPolice ? serverThiefS : serverPoliceS;
    const curTargetOppS = myIsPolice ? match.targetThiefS : match.targetPoliceS;
    const oppBackAllowed = now < match.oppAllowBackUntil || match.oppSlipping;
    if (serverOppS >= curTargetOppS || oppBackAllowed || (curTargetOppS - serverOppS) > 0.045) {
      if (myIsPolice) {
        match.targetThiefS = serverOppS;
      } else {
        match.targetPoliceS = serverOppS;
      }
    }
    if (myIsPolice) {
      match.targetPoliceS = Math.min(match.targetPoliceS, match.targetThiefS);
    }
  }

  function buildMatchKeyboard() {
    matchKbRows.innerHTML = '';
    match.keyMap = {};
    KB_ROWS.forEach((row, rIdx) => {
      const rEl = document.createElement('div');
      rEl.className = 'kb-row' + (rIdx === 1 ? ' row-mid' : (rIdx === 2 ? ' row-bot' : ''));
      row.forEach((letter) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vkey';
        btn.dataset.key = letter;
        btn.textContent = letter.toUpperCase();
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          btn.classList.add('is-pressed');
          handleKeyPress(letter);
        });
        const release = () => btn.classList.remove('is-pressed');
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointercancel', release);
        btn.addEventListener('pointerleave', release);
        match.keyMap[letter] = btn;
        rEl.appendChild(btn);
      });
      matchKbRows.appendChild(rEl);
    });
  }

  function getUnlockedNeighborSet(targetKey) {
    const set = new Set();
    ['zone_left', 'zone_right', 'zone_vowels'].forEach((zid) => {
      const lv = getPassiveLv(zid);
      if (lv > 0 && ZONES[zid] && ZONES[zid][targetKey]) {
        const list = ZONES[zid][targetKey];
        const limit = lv >= 2 ? list.length : Math.min(2, list.length);
        list.slice(0, limit).forEach((k) => set.add(k));
      }
    });
    return set;
  }

  function loadWord(idx, customWord = null) {
    let w = customWord;
    if (!w) {
      if (!match.wordOrder.length) {
        match.wordOrder = buildShuffledIndices(normalWordBank.length);
      }
      const mappedIdx = match.wordOrder[idx % match.wordOrder.length];
      w = normalWordBank[mappedIdx] || FALLBACK_WORD_BANK[0];
    }
    match.syllables = w.syllables.slice();
    match.curS = 0;
    match.curC = 0;
    match.autoStartAt = 0;
    matchHanzi.textContent = w.hanzi;
    renderSyllables();
    renderKeyboardVisuals();
  }

  function renderSyllables() {
    matchSyllables.innerHTML = '';
    match.syllables.forEach((syl, sIdx) => {
      const grp = document.createElement('span');
      grp.className = 'syl-group';
      for (let cIdx = 0; cIdx < syl.length; cIdx++) {
        const ch = document.createElement('span');
        ch.className = 'syl-ch';
        ch.textContent = syl[cIdx];
        if (sIdx < match.curS || (sIdx === match.curS && cIdx < match.curC)) {
          ch.classList.add('is-done');
        } else if (sIdx === match.curS && cIdx === match.curC) {
          ch.classList.add('is-cur');
          if (match.shakeCur) ch.classList.add('is-shake');
        }
        grp.appendChild(ch);
      }
      matchSyllables.appendChild(grp);
    });
  }

  function getTargetAndNext() {
    const curSyl = match.syllables[match.curS] || '';
    const target = curSyl[match.curC] || '';
    let next = '';
    if (match.curC + 1 < curSyl.length) {
      next = curSyl[match.curC + 1];
    } else if (match.curS + 1 < match.syllables.length) {
      next = match.syllables[match.curS + 1][0] || '';
    }
    return { target, next };
  }

  function renderKeyboardVisuals() {
    const now = performance.now();
    const isFever = now < match.feverUntil;
    const isBlackout = now < match.blackoutUntil;
    const isStunned = now < match.stunnedUntil;
    const isSwap = now < match.swapUntil && Array.isArray(match.swapPairs);
    const isFaulty = now < match.faultyUntil && Boolean(match.faultyRedKey);
    const { target, next } = getTargetAndNext();
    const neighbors = getUnlockedNeighborSet(target);

    matchKbRows.classList.toggle('is-total-blackout', isBlackout);
    matchKbRows.classList.toggle('is-banana-stun', isStunned);

    const swapMap = {};
    if (isSwap) {
      match.swapPairs.forEach(([a, b]) => {
        swapMap[a] = b;
        swapMap[b] = a;
      });
    }

    Object.entries(match.keyMap).forEach(([k, btn]) => {
      btn.classList.remove(
        'is-target',
        'is-neighbor',
        'is-next',
        'is-swap',
        'is-faulty-red',
        'is-blackout',
        'is-fever'
      );
      if (isBlackout) {
        btn.textContent = '';
        btn.classList.add('is-blackout');
        return;
      }

      const label = swapMap[k] ? swapMap[k].toUpperCase() : k.toUpperCase();
      btn.textContent = label;

      if (isFaulty && k === match.faultyRedKey) {
        btn.classList.add('is-faulty-red');
      } else if (isFever) {
        btn.classList.add('is-fever');
      } else if (k === target) {
        btn.classList.add('is-target');
      } else if (neighbors.has(k)) {
        btn.classList.add('is-neighbor');
      } else if (k === next) {
        btn.classList.add('is-next');
      }
      if (swapMap[k]) {
        btn.classList.add('is-swap');
      }
    });
  }

  function updateActiveSkillButton() {
    const act = profile.slots.active ? cardById[profile.slots.active.id] : null;
    if (!act || match.activeStock <= 0) {
      activeSkillName.textContent = '无主动道具';
      activeSkillCharge.textContent = '商城直购/赛后抽卡';
      btnUseActive.disabled = true;
      btnUseActive.classList.remove('is-ready');
      return;
    }
    activeSkillName.textContent = `${act.short_name} x${match.activeStock}`;
    const cdLeft = Math.max(0, match.activeCooldownUntil - performance.now());
    if (cdLeft > 0) {
      activeSkillCharge.textContent = `冷却 ${(cdLeft / 1000).toFixed(1)}s`;
      btnUseActive.disabled = true;
      btnUseActive.classList.remove('is-ready');
      return;
    }
    if (match.charge >= match.maxCharge) {
      activeSkillCharge.textContent = '点击释放 (耗1个)';
      btnUseActive.disabled = false;
      btnUseActive.classList.add('is-ready');
    } else {
      activeSkillCharge.textContent = `${match.charge}/${match.maxCharge} 连击`;
      btnUseActive.disabled = true;
      btnUseActive.classList.remove('is-ready');
    }
  }

  function advanceCursor() {
    const curSyl = match.syllables[match.curS] || '';
    match.curC += 1;
    let wordCompleted = false;
    if (match.curC >= curSyl.length) {
      match.curS += 1;
      match.curC = 0;
    }
    if (match.curS >= match.syllables.length) {
      match.wordIdx += 1;
      const inChaosWindow = performance.now() < match.dialectUntil;
      loadWord(match.wordIdx, inChaosWindow ? buildChaosWord() : null);
      wordCompleted = true;
    } else {
      const autoLv = getPassiveLv('auto_complete');
      if (autoLv > 0 && curSyl.length >= 2) {
        const lvCfg = cardById.auto_complete?.levels?.[String(autoLv)] || {};
        const trigRatio = Number(lvCfg.trigger_ratio ?? 0.5);
        match.autoCompleteMs = Number(lvCfg.complete_ms ?? 420);
        if (match.curC / curSyl.length >= trigRatio) {
          match.autoStartAt = performance.now();
        } else {
          match.autoStartAt = 0;
        }
      } else {
        match.autoStartAt = 0;
      }
      renderSyllables();
      renderKeyboardVisuals();
    }
    return wordCompleted;
  }

  function handleKeyPress(rawKey) {
    if (!match.active) return;
    const rawLower = rawKey.toLowerCase();
    if (!match.keyMap[rawLower]) return;

    const now = performance.now();
    if (!wsState.connected || (now - match.lastTickAt) > 3500) {
      matchToast.textContent = '网络同步中，正在重连...';
      showToast('网络同步中，正在重连...');
      return;
    }
    if (now < match.stunnedUntil) {
      matchToast.textContent = '踩到香蕉皮! 强制失控打滑中...';
      return;
    }

    if (now < match.missLockUntil) {
      match.shakeCur = true;
      renderSyllables();
      matchToast.textContent = `手慌卡顿 ${((match.missLockUntil - now) / 1000).toFixed(2)}s`;
      return;
    }

    if (now < match.faultyUntil && match.faultyRedKey && getPassiveLv('debounce_shield') === 0) {
      if (rawLower === match.faultyRedKey) {
        match.faultyRedKey = '';
        renderKeyboardVisuals();
        matchToast.textContent = '红键已消(不算进度)，快回目标键!';
        return;
      }
      match.shakeCur = true;
      renderSyllables();
      matchToast.textContent = `坏键盘! 先点红键 [${match.faultyRedKey.toUpperCase()}] 再回来打`;
      return;
    }

    let letter = rawLower;
    if (now < match.swapUntil && Array.isArray(match.swapPairs)) {
      for (const [a, b] of match.swapPairs) {
        if (letter === a) { letter = b; break; }
        if (letter === b) { letter = a; break; }
      }
    }

    const isFever = now < match.feverUntil;
    const { target } = getTargetAndNext();
    const neighbors = getUnlockedNeighborSet(target);

    let skipStep = false;
    if (getPassiveLv('forgive_vowel') > 0 && match.curC >= 1 && match.curS + 1 < match.syllables.length) {
      const nextIni = match.syllables[match.curS + 1][0];
      if (letter === nextIni) skipStep = true;
    }

    let fuzzyStep = false;
    if (getPassiveLv('fuzzy_pinyin') > 0 && (target === 'h' || target === 'g')) {
      const nextCh = (match.syllables[match.curS] || '')[match.curC + 1] || '';
      if (letter === nextCh) fuzzyStep = true;
    }

    const naturalHit = isFever || letter === target || neighbors.has(letter) || skipStep || fuzzyStep;
    let shieldAbsorbed = false;
    if (!naturalHit && match.shieldCharges > 0) {
      match.shieldCharges -= 1;
      shieldAbsorbed = true;
    }
    const hit = naturalHit || shieldAbsorbed;
    let wordDone = false;

    if (hit) {
      vibrateHit();
      match.missStreak = 0;
      match.hits += 1;
      match.sentHits += 1;
      if (match.myRole === 'police') {
        match.policeHitSeq += 1;
      } else {
        match.thiefHitSeq += 1;
      }
      match.combo += 1;
      match.shakeCur = false;
      const chargeGain = fuzzyStep ? 2 : 1;
      match.charge = Math.min(match.maxCharge, match.charge + chargeGain);
      match.myKeyBubble = letter.toUpperCase();

      if (shieldAbsorbed) {
        wordDone = advanceCursor();
        matchToast.textContent = `去抖盾反将错按转为推进 (余${match.shieldCharges}次)`;
      } else if (skipStep) {
        match.curS += 1;
        match.curC = 1;
        if (match.curS >= match.syllables.length) {
          match.wordIdx += 1;
          loadWord(match.wordIdx);
          wordDone = true;
        } else {
          renderSyllables();
          renderKeyboardVisuals();
        }
        matchToast.textContent = '宽容省键简拼飞跃!';
      } else if (fuzzyStep) {
        wordDone = advanceCursor();
        if (!wordDone) wordDone = advanceCursor();
        matchToast.textContent = '模糊音免罚+充能!';
      } else {
        wordDone = advanceCursor();
        matchToast.textContent = neighbors.has(letter) && letter !== target ? '邻键绿区生效!' : '命中推进!';
      }

      const finS = mapAdapter.finishS || 0.94;
      const spanS = Math.max(0.1, finS - 0.08);
      const stepM = estimateHitMeters(wordDone, now) * 0.92;
      const optimisticStep = (stepM / Math.max(10, match.trackLength)) * spanS;
      if (match.myRole === 'police') {
        match.targetPoliceS = Math.min(finS, match.targetPoliceS + optimisticStep);
        match.targetPoliceS = Math.min(match.targetPoliceS, match.targetThiefS);
      } else {
        match.targetThiefS = Math.min(finS, match.targetThiefS + optimisticStep);
      }

      if (now < match.faultyUntil && getPassiveLv('debounce_shield') === 0) {
        const nextInfo = getTargetAndNext();
        match.faultyRedKey = pickFaultyRedKey(nextInfo.target);
        renderKeyboardVisuals();
      }
    } else {
      match.misses += 1;
      match.combo = 0;
      match.shakeCur = true;

      const penaltyMap = rulesCfg.miss_penalty || {};
      const fallbackPenalty = match.myRole === 'thief'
        ? { base_sec: 0.25, step_sec: 0.085, max_sec: 0.50, decay_sec: 3.0 }
        : { base_sec: 0, step_sec: 0, max_sec: 0, decay_sec: 3.0 };
      const pCfg = penaltyMap[match.myRole] || fallbackPenalty;
      const baseSec = Number(pCfg.base_sec ?? fallbackPenalty.base_sec);
      const stepSec = Number(pCfg.step_sec ?? fallbackPenalty.step_sec);
      const maxSec = Number(pCfg.max_sec ?? fallbackPenalty.max_sec);
      const decaySec = Number(pCfg.decay_sec ?? fallbackPenalty.decay_sec);

      if (match.lastMissAt > 0 && (now - match.lastMissAt) > decaySec * 1000) {
        match.missStreak = 0;
      }
      match.missStreak += 1;
      match.lastMissAt = now;

      const lockSec = (baseSec > 0 && maxSec > 0)
        ? Math.min(maxSec, baseSec + (match.missStreak - 1) * stepSec)
        : 0;

      if (lockSec > 0) {
        match.missLockUntil = now + lockSec * 1000;
        matchKbRows.classList.remove('is-panic-locked');
        void matchKbRows.offsetWidth;
        matchKbRows.classList.add('is-panic-locked');
        if (match.panicLockTimer) {
          clearTimeout(match.panicLockTimer);
        }
        match.panicLockTimer = setTimeout(() => {
          match.panicLockTimer = null;
          matchKbRows.classList.remove('is-panic-locked');
        }, Math.ceil(lockSec * 1000));
        matchToast.textContent = `手慌失误 x${match.missStreak} · 卡顿 ${lockSec.toFixed(2)}s`;
      } else {
        matchToast.textContent = '敲错了，点亮橙键继续';
      }
      renderSyllables();
    }

    sendWs({
      type: 'input',
      key: letter,
      hit,
      word_done: wordDone
    });

    const total = Math.max(1, match.hits + match.misses);
    matchComboEl.textContent = String(match.combo);
    matchAccEl.textContent = Math.round((match.hits / total) * 100) + '%';
    updateActiveSkillButton();
  }

  btnUseActive.addEventListener('click', () => {
    const now = performance.now();
    if (
      !match.active
      || !profile.slots.active
      || match.activeStock <= 0
      || match.charge < match.maxCharge
      || now < match.activeCooldownUntil
    ) {
      return;
    }
    const actId = profile.slots.active.id;
    match.charge = 0;
    match.activeStock = Math.max(0, match.activeStock - 1);
    if (match.activeStock <= 0) {
      profile.slots.active = null;
    } else {
      profile.slots.active.stock = match.activeStock;
    }
    saveProfile(profile);
    renderLobbyDeck();
    match.activeCooldownUntil = now + ACTIVE_CAST_COOLDOWN_MS;
    match.lastCdText = '';
    updateActiveSkillButton();

    sendWs({ type: 'cast_active', card_id: actId });

    if (actId === 'ai_instant_word') {
      match.wordIdx += 2;
      loadWord(match.wordIdx);
      matchToast.textContent = 'AI 瞬秒 2 词火箭冲刺 11m!';
    }
  });

  function beginLiveMatch(msg) {
    clearTransientTimers();
    clearPanicLockTimer();
    const myRole = msg.role === 'thief' ? 'thief' : 'police';
    const trackLen = Number(msg.track_length || rulesCfg.match?.track_length_meters || 80);
    const finS = mapAdapter.finishS || 0.94;
    const pS = metersToS(msg.police_pos ?? 0, trackLen, finS);
    const tS = metersToS(msg.thief_pos ?? 14, trackLen, finS);
    const oppName = myRole === 'police' ? (msg.thief_name || '对手') : (msg.police_name || '对手');
    const shieldLv = getPassiveLv('debounce_shield');
    const shieldMax = shieldLv > 0 ? Number(cardById.debounce_shield?.levels?.[String(shieldLv)]?.miss_shield_charges ?? shieldLv * 2) : 0;

    match.active = true;
    match.roomId = msg.room_id;
    match.myRole = myRole;
    match.oppName = oppName;
    match.trackLength = trackLen;
    match.thiefPosMeters = Number(msg.thief_pos ?? 14);
    match.oppSlipping = false;
    match.policeS = pS;
    match.thiefS = tS;
    match.targetPoliceS = pS;
    match.targetThiefS = tS;
    match.remainSec = Number(msg.remain_sec ?? msg.duration_sec ?? rulesCfg.match?.round_duration_sec ?? 60);
    match.wordOrder = buildShuffledIndices(normalWordBank.length);
    match.wordIdx = 0;
    match.combo = 0;
    match.hits = 0;
    match.sentHits = myRole === 'police' ? Number(msg.police_hits ?? 0) : Number(msg.thief_hits ?? 0);
    match.misses = 0;
    match.charge = msg.start_full_charge ? match.maxCharge : 0;
    match.activeStock = typeof msg.active_stock === 'number'
      ? Math.max(0, msg.active_stock)
      : Number(profile.slots.active?.stock ?? 0);
    if (match.activeStock <= 0) {
      profile.slots.active = null;
    } else if (profile.slots.active) {
      profile.slots.active.stock = match.activeStock;
    }
    match.activeCooldownUntil = 0;
    match.lastCdText = '';
    match.shieldCharges = shieldMax;
    match.feverUntil = 0;
    match.blackoutUntil = 0;
    match.dialectUntil = 0;
    match.swapUntil = 0;
    match.swapPairs = null;
    match.faultyUntil = 0;
    match.faultyRedKey = '';
    match.stunnedUntil = 0;
    match.thiefSlipUntil = 0;
    match.myAllowBackUntil = 0;
    match.oppAllowBackUntil = 0;
    match.bananaS = null;
    match.myKeyBubble = '';
    match.oppKeyBubble = '';
    match.lastVisFlags = '';
    match.missStreak = 0;
    match.lastMissAt = 0;
    match.missLockUntil = 0;
    match.thiefStumble = false;
    match.thiefPanic = 0;
    match.policeStumble = false;
    match.policeHitSeq = 0;
    match.thiefHitSeq = 0;
    match.lastServerPoliceHits = Number(msg.police_hits ?? 0);
    match.lastServerThiefHits = Number(msg.thief_hits ?? 0);
    match.lastTickAt = performance.now();

    matchRoleTag.textContent = myRole === 'police' ? '我是警察' : '我是小偷';
    matchRoleTag.classList.toggle('is-thief', myRole === 'thief');
    matchVsLabel.textContent = (myRole === 'police' ? '追击 ' : '甩开 ') + oppName;
    matchComboEl.textContent = '0';
    matchAccEl.textContent = '100%';
    matchToast.textContent = msg.has_first_shield ? '首击免疫盾就绪，冲过黑白格终点!' : '冲过黑白格终点即逃脱!';
    matchResultBanner.classList.add('is-hidden');
    matchAutoFill.style.width = '0%';
    matchAutoText.textContent = getPassiveLv('auto_complete') > 0 ? '极速读条补全就绪' : '读条补全(抽卡解锁)';

    loadWord(match.wordIdx);
    updateActiveSkillButton();
    showView('match');
  }

  function applyServerChaosEvent(msg, now) {
    const cid = msg.card_id;
    const isMine = msg.by === match.myRole;
    if (isMine && 'caster_active_stock' in msg) {
      match.activeStock = Math.max(0, Number(msg.caster_active_stock));
      if (!msg.caster_active_card || match.activeStock <= 0) {
        profile.slots.active = null;
      } else {
        profile.slots.active = { id: msg.caster_active_card, lv: 1, stock: match.activeStock };
      }
      saveProfile(profile);
      renderLobbyDeck();
      updateActiveSkillButton();
    }
    if (cid === 'shared_fever') {
      match.feverUntil = now + 5500;
      matchToast.textContent = isMine ? '全场无双 5.5s! 爆发递减控速' : `${match.oppName} 开启全场无双!`;
      renderKeyboardVisuals();
      return;
    }
    if (msg.blocked_by_shield) {
      if (isMine) {
        matchToast.textContent = '对手有首击免疫盾，本次干扰被挡下!';
      } else {
        matchToast.textContent = '首击免疫盾替你挡下一次干扰!';
      }
      return;
    }
    if (isMine) {
      if (cid === 'banana_peel') {
        match.bananaS = Math.min(mapAdapter.finishS || 0.94, (match.myRole === 'police' ? match.thiefS : match.policeS) + 0.012);
        match.oppSlipping = true;
        match.oppAllowBackUntil = now + 1000;
        addTimer(() => { match.oppSlipping = false; }, 4000);
        matchToast.textContent = '丢出强控香蕉皮! 对手击退并定身 4s';
      } else if (cid === 'ai_instant_word') {
        matchToast.textContent = 'AI 瞬秒 2 词火箭冲刺 11m!';
      } else {
        matchToast.textContent = '已向对手释放强力干扰!';
      }
      return;
    }

    if (cid === 'blackout_caps') {
      match.blackoutUntil = now + 5500;
      matchToast.textContent = `${match.oppName} 触发全黑无边框 5.5s!`;
    } else if (cid === 'key_swap') {
      match.swapPairs = SWAP_PAIRS_FIVE;
      match.swapUntil = now + 6000;
      matchToast.textContent = `${match.oppName} 打乱了你 5 组键帽 6s!`;
    } else if (cid === 'banana_peel') {
      const myS = match.myRole === 'police' ? match.policeS : match.thiefS;
      match.bananaS = Math.min(mapAdapter.finishS || 0.94, myS + 0.01);
      match.stunnedUntil = now + 4000;
      match.thiefSlipUntil = now + 4000;
      match.myAllowBackUntil = now + 1000;
      matchToast.textContent = `${match.oppName} 甩出香蕉皮! 击退并强制打滑 4s`;
    } else if (cid === 'faulty_key') {
      if (getPassiveLv('debounce_shield') > 0) {
        matchToast.textContent = '去抖盾彻底免疫对方坏键盘!';
      } else {
        const curInfo = getTargetAndNext();
        match.faultyUntil = now + 6000;
        match.faultyRedKey = pickFaultyRedKey(curInfo.target);
        matchToast.textContent = `${match.oppName} 传染坏键盘 6s! 先点红键再打`;
      }
    } else if (cid === 'dialect_drop') {
      match.dialectUntil = now + 5000;
      loadWord(match.wordIdx, buildChaosWord());
      matchToast.textContent = `${match.oppName} 空投乱字怪句 + 减速 5s!`;
    } else if (cid === 'ai_instant_word') {
      matchToast.textContent = `${match.oppName} 触发 AI 秒词火箭冲刺 11m!`;
    }
    renderKeyboardVisuals();
  }

  function stepMatch(dt, timeSec) {
    if (!match.active) return;
    const now = performance.now();
    match.remainSec = Math.max(0, match.remainSec - dt);

    const lerpAlpha = 1 - Math.exp(-Math.max(0.001, dt) * 11);
    match.policeS += (match.targetPoliceS - match.policeS) * lerpAlpha;
    match.thiefS += (match.targetThiefS - match.thiefS) * lerpAlpha;

    if (match.autoStartAt > 0 && getPassiveLv('auto_complete') > 0 && now >= match.stunnedUntil) {
      const p = Math.min(1, (now - match.autoStartAt) / Math.max(120, match.autoCompleteMs));
      matchAutoFill.style.width = `${Math.round(p * 100)}%`;
      if (p >= 1) {
        if (!wsState.connected || (now - match.lastTickAt) > 3500) {
          matchToast.textContent = '网络同步中，正在重连...';
          showToast('网络同步中，正在重连...');
        } else {
          match.autoStartAt = 0;
          matchAutoFill.style.width = '0%';
          match.wordIdx += 1;
          const inChaosWindow = now < match.dialectUntil;
          loadWord(match.wordIdx, inChaosWindow ? buildChaosWord() : null);
          match.sentHits += 1;
          if (match.myRole === 'police') {
            match.policeHitSeq += 1;
          } else {
            match.thiefHitSeq += 1;
          }
          const finS = mapAdapter.finishS || 0.94;
          const spanS = Math.max(0.1, finS - 0.08);
          const autoStep = ((estimateHitMeters(true, now) * 0.92) / Math.max(10, match.trackLength)) * spanS;
          if (match.myRole === 'police') {
            match.targetPoliceS = Math.min(finS, match.targetPoliceS + autoStep);
            match.targetPoliceS = Math.min(match.targetPoliceS, match.targetThiefS);
          } else {
            match.targetThiefS = Math.min(finS, match.targetThiefS + autoStep);
          }
          sendWs({ type: 'input', key: ' ', hit: true, word_done: true });
        }
      }
    } else {
      matchAutoFill.style.width = '0%';
    }

    if (match.activeCooldownUntil > 0) {
      if (now < match.activeCooldownUntil) {
        const cdText = `${((match.activeCooldownUntil - now) / 1000).toFixed(1)}s`;
        if (cdText !== match.lastCdText) {
          match.lastCdText = cdText;
          updateActiveSkillButton();
        }
      } else {
        match.activeCooldownUntil = 0;
        match.lastCdText = '';
        updateActiveSkillButton();
      }
    }

    const visFlags = `${now < match.feverUntil ? 1 : 0}${now < match.blackoutUntil ? 1 : 0}${now < match.swapUntil ? 1 : 0}${now < match.faultyUntil ? 1 : 0}${now < match.stunnedUntil ? 1 : 0}`;
    if (visFlags !== match.lastVisFlags) {
      match.lastVisFlags = visFlags;
      if (now >= match.faultyUntil) match.faultyRedKey = '';
      renderKeyboardVisuals();
    }

    let fxMode = 'normal';
    if (now < match.feverUntil) fxMode = 'fever';
    else if (now < match.blackoutUntil) fxMode = 'blackout';
    else if (now < match.thiefSlipUntil || match.oppSlipping) fxMode = 'banana';

    const localPanicLocked = now < match.missLockUntil;
    const thiefStumble = match.thiefStumble || (match.myRole === 'thief' && localPanicLocked);
    const policeStumble = match.policeStumble || (match.myRole === 'police' && localPanicLocked);
    const thiefPanic = match.myRole === 'thief'
      ? Math.max(match.thiefPanic, localPanicLocked ? match.missStreak : 0)
      : match.thiefPanic;

    matchRenderer.render({
      viewMode: 'play',
      match: {
        policeS: match.policeS,
        thiefS: match.thiefS,
        focusRole: match.myRole,
        remainSec: match.remainSec,
        finishMeters: Math.max(0, match.trackLength - match.thiefPosMeters),
        policeKey: match.myRole === 'police' ? match.myKeyBubble : match.oppKeyBubble,
        thiefKey: match.myRole === 'thief' ? match.myKeyBubble : match.oppKeyBubble,
        thiefSlipping: (now < match.thiefSlipUntil) || match.oppSlipping,
        thiefStumble,
        thiefPanic,
        policeStumble,
        policeHitSeq: match.policeHitSeq,
        thiefHitSeq: match.thiefHitSeq,
        bananaS: fxMode === 'banana' ? match.bananaS : null,
        fxMode,
        showHud: true
      }
    }, timeSec, dt);
  }

  btnQuitMatch.addEventListener('click', () => {
    match.active = false;
    match.roomId = null;
    clearTransientTimers();
    clearPanicLockTimer();
    sendWs({ type: 'quit_match' });
    showView('lobby');
  });

  // PC 物理键盘支持
  window.addEventListener('keydown', (e) => {
    if (!match.active || e.repeat) return;
    if (/^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      handleKeyPress(e.key.toLowerCase());
    }
  });

  // ------------------------------------------------------------------
  // 赛后 3D 肉鸽抽卡（使用服务端下发的 draft_options）
  // ------------------------------------------------------------------
  const draftState = {
    cards: [],
    gen: 0,
    canPick: false,
    pickedIdx: -1,
    awaitingReplace: null,
    awaitingActiveChoice: null,
    keyEls: {}
  };

  function closeDraftActiveChoice() {
    draftState.awaitingActiveChoice = null;
    if (draftActiveChoice) draftActiveChoice.classList.add('is-hidden');
  }

  function buildDraftMiniKb() {
    draftMiniKb.innerHTML = '';
    draftState.keyEls = {};
    KB_ROWS.forEach((row) => {
      const rDiv = document.createElement('div');
      rDiv.className = 'mini-kb-row';
      row.forEach((k) => {
        const kd = document.createElement('div');
        kd.className = 'mini-key';
        draftState.keyEls[k.toUpperCase()] = kd;
        rDiv.appendChild(kd);
      });
      draftMiniKb.appendChild(rDiv);
    });
  }

  function renderDraftSlots(highlightReplace) {
    draftSlotDock.innerHTML = '';
    profile.slots.passives.forEach((s, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slot-pill';
      if (s && cardById[s.id]) {
        const c = cardById[s.id];
        btn.style.background = s.lv > 1 ? '#BBF7D0' : '#FFFFFF';
        btn.style.color = '#18181B';
        btn.textContent = s.lv > 1 ? `${c.short_name}Lv${s.lv}` : c.short_name;
      } else {
        btn.textContent = `被${idx + 1}`;
      }
      if (highlightReplace) btn.classList.add('slot-replace-target');
      btn.addEventListener('click', () => {
        if (!draftState.awaitingReplace) return;
        const { card, wrap } = draftState.awaitingReplace;
        draftState.awaitingReplace = null;
        equipDraftCard(draftState.pickedIdx, wrap, card, idx);
      });
      draftSlotDock.appendChild(btn);
    });

    const aEl = document.createElement('div');
    aEl.className = 'slot-pill';
    aEl.style.background = profile.slots.active ? '#FACC15' : '#E7E0D0';
    aEl.style.color = '#18181B';
    aEl.textContent = profile.slots.active && cardById[profile.slots.active.id]
      ? (Number(profile.slots.active.stock ?? 0) > 0
        ? `${cardById[profile.slots.active.id].short_name} x${profile.slots.active.stock}`
        : cardById[profile.slots.active.id].short_name)
      : '主动';
    draftSlotDock.appendChild(aEl);
  }

  function openDraftScreen(msg) {
    clearTransientTimers();
    draftVfx.resetEffects();
    draftCardArena.classList.remove('has-picked');
    draftPickBackdrop.style.removeProperty('--scrim-alpha');
    draftState.gen += 1;
    const myGen = draftState.gen;
    draftState.canPick = false;
    draftState.pickedIdx = -1;
    draftState.awaitingReplace = null;
    closeDraftActiveChoice();
    draftCountdownFill.style.width = '100%';
    Object.values(draftState.keyEls).forEach((el) => { el.className = 'mini-key'; });

    const serverOptions = Array.isArray(msg.draft_options) ? msg.draft_options : [];
    const mergedCards = serverOptions.map((opt) => {
      const full = cardById[opt.id] || {};
      return {
        ...full,
        ...opt,
        icon_id: full.icon_id || opt.id,
        mini_kb_fx: full.mini_kb_fx || 'green',
        mini_kb_keys: full.mini_kb_keys || ['F', 'J']
      };
    });

    const won = Boolean(msg.won);
    const reasonLabel = msg.reason === 'caught'
      ? (won ? '抓捕成功！' : '被警察追上了')
      : (won ? '成功逃脱！' : '小偷溜走了');

    draftState.cards = mergedCards;
    draftBanner.textContent = won ? `${reasonLabel} · 3选1` : '败者复仇 · 2选1';
    draftBanner.style.background = won ? '#FACC15' : '#DDD6FE';
    renderDraftSlots(false);

    draftCardGrid.className = draftState.cards.length === 2 ? 'card-grid is-two' : 'card-grid';
    draftCardGrid.innerHTML = '';

    showView('draft');

    requestAnimationFrame(() => {
      draftVfx.resize();
      const entries = draftState.cards.map((card, idx) => {
        const style = themeCfg.card_tiers[card.tier] || themeCfg.card_tiers.A;
        const nextLv = Number(card.next_level || 1);
        const curActive = profile.slots.active;
        const curStock = Number(curActive?.stock ?? 0);
        const hasActive = Boolean(curActive && curStock > 0);
        const isSameActive = hasActive && curActive.id === card.id;
        let slotTag = '主动';
        if (card.slot_type === 'passive') {
          slotTag = nextLv > 1 ? `升Lv${nextLv}` : '被动';
        } else if (isSameActive) {
          slotTag = curStock >= MAX_ACTIVE_STOCK ? `已满x${MAX_ACTIVE_STOCK}` : '囤货+1';
        } else if (hasActive) {
          const newRank = getCardTierRank(card);
          const curRank = getCardTierRank(curActive.id);
          if (curStock >= MAX_ACTIVE_STOCK) {
            slotTag = '可替换';
          } else if (newRank === curRank) {
            slotTag = '同级可合';
          } else if (newRank > curRank) {
            slotTag = '可降级合';
          } else {
            slotTag = '仅可替换';
          }
        }

        const wrap = document.createElement('div');
        wrap.className = `card-wrap rarity-${String(card.tier || 'A').toLowerCase()}`;
        wrap.innerHTML = `
          <div class="card-charge-box">
            <div class="card-inner">
              <div class="card-face card-back">
                <div style="padding:2px 8px;border:1.5px solid #FACC15;border-radius:5px;font-size:11px;font-weight:900;">ZZU IME</div>
                <div style="font-size:11px;color:#A1A1AA;font-weight:600;">肉鸽盲盒</div>
              </div>
              <div class="card-face card-front" style="background:${style.border};box-shadow:${style.glowShadow};">
                ${card.tier === 'SSR' ? '<div class="card-front-holo"></div>' : ''}
                <div class="card-front-body" style="background:${style.cardBg}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
                    <span style="padding:2px 5px;border-radius:4px;font-size:10.5px;font-weight:900;background:${style.badgeBg};color:${style.badgeFg};">${style.tag}</span>
                    <span style="padding:2px 5px;border-radius:4px;border:1.5px solid #18181B;font-size:10.5px;font-weight:800;background:${nextLv > 1 ? '#86EFAC' : '#FFFFFF'};">${slotTag}</span>
                  </div>
                  <div style="display:flex;flex-direction:column;align-items:center;gap:5px;text-align:center;">
                    ${cardSvgIcon(card.icon_id)}
                    <div style="font-size:12px;font-weight:900;">${escapeHtml(card.name)}</div>
                  </div>
                  <div style="background:rgba(255,255,255,0.82);border:1px solid rgba(24,24,27,0.2);border-radius:5px;padding:3px;font-size:10.5px;font-weight:600;text-align:center;line-height:1.2;">${escapeHtml(card.desc)}</div>
                </div>
                <div class="card-shimmer"></div>
              </div>
            </div>
          </div>
        `;
        wrap.addEventListener('click', () => onDraftCardClick(idx, wrap));
        draftCardGrid.appendChild(wrap);
        return { wrap, card };
      });

      const antiMs = rulesCfg.roguelike?.draft_anti_misclick_ms || 350;
      draftStatusText.textContent = `防误触锁 ${antiMs}ms...`;
      draftVfx.triggerSpinSlamEntry(entries, {
        isCurrentGen: () => myGen === draftState.gen,
        registerTimer: addTimer
      });

      addTimer(() => {
        if (myGen !== draftState.gen) return;
        draftState.canPick = true;
        if (draftState.pickedIdx === -1) {
          draftStatusText.textContent = '点击选择 1 张强化卡';
        }
      }, antiMs);
    });
  }

  function applyDraftSpotlight(idx, card, { persist = false } = {}) {
    const children = Array.from(draftCardGrid.children);
    children.forEach((el, i) => {
      el.classList.remove('is-picked', 'is-dimmed');
      el.classList.add(i === idx ? 'is-picked' : 'is-dimmed');
    });
    const wrap = children[idx];
    const tierCfg = themeCfg.card_tiers[card.tier] || themeCfg.card_tiers.A;
    const scrimAlpha = (tierCfg.pickRays && tierCfg.pickRays.scrimAlpha) || 0.45;
    draftPickBackdrop.style.setProperty('--scrim-alpha', String(scrimAlpha));
    draftCardArena.classList.add('has-picked');
    if (wrap) {
      draftVfx.triggerPickProjection(wrap, card.tier, { persist });
    }
  }

  function onDraftCardClick(idx, wrap) {
    if (!draftState.canPick || draftState.pickedIdx !== -1) return;
    const card = draftState.cards[idx];
    if (card.slot_type === 'passive') {
      const ownedIdx = profile.slots.passives.findIndex((s) => s && s.id === card.id);
      const emptyIdx = profile.slots.passives.findIndex((s) => s === null);
      if (ownedIdx === -1 && emptyIdx === -1) {
        draftState.pickedIdx = idx;
        draftState.awaitingReplace = { card, wrap };
        applyDraftSpotlight(idx, card, { persist: true });
        renderDraftSlots(true);
        draftStatusText.textContent = '4被动槽已满：点击顶部闪烁槽替换';
        return;
      }
      equipDraftCard(idx, wrap, card, -1, 'auto');
      return;
    }

    const curActive = profile.slots.active;
    const curStock = Number(curActive?.stock ?? 0);
    if (curActive && curStock > 0 && curActive.id !== card.id) {
      const curCard = cardById[curActive.id];
      const curShort = curCard?.short_name || curActive.id;
      const curRank = getCardTierRank(curActive.id);
      const newRank = getCardTierRank(card);
      const canMerge = newRank >= curRank && curStock < MAX_ACTIVE_STOCK;

      draftState.pickedIdx = idx;
      draftState.awaitingActiveChoice = { idx, wrap, card };
      applyDraftSpotlight(idx, card, { persist: true });

      if (canMerge) {
        const modeTxt = newRank === curRank ? '同级合并+1' : '降级叠加+1';
        btnDraftActiveMerge.classList.remove('is-hidden');
        btnDraftActiveMerge.textContent = `${modeTxt} -> ${curShort}(x${curStock + 1})`;
        btnDraftActiveReplace.textContent = `替换为 ${card.short_name}(x1)`;
        draftActiveChoiceTitle.textContent = `当前持有 ${curShort}(${curCard?.tier || 'S'}) x${curStock}：选合并叠加或替换`;
        draftStatusText.textContent = `请选择合并叠加至 ${curShort} 或替换为 ${card.short_name}`;
      } else if (newRank < curRank) {
        btnDraftActiveMerge.classList.add('is-hidden');
        btnDraftActiveReplace.textContent = `仅可替换 ${card.short_name}(x1)`;
        draftActiveChoiceTitle.textContent = `${card.short_name}(${card.tier}) 低于 ${curShort}(${curCard?.tier || 'S'})，不能叠加`;
        draftStatusText.textContent = '低级主动卡不能叠加至高级卡，只能替换';
      } else {
        btnDraftActiveMerge.classList.add('is-hidden');
        btnDraftActiveReplace.textContent = `库存已满，替换为 ${card.short_name}(x1)`;
        draftActiveChoiceTitle.textContent = `${curShort} 已满 ${MAX_ACTIVE_STOCK} 个，仅可替换`;
        draftStatusText.textContent = '主动卡库存已满，仅可替换';
      }
      draftActiveChoice.classList.remove('is-hidden');
      return;
    }

    equipDraftCard(idx, wrap, card, -1, 'auto');
  }

  function equipDraftCard(idx, wrap, card, forcedIdx, activeMode = 'auto') {
    draftState.pickedIdx = idx;
    closeDraftActiveChoice();
    applyDraftSpotlight(idx, card, { persist: false });

    let replaceId = null;
    let targetDomIdx = 4;
    let label = '已装入';
    if (card.slot_type === 'passive') {
      const ownedIdx = profile.slots.passives.findIndex((s) => s && s.id === card.id);
      if (ownedIdx >= 0) {
        targetDomIdx = ownedIdx;
        profile.slots.passives[ownedIdx].lv += 1;
        label = `已升 Lv.${profile.slots.passives[ownedIdx].lv}`;
      } else {
        const emptyIdx = forcedIdx >= 0 ? forcedIdx : profile.slots.passives.findIndex((s) => s === null);
        targetDomIdx = Math.max(0, emptyIdx);
        if (profile.slots.passives[targetDomIdx]) {
          replaceId = profile.slots.passives[targetDomIdx].id;
        }
        profile.slots.passives[targetDomIdx] = { id: card.id, lv: 1 };
      }
    } else {
      const curActive = profile.slots.active;
      const curStock = Number(curActive?.stock ?? 0);
      if (curActive && curStock > 0 && curActive.id === card.id) {
        const nextStock = Math.min(MAX_ACTIVE_STOCK, curStock + 1);
        profile.slots.active = { id: card.id, lv: 1, stock: nextStock };
        label = curStock >= MAX_ACTIVE_STOCK ? `已满 x${nextStock}` : `囤货+1 (x${nextStock})`;
      } else if (
        activeMode === 'merge'
        && curActive
        && curStock > 0
        && getCardTierRank(card) >= getCardTierRank(curActive.id)
        && curStock < MAX_ACTIVE_STOCK
      ) {
        const nextStock = curStock + 1;
        const mergedId = curActive.id;
        const mergedCard = cardById[mergedId];
        profile.slots.active = { id: mergedId, lv: 1, stock: nextStock };
        label = getCardTierRank(card) === getCardTierRank(mergedId)
          ? `同级合并+1 -> ${mergedCard?.short_name || mergedId}(x${nextStock})`
          : `降级叠加+1 -> ${mergedCard?.short_name || mergedId}(x${nextStock})`;
      } else {
        profile.slots.active = { id: card.id, lv: 1, stock: 1 };
        label = '已装入 x1';
      }
    }
    saveProfile(profile);
    renderLobbyDeck();
    sendWs({ type: 'draft_pick', card_id: card.id, replace_id: replaceId, active_mode: activeMode });

    const pills = draftSlotDock.querySelectorAll('.slot-pill');
    draftVfx.flyCardToSlot(wrap, pills[targetDomIdx], card, () => {
      renderDraftSlots(false);
      Object.values(draftState.keyEls).forEach((el) => { el.className = 'mini-key'; });
      const targets = card.mini_kb_keys === 'ALL' ? Object.keys(draftState.keyEls) : (card.mini_kb_keys || []);
      targets.forEach((k, i) => {
        if (draftState.keyEls[k]) {
          addTimer(() => draftState.keyEls[k].classList.add('fx-' + (card.mini_kb_fx || 'green')), i * 14);
        }
      });
      draftStatusText.textContent = `${label} [${card.name}]`;
    });
  }

  btnDraftActiveMerge.addEventListener('click', () => {
    if (!draftState.awaitingActiveChoice) return;
    const { idx, wrap, card } = draftState.awaitingActiveChoice;
    equipDraftCard(idx, wrap, card, -1, 'merge');
  });
  btnDraftActiveReplace.addEventListener('click', () => {
    if (!draftState.awaitingActiveChoice) return;
    const { idx, wrap, card } = draftState.awaitingActiveChoice;
    equipDraftCard(idx, wrap, card, -1, 'replace');
  });
  btnDraftActiveCancel.addEventListener('click', () => {
    closeDraftActiveChoice();
    draftState.pickedIdx = -1;
    draftCardArena.classList.remove('has-picked');
    draftPickBackdrop.style.removeProperty('--scrim-alpha');
    draftVfx.resetEffects();
    Array.from(draftCardGrid.children).forEach((el) => el.classList.remove('is-picked', 'is-dimmed'));
    draftStatusText.textContent = '点击选择 1 张强化卡';
  });

  btnDraftSkip.addEventListener('click', () => {
    if (!draftState.canPick || draftState.pickedIdx !== -1) return;
    closeDraftActiveChoice();
    draftState.pickedIdx = -2;
    sendWs({ type: 'draft_pick', card_id: 'skip' });
    Array.from(draftCardGrid.children).forEach((el) => el.classList.add('is-dimmed'));
    const bonus = rulesCfg.roguelike?.skip_draft_bonus_score || 20;
    draftStatusText.textContent = `已跳过抽卡（+${bonus} 积分 / +25 金币）`;
  });

  btnDraftRematch.addEventListener('click', startQuickMatchmaking);
  btnDraftLobby.addEventListener('click', () => {
    if (draftState.pickedIdx === -1) {
      sendWs({ type: 'draft_pick', card_id: 'skip' });
    }
    showView('lobby');
  });

  // ------------------------------------------------------------------
  // 收到约战 / 场边踢馆邀请弹窗（服务端下发）
  // ------------------------------------------------------------------
  let challengeCountdownId = null;
  let activeChallengerId = null;

  function closeIncomingChallengeModal() {
    if (challengeCountdownId) {
      clearInterval(challengeCountdownId);
      challengeCountdownId = null;
    }
    modalChallenge.classList.add('is-hidden');
  }

  function openIncomingChallengeModal(msg) {
    closeIncomingChallengeModal();
    activeChallengerId = msg.challenger_id;
    const timeoutMs = (Number(msg.timeout_sec) || 5) * 1000;
    challengeBadge.textContent = '收到约战踢馆';
    challengerRankEl.textContent = `#${msg.challenger_rank || '?'}`;
    challengerNameEl.textContent = msg.challenger_name || '同学';
    challengerStatsEl.textContent = `当前第 ${msg.challenger_rank || '?'} 名 · ${msg.challenger_win_streak || 0} 连胜`;
    challengeDescEl.textContent = '向你发起厚德大道冲线 1v1 追逐';
    challengeActionsEl.classList.remove('is-hidden');
    modalChallenge.classList.remove('is-hidden');

    const startedAt = performance.now();
    challengeCountdownId = setInterval(() => {
      const elapsed = performance.now() - startedAt;
      const leftMs = Math.max(0, timeoutMs - elapsed);
      challengeTimerEl.textContent = (leftMs / 1000).toFixed(1) + 's';
      challengeBarFill.style.width = `${(leftMs / timeoutMs) * 100}%`;
      if (leftMs <= 0) {
        closeIncomingChallengeModal();
      }
    }, 50);
  }

  btnAcceptChallenge.addEventListener('click', () => {
    const cid = activeChallengerId;
    closeIncomingChallengeModal();
    if (!cid) return;
    if (!ensureNickname()) return;
    sendWs({ type: 'accept_challenge', challenger_id: cid });
  });

  btnDeclineChallenge.addEventListener('click', () => {
    const cid = activeChallengerId;
    closeIncomingChallengeModal();
    if (cid) sendWs({ type: 'decline_challenge', challenger_id: cid });
  });

  // ------------------------------------------------------------------
  // 金币商城与半透明右向左多泳道浮动大喇叭弹幕
  // ------------------------------------------------------------------
  const tickerQueue = [];
  const laneFreeAt = [0, 0, 0];
  let tickerDrainTimer = null;

  function spawnFloatingTicker(msg, laneIdx) {
    if (!globalTickerLayer) return;
    const el = document.createElement('div');
    el.dataset.annId = String(msg.id ?? '');
    const isBounty = msg.kind === 'bounty';
    const isClaimed = msg.kind === 'bounty_claimed';
    el.className = 'ticker-float ' + (isBounty ? 'is-bounty' : (isClaimed ? 'is-claimed' : 'is-megaphone'));

    const tagEl = document.createElement('span');
    tagEl.className = 'ticker-tag';
    tagEl.textContent = isBounty ? '悬赏通缉' : (isClaimed ? '赏金兑现' : '大喇叭');
    el.appendChild(tagEl);

    if (!isBounty && !isClaimed) {
      const senderEl = document.createElement('span');
      senderEl.className = 'ticker-sender';
      senderEl.textContent = `${msg.sender || '同学'}:`;
      el.appendChild(senderEl);
    }

    const textEl = document.createElement('span');
    textEl.className = 'ticker-text';
    textEl.textContent = String(msg.text || '');
    el.appendChild(textEl);

    const vw = window.innerWidth || 390;
    const laneStep = vw >= 640 ? 64 : 54;
    el.style.top = `${laneIdx * laneStep}px`;
    el.style.setProperty('--ticker-from', `${vw + 24}px`);
    globalTickerLayer.appendChild(el);

    const elW = el.offsetWidth || 320;
    const speedPx = vw < 640 ? 105 : 145;
    const totalDist = vw + elW + 48;
    const durationMs = Math.max(6000, Math.min(13500, Math.round((totalDist / speedPx) * 1000)));
    const clearMs = Math.max(1200, Math.round(((elW + 56) / speedPx) * 1000));
    laneFreeAt[laneIdx] = performance.now() + clearMs;

    el.style.setProperty('--ticker-to', `${-(elW + 32)}px`);
    el.style.animationDuration = `${durationMs}ms`;
    el.classList.add('is-gliding');

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      el.remove();
    };
    el.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, durationMs + 500);
  }

  function drainAnnouncementQueue() {
    if (tickerDrainTimer) {
      clearTimeout(tickerDrainTimer);
      tickerDrainTimer = null;
    }
    const maxLanes = currentView === 'match' ? 2 : 3;
    while (tickerQueue.length > 0) {
      const now = performance.now();
      let freeLane = -1;
      let earliestAt = Infinity;
      for (let i = 0; i < maxLanes; i++) {
        if (now >= laneFreeAt[i]) {
          freeLane = i;
          break;
        }
        if (laneFreeAt[i] < earliestAt) {
          earliestAt = laneFreeAt[i];
        }
      }
      if (freeLane === -1) {
        const waitMs = Math.max(80, Math.round(earliestAt - now) + 30);
        tickerDrainTimer = setTimeout(drainAnnouncementQueue, waitMs);
        break;
      }
      const nextMsg = tickerQueue.shift();
      spawnFloatingTicker(nextMsg, freeLane);
    }
  }

  function showGlobalAnnouncement(msg) {
    if (!msg || !msg.text) return;
    if (tickerQueue.length >= 20) {
      tickerQueue.shift();
    }
    tickerQueue.push(msg);
    drainAnnouncementQueue();
  }

  const shopCardEls = new Map();
  let lastBountySig = '';

  function showShopFeedback(text, isError = false) {
    shopFeedback.textContent = text;
    shopFeedback.className = 'shop-feedback' + (isError ? ' is-error' : '');
  }

  function syncNicknameBeforeShopAction() {
    const val = nicknameInput.value.trim();
    if (val && val !== profile.nickname) {
      profile.nickname = val;
      saveProfile(profile);
      sendJoin();
    }
  }

  function sendShopCardBuy(item, activeMode) {
    syncNicknameBeforeShopAction();
    if (!sendWs({ type: 'shop_buy', item_id: item.id, active_mode: activeMode })) {
      connectWs();
      showShopFeedback('服务器重连中，请稍候 1 秒再试', true);
    }
  }

  function ensureShopGridBuilt() {
    if (shopCardEls.size > 0) return;
    shopItemsGrid.innerHTML = '';
    shopCatalog
      .filter((item) => item.category === 'buff' || item.category === 'card')
      .forEach((item) => {
        const card = document.createElement('div');
        card.className = 'shop-card';
        const cardMeta = item.category === 'card' ? cardById[item.card_id] : null;
        const tierCode = String(cardMeta?.tier || '').toUpperCase();
        const tierBadgeHtml = tierCode
          ? `<span class="shop-tier-tag tier-${tierCode.toLowerCase()}">${tierCode}</span>`
          : '';
        card.innerHTML = `
          <div>
            <div class="shop-card-head">
              <span class="shop-card-name">${escapeHtml(item.name)}</span>
              ${tierBadgeHtml}
            </div>
            <div class="shop-card-desc">${escapeHtml(item.desc)}</div>
          </div>
          <div class="shop-card-actions">
            ${item.category === 'card' ? '<button type="button" class="shop-buy-btn is-merge is-hidden">合并叠加</button>' : ''}
            <button type="button" class="shop-buy-btn">购买 ${item.cost}金</button>
          </div>
        `;
        const mergeBtn = item.category === 'card' ? card.querySelector('.shop-buy-btn.is-merge') : null;
        const buyBtn = card.querySelector('.shop-buy-btn:last-child');
        if (mergeBtn) {
          mergeBtn.addEventListener('click', () => sendShopCardBuy(item, 'merge'));
        }
        buyBtn.addEventListener('click', () => {
          const sameCard = item.category === 'card'
            && profile.slots.active?.id === item.card_id
            && Number(profile.slots.active?.stock ?? 0) > 0;
          sendShopCardBuy(item, sameCard ? 'merge' : 'replace');
        });
        shopCardEls.set(item.id, { card, buyBtn, mergeBtn, item });
        shopItemsGrid.appendChild(card);
      });
  }

  function updateShopModalState() {
    ensureShopGridBuilt();
    updateCoinDisplay();
    const myCoins = Number(profile.coins ?? 0);

    const others = (wsState.leaderboard || []).filter((p) => p.player_id !== profile.playerId && p.nickname);
    const bountySig = others
      .map((p) => `${p.player_id}:${p.rank}:${p.nickname}:${p.bounty_coins || 0}`)
      .join('|');
    if (bountySig !== lastBountySig && document.activeElement !== shopBountySelect) {
      lastBountySig = bountySig;
      const prevVal = shopBountySelect.value;
      shopBountySelect.innerHTML = '';
      if (!others.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '暂无其他榜单对手';
        shopBountySelect.appendChild(opt);
      } else {
        others.forEach((p) => {
          const opt = document.createElement('option');
          opt.value = p.player_id;
          const bText = Number(p.bounty_coins || 0) > 0 ? ` · 赏金${p.bounty_coins}` : '';
          opt.textContent = `#${p.rank} ${p.nickname}${bText}`;
          shopBountySelect.appendChild(opt);
        });
        if (prevVal && others.some((o) => o.player_id === prevVal)) {
          shopBountySelect.value = prevVal;
        }
      }
    }
    btnPlaceBounty.disabled = !others.length || myCoins < 30;
    btnSendMegaphone.disabled = myCoins < 20;

    const curActive = profile.slots.active;
    const curStock = Number(curActive?.stock ?? 0);
    const hasActive = Boolean(curActive && curStock > 0);
    const curShort = hasActive ? (cardById[curActive.id]?.short_name || curActive.id) : '';
    const curRank = hasActive ? getCardTierRank(curActive.id) : 0;

    shopCardEls.forEach(({ card, buyBtn, mergeBtn, item }) => {
      if (item.category === 'buff') {
        const isBuffOwned = (profile.nextMatchBuffs || []).includes(item.buff_key);
        card.classList.toggle('is-equipped', isBuffOwned);
        buyBtn.textContent = isBuffOwned ? '已备战' : `购买 ${item.cost}金`;
        buyBtn.disabled = isBuffOwned || myCoins < item.cost;
        return;
      }

      const isSame = hasActive && curActive.id === item.card_id;
      const newRank = getCardTierRank(item.card_id);
      const isMaxed = curStock >= MAX_ACTIVE_STOCK;
      card.classList.toggle('is-equipped', isSame);

      if (!hasActive) {
        if (mergeBtn) mergeBtn.classList.add('is-hidden');
        buyBtn.textContent = `购买 ${item.cost}金`;
        buyBtn.disabled = myCoins < item.cost;
      } else if (isSame) {
        if (mergeBtn) mergeBtn.classList.add('is-hidden');
        if (isMaxed) {
          buyBtn.textContent = `库存已满(${curStock}/${MAX_ACTIVE_STOCK})`;
          buyBtn.disabled = true;
        } else {
          buyBtn.textContent = `囤货+1 (${item.cost}金·x${curStock})`;
          buyBtn.disabled = myCoins < item.cost;
        }
      } else if (newRank >= curRank) {
        if (mergeBtn) {
          mergeBtn.classList.remove('is-hidden');
          const modeLabel = newRank === curRank ? '同级合并+1' : '降级叠加+1';
          if (isMaxed) {
            mergeBtn.textContent = `${curShort}已满(${curStock}/${MAX_ACTIVE_STOCK})`;
            mergeBtn.disabled = true;
          } else {
            mergeBtn.textContent = `${modeLabel} -> ${curShort} (${item.cost}金)`;
            mergeBtn.disabled = myCoins < item.cost;
          }
        }
        buyBtn.textContent = `替换 (${item.cost}金)`;
        buyBtn.disabled = myCoins < item.cost;
      } else {
        if (mergeBtn) mergeBtn.classList.add('is-hidden');
        buyBtn.textContent = `仅替换 (${item.cost}金)`;
        buyBtn.disabled = myCoins < item.cost;
      }
    });
  }

  btnOpenShop.addEventListener('click', () => {
    shopFeedback.classList.add('is-hidden');
    updateShopModalState();
    modalShop.classList.remove('is-hidden');
  });
  btnCloseShop.addEventListener('click', () => {
    modalShop.classList.add('is-hidden');
  });
  modalShop.addEventListener('click', (e) => {
    if (e.target === modalShop) {
      modalShop.classList.add('is-hidden');
    }
  });
  btnSendMegaphone.addEventListener('click', () => {
    syncNicknameBeforeShopAction();
    const text = shopMegaphoneInput.value.trim();
    if (!text) {
      showShopFeedback('请先输入大喇叭喊话内容', true);
      return;
    }
    if (!sendWs({ type: 'shop_buy', item_id: 'megaphone', text })) {
      connectWs();
      showShopFeedback('服务器重连中，请稍候 1 秒再试', true);
    }
  });
  btnPlaceBounty.addEventListener('click', () => {
    syncNicknameBeforeShopAction();
    const targetId = shopBountySelect.value;
    if (!targetId) {
      showShopFeedback('请选择一位榜单上的其他对手', true);
      return;
    }
    if (!sendWs({ type: 'shop_buy', item_id: 'place_bounty', target_id: targetId })) {
      connectWs();
      showShopFeedback('服务器重连中，请稍候 1 秒再试', true);
    }
  });

  // ------------------------------------------------------------------
  // 服务端消息分发中心
  // ------------------------------------------------------------------
  function handleServerMessage(msg) {
    if (!msg || !msg.type) return;
    const now = performance.now();

    switch (msg.type) {
      case 'joined':
        profile.score = Number(msg.score ?? profile.score);
        profile.coins = Number(msg.coins ?? profile.coins);
        profile.bountyCoins = Number(msg.bounty_coins ?? profile.bountyCoins);
        profile.nextMatchBuffs = Array.isArray(msg.next_match_buffs) ? msg.next_match_buffs : [];
        profile.wins = Number(msg.wins ?? profile.wins);
        profile.losses = Number(msg.losses ?? profile.losses);
        profile.winStreak = Number(msg.win_streak ?? profile.winStreak);
        profile.rank = Number(msg.rank ?? 0);
        syncSlotsFromServer(msg.passives, msg.active_card, msg.active_stock);
        updateRankBadge();
        if (match.active && msg.in_room === false) {
          match.active = false;
          match.roomId = null;
          match.feverUntil = 0;
          match.blackoutUntil = 0;
          match.dialectUntil = 0;
          match.swapUntil = 0;
          match.faultyUntil = 0;
          match.stunnedUntil = 0;
          match.thiefSlipUntil = 0;
          match.missLockUntil = 0;
          match.oppSlipping = false;
          match.autoStartAt = 0;
          matchKbRows.classList.remove('is-total-blackout', 'is-banana-stun');
          matchResultBanner.classList.add('is-hidden');
          clearTransientTimers();
          clearPanicLockTimer();
          showView('lobby');
          showToast('上局对局已在断线期间结束，已返回大厅');
        }
        break;

      case 'deck_sync':
        syncSlotsFromServer(msg.passives, msg.active_card, msg.active_stock);
        if (typeof msg.active_stock === 'number') {
          match.activeStock = Math.max(0, msg.active_stock);
          updateActiveSkillButton();
        }
        break;

      case 'lobby_snapshot':
        wsState.onlineCount = Number(msg.online ?? 0);
        wsState.activeRoomsCount = Number(msg.active_rooms ?? 0);
        wsState.leaderboard = Array.isArray(msg.leaderboard) ? msg.leaderboard : [];
        wsState.rooms = Array.isArray(msg.rooms) ? msg.rooms : [];
        updateWsBadges();
        renderLeaderboard(false);
        if (!modalShop.classList.contains('is-hidden')) updateShopModalState();
        break;

      case 'global_announcement':
        showGlobalAnnouncement(msg);
        break;

      case 'announcement_revoke':
        if (msg.clear_all) {
          tickerQueue.length = 0;
          laneFreeAt[0] = 0;
          laneFreeAt[1] = 0;
          laneFreeAt[2] = 0;
          if (tickerDrainTimer) {
            clearTimeout(tickerDrainTimer);
            tickerDrainTimer = null;
          }
          if (globalTickerLayer) {
            globalTickerLayer.innerHTML = '';
          }
        } else if (msg.id !== undefined && msg.id !== null) {
          const kept = tickerQueue.filter((item) => item?.id !== msg.id);
          tickerQueue.length = 0;
          tickerQueue.push(...kept);
          if (globalTickerLayer) {
            globalTickerLayer
              .querySelectorAll(`[data-ann-id="${msg.id}"]`)
              .forEach((node) => node.remove());
          }
        }
        break;

      case 'profile_sync':
        if (typeof msg.nickname === 'string' && msg.nickname) {
          profile.nickname = msg.nickname;
          if (document.activeElement !== nicknameInput) {
            nicknameInput.value = msg.nickname;
          }
        }
        profile.score = Number(msg.score ?? profile.score);
        profile.coins = Number(msg.coins ?? profile.coins);
        profile.bountyCoins = Number(msg.bounty_coins ?? profile.bountyCoins);
        profile.wins = Number(msg.wins ?? profile.wins);
        profile.losses = Number(msg.losses ?? profile.losses);
        profile.winStreak = Number(msg.win_streak ?? profile.winStreak);
        profile.nextMatchBuffs = Array.isArray(msg.next_match_buffs) ? msg.next_match_buffs : [];
        syncSlotsFromServer(msg.passives, msg.active_card, msg.active_stock);
        if (match.active) {
          match.activeStock = Math.max(0, Number(msg.active_stock ?? 0));
          updateActiveSkillButton();
        }
        saveProfile(profile);
        updateRankBadge();
        updateCoinDisplay();
        renderLobbyDeck();
        if (!modalShop.classList.contains('is-hidden')) updateShopModalState();
        break;

      case 'shop_result':
        if (typeof msg.coins === 'number') profile.coins = msg.coins;
        if (Array.isArray(msg.next_match_buffs)) profile.nextMatchBuffs = msg.next_match_buffs;
        if ('active_card' in msg) {
          profile.slots.active = (msg.active_card && Number(msg.active_stock ?? 1) > 0)
            ? { id: msg.active_card, lv: 1, stock: Number(msg.active_stock ?? 1) }
            : null;
        }
        saveProfile(profile);
        renderLobbyDeck();
        if (msg.ok && msg.item_id === 'megaphone') {
          shopMegaphoneInput.value = '';
        }
        showShopFeedback(msg.message || (msg.ok ? '购买成功' : '操作失败'), !msg.ok);
        updateShopModalState();
        break;

      case 'match_found':
        spectateState.active = false;
        if (currentView === 'matching') {
          matchingBadge.textContent = msg.opponent_is_ghost ? '接入幽灵' : '匹配成功';
          matchingTitle.textContent = msg.opponent_is_ghost ? '已为你匹配幽灵分身' : '已锁定在线对手';
          matchingSub.textContent = '立刻进入厚德大道冲线 1v1...';
          matchingVsBox.classList.remove('is-hidden');
          vsPoliceName.textContent = msg.police_name || '警察';
          vsThiefName.textContent = msg.thief_name || '小偷';
          addTimer(() => beginLiveMatch(msg), 550);
        } else {
          beginLiveMatch(msg);
        }
        break;

      case 'room_sync':
        spectateState.active = false;
        syncSlotsFromServer(msg.passives, msg.active_card, msg.active_stock);
        beginLiveMatch(msg);
        break;

      case 'room_tick': {
        const finS = mapAdapter.finishS || 0.94;
        if (match.active && msg.room_id === match.roomId) {
          match.lastTickAt = now;
          match.thiefPosMeters = Number(msg.thief_pos ?? match.thiefPosMeters);
          reconcileMatchPositions(msg, now);
          match.remainSec = Number(msg.remain_sec ?? match.remainSec);
          match.thiefStumble = Boolean(msg.thief_stumble);
          match.thiefPanic = Number(msg.thief_panic ?? 0);
          match.policeStumble = Boolean(msg.police_stumble);
          match.oppKeyBubble = match.myRole === 'police'
            ? String(msg.thief_key || '').toUpperCase()
            : String(msg.police_key || '').toUpperCase();
        } else if (spectateState.active && msg.room_id === spectateState.roomId) {
          spectateState.thiefPosMeters = Number(msg.thief_pos ?? spectateState.thiefPosMeters);
          spectateState.targetPoliceS = metersToS(msg.police_pos, spectateState.trackLength, finS);
          spectateState.targetThiefS = metersToS(msg.thief_pos, spectateState.trackLength, finS);
          spectateState.remainSec = Number(msg.remain_sec ?? spectateState.remainSec);
          spectateState.policeKey = String(msg.police_key || '').toUpperCase();
          spectateState.thiefKey = String(msg.thief_key || '').toUpperCase();
          spectateState.thiefStumble = Boolean(msg.thief_stumble);
          spectateState.thiefPanic = Number(msg.thief_panic ?? 0);
          spectateState.policeStumble = Boolean(msg.police_stumble);
          if (typeof msg.police_hits === 'number') {
            if (msg.police_hits > spectateState.lastServerPoliceHits) {
              spectateState.policeHitSeq += Math.max(1, msg.police_hits - spectateState.lastServerPoliceHits);
            }
            spectateState.lastServerPoliceHits = msg.police_hits;
          }
          if (typeof msg.thief_hits === 'number') {
            if (msg.thief_hits > spectateState.lastServerThiefHits) {
              spectateState.thiefHitSeq += Math.max(1, msg.thief_hits - spectateState.lastServerThiefHits);
            }
            spectateState.lastServerThiefHits = msg.thief_hits;
          }
          if (msg.shared_fever) spectateState.fxMode = 'fever';
          else if (msg.police_debuff === 'banana_peel' || msg.thief_debuff === 'banana_peel') spectateState.fxMode = 'banana';
          else spectateState.fxMode = 'normal';
        }
        break;
      }

      case 'word_event':
        if (match.active && msg.room_id === match.roomId) {
          match.lastTickAt = now;
          match.thiefPosMeters = Number(msg.thief_pos ?? match.thiefPosMeters);
          reconcileMatchPositions(msg, now);
        }
        break;

      case 'ack':
        if (match.active) {
          match.lastTickAt = now;
        }
        break;

      case 'chaos_event':
        if (match.active && msg.room_id === match.roomId) {
          applyServerChaosEvent(msg, now);
        } else if (spectateState.active && msg.room_id === spectateState.roomId) {
          spectateBanner.textContent = `${msg.by === 'police' ? '警察' : '小偷'} 释放了干扰道具!`;
          spectateBanner.classList.remove('is-hidden');
        }
        break;

      case 'match_end':
        match.active = false;
        clearPanicLockTimer();
        match.thiefPosMeters = Number(msg.thief_pos ?? match.thiefPosMeters);
        match.targetPoliceS = metersToS(msg.police_pos, match.trackLength, mapAdapter.finishS || 0.94);
        match.targetThiefS = metersToS(msg.thief_pos, match.trackLength, mapAdapter.finishS || 0.94);
        if (msg.won) {
          profile.wins += 1;
          profile.winStreak = Number(msg.win_streak ?? profile.winStreak + 1);
          profile.loseStreak = 0;
        } else {
          profile.losses += 1;
          profile.loseStreak += 1;
          profile.winStreak = 0;
        }
        profile.score = Number(msg.score ?? profile.score);
        profile.coins = Number(msg.coins ?? profile.coins);
        profile.bountyCoins = Number(msg.bounty_coins ?? profile.bountyCoins);
        if (Array.isArray(msg.next_match_buffs)) profile.nextMatchBuffs = msg.next_match_buffs;
        if ('active_card' in msg) {
          profile.slots.active = (msg.active_card && Number(msg.active_stock ?? 0) > 0)
            ? { id: msg.active_card, lv: 1, stock: Number(msg.active_stock) }
            : null;
          renderLobbyDeck();
        }
        profile.rank = Number(msg.rank ?? profile.rank);
        saveProfile(profile);
        updateRankBadge();
        updateCoinDisplay();

        if (msg.reason === 'forfeit') {
          showView('lobby');
          break;
        }
        matchResultBanner.textContent =
          (msg.reason === 'caught' ? (msg.won ? '抓捕成功！' : '被警察追上了') : (msg.won ? '成功逃脱！' : '小偷溜走了')) +
          (Number(msg.bounty_claimed || 0) > 0 ? ` (+${msg.bounty_claimed}悬赏金币!)` : '');
        matchResultBanner.classList.remove('is-hidden');
        addTimer(() => openDraftScreen(msg), 800);
        break;

      case 'draft_confirmed':
        profile.score = Number(msg.score ?? profile.score);
        profile.coins = Number(msg.coins ?? profile.coins);
        if (Array.isArray(msg.next_match_buffs)) profile.nextMatchBuffs = msg.next_match_buffs;
        syncSlotsFromServer(msg.passives, msg.active_card, msg.active_stock);
        updateRankBadge();
        break;

      case 'spectate_joined':
        clearTransientTimers();
        spectateState.active = true;
        spectateState.roomId = msg.room_id;
        spectateState.queued = false;
        spectateState.queuePos = 0;
        spectateState.trackLength = Number(msg.track_length || 80);
        spectateState.thiefPosMeters = 14;
        spectateState.policeName = msg.police_name || '警察';
        spectateState.thiefName = msg.thief_name || '小偷';
        spectateState.policeS = 0.08;
        spectateState.thiefS = metersToS(14, spectateState.trackLength, mapAdapter.finishS || 0.94);
        spectateState.targetPoliceS = 0.08;
        spectateState.targetThiefS = spectateState.thiefS;
        spectateState.thiefStumble = false;
        spectateState.thiefPanic = 0;
        spectateState.policeStumble = false;
        spectateState.policeHitSeq = 0;
        spectateState.thiefHitSeq = 0;
        spectateState.lastServerPoliceHits = Number(msg.police_hits ?? 0);
        spectateState.lastServerThiefHits = Number(msg.thief_hits ?? 0);
        spectateTitle.textContent = `#${msg.police_rank} ${spectateState.policeName}(警) vs #${msg.thief_rank} ${spectateState.thiefName}(匪)`;
        specPoliceInfo.textContent = `#${msg.police_rank} ${spectateState.policeName} · ${msg.police_streak}连胜`;
        specThiefInfo.textContent = `#${msg.thief_rank} ${spectateState.thiefName} · ${msg.thief_streak}连胜`;
        spectateBanner.classList.add('is-hidden');
        renderSpectateQueueUi();
        showView('spectate');
        break;

      case 'challenge_queued':
        spectateState.queued = true;
        spectateState.queuePos = Number(msg.position || 1);
        renderSpectateQueueUi();
        break;

      case 'spectate_end':
        if (spectateState.active && msg.room_id === spectateState.roomId) {
          spectateBanner.textContent = '本局已结束，胜者正在 3D 抽卡选牌...';
          spectateBanner.classList.remove('is-hidden');
          if (!spectateState.queued) {
            addTimer(() => {
              if (currentView === 'spectate') {
                spectateState.active = false;
                showView('lobby');
              }
            }, 2400);
          }
        }
        break;

      case 'incoming_challenge':
        openIncomingChallengeModal(msg);
        break;

      case 'challenge_declined':
        if (currentView === 'matching') {
          matchingBadge.textContent = '对方婉拒';
          matchingTitle.textContent = `${msg.by || '对手'} 暂未接战`;
          matchingSub.textContent = '可返回大厅挑选其他同学或点立刻开追';
        }
        break;

      case 'challenge_error':
        if (currentView === 'matching') {
          matchingBadge.textContent = '约战提示';
          matchingTitle.textContent = msg.message || '对方当前无法接战';
          matchingSub.textContent = '请返回大厅挑选其他对手';
        }
        break;

      case 'error':
        if (msg.message) {
          showToast(msg.message);
        }
        if (msg.code === 'nickname_blocked') {
          if (typeof msg.nickname === 'string' && msg.nickname) {
            profile.nickname = msg.nickname;
            nicknameInput.value = msg.nickname;
            saveProfile(profile);
            updateRankBadge();
          }
          nicknameInput.focus();
        }
        break;
    }
  }

  // ------------------------------------------------------------------
  // 初始化 & 全局动画循环
  // ------------------------------------------------------------------
  syncRoleButtons();
  updateRankBadge();
  renderLobbyDeck();
  renderLeaderboard(true);
  buildMatchKeyboard();
  buildDraftMiniKb();
  updateWsBadges();
  resizeActiveCanvases();
  connectWs();

  if (!hasGuideDone()) {
    openGuide();
  }

  window.addEventListener('resize', resizeActiveCanvases);

  let lastTs = performance.now();
  const startTs = lastTs;
  function tick(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const timeSec = (now - startTs) / 1000;

    if (currentView === 'lobby') {
      lobbyRenderer.render({ viewMode: 'lobby' }, timeSec, dt);
    } else if (currentView === 'spectate') {
      stepSpectate(dt, timeSec);
    } else if (currentView === 'match') {
      stepMatch(dt, timeSec);
    } else if (currentView === 'draft') {
      draftVfx.stepParticles(dt);
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
