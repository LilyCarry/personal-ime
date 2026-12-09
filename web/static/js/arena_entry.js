import { createMapAdapter } from '/static/arena/art/map_adapter.js';
import { createTrackRenderer } from '/static/arena/art/track_renderer.js';
import { cardSvgIcon } from '/static/arena/art/props.js';
import { createCardVfxEngine } from '/static/arena/art/card_vfx.js';
import { rollDraft } from '/static/arena/logic/draft_roller.js';
import { createHumanTypingAgent, createLobbyBotEcosystem } from '/static/arena/logic/human_ai.js';

const STORAGE_PROFILE_KEY = 'arena_profile_v1';
const STORAGE_GUIDE_KEY = 'arena_guide_done_v1';

const KB_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm']
];

const ZONES = {
  zone_left: { s: ['a', 'd'], d: ['s', 'f'], f: ['d', 'g'], g: ['f', 'h'] },
  zone_right: { h: ['g', 'j'], j: ['h', 'k'], k: ['j', 'l'], l: ['k'] },
  zone_vowels: { e: ['w', 'r'], u: ['y', 'i'], i: ['u', 'o'], o: ['i', 'p'] }
};

const WORD_BANK = [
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

const SWAP_CANDIDATES = [
  ['e', 'r'],
  ['d', 'f'],
  ['j', 'k'],
  ['u', 'i']
];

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
    roundsSinceSsr: 0,
    score: 0,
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
        active: parsed.slots?.active || null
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

(async function bootstrap() {
  const [rulesCfg, cardsCfg, dropRatesCfg, mapCfg, themeCfg] = await Promise.all([
    loadJson('/static/arena/config/rules.json'),
    loadJson('/static/arena/config/cards.json'),
    loadJson('/static/arena/config/drop_rates.json'),
    loadJson('/static/arena/config/map_houde.json'),
    loadJson('/static/arena/config/theme.json')
  ]);

  const cardById = Object.fromEntries(cardsCfg.cards.map((c) => [c.id, c]));
  const mapAdapter = createMapAdapter(mapCfg, themeCfg);
  const profile = loadProfile();
  const botEco = createLobbyBotEcosystem({ wordBank: WORD_BANK, cardsById: cardById });

  // DOM Elements
  const wxBanner = document.getElementById('wx-banner');
  const btnWxClose = document.getElementById('btn-wx-close');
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
  const lobbyDeckPills = document.getElementById('lobby-deck-pills');
  const lobbyBoardList = document.getElementById('lobby-board-list');
  const btnSimChallenge = document.getElementById('btn-sim-challenge');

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
  const guideTargetLetter = document.getElementById('guide-target-letter');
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

  function vibrateHit() {
    if (rulesCfg.input_feedback?.vibrate_on_hit_ms > 0 && typeof navigator.vibrate === 'function') {
      navigator.vibrate(rulesCfg.input_feedback.vibrate_on_hit_ms);
    }
  }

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
    Object.entries(views).forEach(([k, el]) => el.classList.toggle('is-active', k === name));
    resizeActiveCanvases();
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
  // 大厅：必填昵称、阵营偏好、卡槽展示、模拟风云榜
  // ------------------------------------------------------------------
  function renderLobbyDeck() {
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
      act.textContent = cardById[profile.slots.active.id].short_name;
    } else {
      act.textContent = '主动位';
    }
    lobbyDeckPills.appendChild(act);
  }

  function updateRankBadge() {
    if (profile.winStreak > 0) {
      myRankBadge.textContent = `${profile.winStreak}连胜`;
      myRankBadge.style.background = '#FACC15';
    } else if (profile.wins + profile.losses > 0) {
      myRankBadge.textContent = `${profile.wins}胜${profile.losses}负`;
      myRankBadge.style.background = '#E7E5E4';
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
    return true;
  }

  nicknameInput.value = profile.nickname || '';
  nicknameInput.addEventListener('input', () => {
    profile.nickname = nicknameInput.value.trim();
    if (profile.nickname) {
      nickError.classList.add('is-hidden');
      nickInputWrap.classList.remove('is-invalid');
    }
    saveProfile(profile);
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
    });
  });

  btnResetDeck.addEventListener('click', () => {
    profile.slots = { passives: [null, null, null, null], active: null };
    saveProfile(profile);
    renderLobbyDeck();
  });

  function resolvePlayerRole() {
    if (profile.rolePref === 'police') return 'police';
    if (profile.rolePref === 'thief') return 'thief';
    return Math.random() < 0.5 ? 'police' : 'thief';
  }

  let lastBoardSignature = '';
  let lastBoardRenderAt = 0;

  function renderLeaderboard(force = false) {
    const entries = botEco.getLeaderboard();
    const sig = entries.map((p) => `${p.id}:${p.rank}:${p.streak}:${p.status}:${p.roomId || ''}`).join('|');
    const now = performance.now();
    if (!force && sig === lastBoardSignature) return;
    if (!force && now - lastBoardRenderAt < 800) return;

    lastBoardSignature = sig;
    lastBoardRenderAt = now;
    lobbyBoardList.innerHTML = '';

    entries.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'board-row';
      const rankCls = p.rank <= 3 ? ` top${p.rank}` : '';
      const isLive = p.status === 'live' || p.status === 'drafting';
      const aiBadge = p.isFeaturedBot ? '<span class="ai-bot-tag">AI</span>' : '';
      const actionLabel = p.status === 'drafting' ? '抽卡中 · 观战' : (isLive ? '激战中 · 观战' : '空闲 · 约战');
      row.innerHTML = `
        <div class="board-row-left">
          <span class="rank-num${rankCls}">#${p.rank}</span>
          <div class="player-meta">
            <span class="player-name">${p.name}${aiBadge} · ${p.streak}连胜</span>
          </div>
        </div>
        <span class="status-action-btn ${isLive ? 'is-live' : 'is-idle'}">${actionLabel}</span>
      `;
      row.addEventListener('click', () => {
        if (isLive && p.roomId) {
          startSpectateRoom(p);
        } else {
          if (!ensureNickname()) return;
          startDirectInvite(p);
        }
      });
      lobbyBoardList.appendChild(row);
    });
  }

  // ------------------------------------------------------------------
  // 匹配 & 约战等待
  // ------------------------------------------------------------------
  function pickMatchBot() {
    const entries = botEco.getLeaderboard();
    const idleBots = entries.filter((b) => b.status === 'idle');
    const pool = idleBots.length > 0 ? idleBots : entries;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function startQuickMatchmaking() {
    if (!ensureNickname()) return;
    clearTransientTimers();
    showView('matching');

    const myRole = resolvePlayerRole();
    const pickedOpp = pickMatchBot();
    const isGhost = pickedOpp.status !== 'idle' && Math.random() < 0.45;
    const oppName = isGhost ? `${pickedOpp.name}(幽灵分身)` : pickedOpp.name;
    const waitMs = isGhost ? 2300 : 1150;

    matchingBadge.textContent = '雷达搜人中';
    matchingTitle.textContent = '正在匹配在线同学...';
    matchingSub.textContent = `偏好：${profile.rolePref === 'police' ? '警察' : (profile.rolePref === 'thief' ? '小偷' : '快速随机')} · 3秒无真人接入幽灵`;
    matchingVsBox.classList.add('is-hidden');

    addTimer(() => {
      matchingBadge.textContent = isGhost ? '接入幽灵' : '匹配成功';
      matchingTitle.textContent = isGhost ? '已为你匹配同段位幽灵分身' : '已锁定教室在线对手';
      matchingSub.textContent = '1 秒后发车冲刺厚德大道...';
      matchingVsBox.classList.remove('is-hidden');
      vsPoliceName.textContent = myRole === 'police' ? profile.nickname : oppName;
      vsThiefName.textContent = myRole === 'thief' ? profile.nickname : oppName;

      addTimer(() => {
        startMatch({
          myRole,
          oppBot: pickedOpp,
          oppDisplayName: oppName
        });
      }, 900);
    }, waitMs);
  }

  function startDirectInvite(targetPlayer) {
    clearTransientTimers();
    showView('matching');
    const myRole = resolvePlayerRole();
    const freshBot = botEco.getBotById(targetPlayer.id) || targetPlayer;
    matchingBadge.textContent = '约战发出';
    matchingTitle.textContent = `正在向 #${freshBot.rank} ${freshBot.name} 发起约战...`;
    matchingSub.textContent = `对方空闲中（${freshBot.streak}连胜），等待应战`;
    matchingVsBox.classList.add('is-hidden');

    addTimer(() => {
      matchingBadge.textContent = '对方接战';
      matchingTitle.textContent = `${freshBot.name} 已接下战书！`;
      matchingSub.textContent = '立刻进入 20 秒厚德大道 1v1';
      matchingVsBox.classList.remove('is-hidden');
      vsPoliceName.textContent = myRole === 'police' ? profile.nickname : freshBot.name;
      vsThiefName.textContent = myRole === 'thief' ? profile.nickname : freshBot.name;

      addTimer(() => {
        startMatch({
          myRole,
          oppBot: freshBot,
          oppDisplayName: freshBot.name
        });
      }, 850);
    }, 1100 + Math.round(Math.random() * 650));
  }

  btnQuickPlay.addEventListener('click', startQuickMatchmaking);
  btnCancelMatch.addEventListener('click', () => {
    clearTransientTimers();
    showView('lobby');
  });

  // ------------------------------------------------------------------
  // 2.5D 实时观战 + 排队踢馆（由 Bot 生态实时房间驱动）
  // ------------------------------------------------------------------
  const spectateState = {
    active: false,
    roomId: null,
    queued: false,
    queuePos: 0,
    finishHandledRoomId: null
  };

  function renderSpectateQueueUi() {
    if (spectateState.queued) {
      specQueueStatus.textContent = `已预约踢馆 · 当前排在队列第 ${spectateState.queuePos} 位`;
      specQueueHint.textContent = '本局结束且胜者抽完肉鸽卡后，将弹出你的排名并向 TA 发起确认';
      btnQueueChallenge.classList.add('is-hidden');
      btnCancelQueue.classList.remove('is-hidden');
    } else {
      specQueueStatus.textContent = '当前场边排队：1 人';
      specQueueHint.textContent = '点击预约后，待房内胜者抽完卡即发起 1v1 踢馆';
      btnQueueChallenge.classList.remove('is-hidden');
      btnCancelQueue.classList.add('is-hidden');
    }
  }

  function bindSpectateRoomHeaders(room) {
    const p = room.police;
    const t = room.thief;
    if (!p || !t) return;
    spectateTitle.textContent = `#${p.rank} ${p.name}(警) vs #${t.rank} ${t.name}(匪)`;
    specPoliceInfo.textContent = `#${p.rank} ${p.name} · ${p.streak}连胜`;
    specThiefInfo.textContent = `#${t.rank} ${t.name} · ${t.streak}连胜`;
  }

  function startSpectateRoom(hostPlayer) {
    clearTransientTimers();
    spectateState.active = true;
    spectateState.roomId = hostPlayer.roomId;
    spectateState.queued = false;
    spectateState.queuePos = 0;
    spectateState.finishHandledRoomId = null;

    const liveRoom = spectateState.roomId ? botEco.getLiveRoom(spectateState.roomId) : null;
    if (liveRoom) {
      bindSpectateRoomHeaders(liveRoom);
    } else {
      const opp = hostPlayer.roomOpp || { rank: 5, name: '李想', streak: 1 };
      spectateTitle.textContent = `#${hostPlayer.rank} ${hostPlayer.name}(警) vs #${opp.rank} ${opp.name}(匪)`;
      specPoliceInfo.textContent = `#${hostPlayer.rank} ${hostPlayer.name} · ${hostPlayer.streak}连胜`;
      specThiefInfo.textContent = `#${opp.rank} ${opp.name} · ${opp.streak}连胜`;
    }
    spectateBanner.classList.add('is-hidden');
    renderSpectateQueueUi();
    showView('spectate');
  }

  function stepSpectate(dt, timeSec) {
    if (!spectateState.active) return;
    let room = spectateState.roomId ? botEco.getLiveRoom(spectateState.roomId) : null;

    if (!room) {
      // 如果原房间已撤离，自动切到当前大厅正在进行的新房间保持连续观战
      const nextHost = botEco.getLeaderboard().find((b) => b.status === 'live' && b.roomId);
      if (nextHost) {
        spectateState.roomId = nextHost.roomId;
        spectateState.finishHandledRoomId = null;
        room = botEco.getLiveRoom(nextHost.roomId);
        if (room) {
          bindSpectateRoomHeaders(room);
          spectateBanner.classList.add('is-hidden');
        }
      }
      if (!room) return;
    }

    if (room.phase === 'drafting' && spectateState.finishHandledRoomId !== room.id) {
      spectateState.finishHandledRoomId = room.id;
      const winner = room.winner === 'police' ? room.police : room.thief;
      const winName = winner ? winner.name : '胜者';
      spectateBanner.textContent = `${winName} 胜出！正在 3D 抽卡选牌...`;
      spectateBanner.classList.remove('is-hidden');

      if (spectateState.queued && winner) {
        addTimer(() => {
          if (!spectateState.active) return;
          spectateBanner.textContent = `${winner.name} 已接下你的踢馆！发车...`;
          addTimer(() => {
            if (!spectateState.active) return;
            spectateState.active = false;
            startMatch({
              myRole: resolvePlayerRole(),
              oppBot: winner,
              oppDisplayName: winner.name
            });
          }, 900);
        }, 1450);
      }
    }

    spectateRenderer.render({
      viewMode: 'spectate',
      match: {
        policeS: room.policeS,
        thiefS: room.thiefS,
        remainSec: room.remainSec,
        policeName: room.police ? room.police.name : '警察',
        thiefName: room.thief ? room.thief.name : '小偷',
        policeKey: room.policeKey || 'F',
        thiefKey: room.thiefKey || 'J',
        bananaS: room.bananaS,
        thiefSlipping: room.thiefSlipping,
        fxMode: room.fxMode
      }
    }, timeSec, dt);
  }

  btnQueueChallenge.addEventListener('click', () => {
    if (!ensureNickname()) return;
    spectateState.queued = true;
    spectateState.queuePos = 1;
    renderSpectateQueueUi();
  });
  btnCancelQueue.addEventListener('click', () => {
    spectateState.queued = false;
    renderSpectateQueueUi();
  });
  btnLeaveSpectate.addEventListener('click', () => {
    spectateState.active = false;
    clearTransientTimers();
    showView('lobby');
  });

  // ------------------------------------------------------------------
  // 20s 1v1 实战与 26 键虚拟键盘
  // ------------------------------------------------------------------
  const match = {
    active: false,
    myRole: 'police',
    oppBotId: 'hydrogen',
    oppName: 'Hydrogen',
    oppRank: 1,
    oppStreak: 3,
    aiAgent: null,
    oppSlipping: false,
    policeS: 0.10,
    thiefS: 0.225, // 初始 10m = 10/80 = 0.125
    remainSec: 20,
    wordIdx: 0,
    syllables: [],
    curS: 0,
    curC: 0,
    combo: 0,
    hits: 0,
    misses: 0,
    charge: 0,
    maxCharge: 6,
    feverUntil: 0,
    blackoutUntil: 0,
    swapUntil: 0,
    swapPair: null,
    thiefSlipUntil: 0,
    bananaS: null,
    myKeyBubble: '',
    oppKeyBubble: '',
    autoStartAt: 0,
    shakeCur: false,
    lastVisFlags: '',
    keyMap: {}
  };

  function getPassiveLv(cardId) {
    const found = profile.slots.passives.find((s) => s && s.id === cardId);
    return found ? found.lv : 0;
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
      if (getPassiveLv(zid) > 0 && ZONES[zid] && ZONES[zid][targetKey]) {
        ZONES[zid][targetKey].forEach((k) => set.add(k));
      }
    });
    return set;
  }

  function loadWord(idx) {
    const w = WORD_BANK[idx % WORD_BANK.length];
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
    const isSwap = now < match.swapUntil && Array.isArray(match.swapPair);
    const { target, next } = getTargetAndNext();
    const neighbors = getUnlockedNeighborSet(target);

    Object.entries(match.keyMap).forEach(([k, btn]) => {
      btn.classList.remove('is-target', 'is-neighbor', 'is-next', 'is-swap', 'is-blackout', 'is-fever');
      let label = k.toUpperCase();
      if (isSwap) {
        if (k === match.swapPair[0]) label = match.swapPair[1].toUpperCase();
        if (k === match.swapPair[1]) label = match.swapPair[0].toUpperCase();
      }
      btn.textContent = label;

      if (isFever) {
        btn.classList.add('is-fever');
      } else if (k === target) {
        btn.classList.add('is-target');
      } else if (neighbors.has(k)) {
        btn.classList.add('is-neighbor');
      } else if (k === next) {
        btn.classList.add('is-next');
      }
      if (isSwap && (k === match.swapPair[0] || k === match.swapPair[1])) {
        btn.classList.add('is-swap');
      }
      if (isBlackout) {
        btn.classList.add('is-blackout');
      }
    });
  }

  function updateActiveSkillButton() {
    const act = profile.slots.active ? cardById[profile.slots.active.id] : null;
    if (!act) {
      activeSkillName.textContent = '未装备主动牌';
      activeSkillCharge.textContent = '赛后抽取解锁';
      btnUseActive.disabled = true;
      btnUseActive.classList.remove('is-ready');
      return;
    }
    activeSkillName.textContent = act.short_name;
    const ready = match.charge >= match.maxCharge;
    activeSkillCharge.textContent = ready ? '点击释放' : `${match.charge}/${match.maxCharge} 连击`;
    btnUseActive.disabled = !ready;
    btnUseActive.classList.toggle('is-ready', ready);
  }

  function advanceCursor() {
    const curSyl = match.syllables[match.curS] || '';
    match.curC += 1;
    if (match.curC >= curSyl.length) {
      match.curS += 1;
      match.curC = 0;
    }
    if (match.curS >= match.syllables.length) {
      match.wordIdx += 1;
      loadWord(match.wordIdx);
    } else {
      // Check auto_complete trigger
      if (getPassiveLv('auto_complete') > 0 && curSyl.length >= 3 && match.curC / curSyl.length >= 0.6) {
        match.autoStartAt = performance.now();
      } else {
        match.autoStartAt = 0;
      }
      renderSyllables();
      renderKeyboardVisuals();
    }
  }

  function handleKeyPress(rawKey) {
    if (!match.active) return;
    let letter = rawKey.toLowerCase();
    if (!match.keyMap[letter]) return;

    const now = performance.now();
    if (now < match.swapUntil && Array.isArray(match.swapPair)) {
      if (letter === match.swapPair[0]) letter = match.swapPair[1];
      else if (letter === match.swapPair[1]) letter = match.swapPair[0];
    }

    const isFever = now < match.feverUntil;
    const { target } = getTargetAndNext();
    const neighbors = getUnlockedNeighborSet(target);

    // 宽容省键：若已到韵母，按下一音节声母直接放行
    let skipStep = false;
    if (getPassiveLv('forgive_vowel') > 0 && match.curC >= 1 && match.curS + 1 < match.syllables.length) {
      const nextIni = match.syllables[match.curS + 1][0];
      if (letter === nextIni) skipStep = true;
    }

    // 模糊音：缺失 h / g 放行
    let fuzzyStep = false;
    if (getPassiveLv('fuzzy_pinyin') > 0 && (target === 'h' || target === 'g')) {
      const nextCh = (match.syllables[match.curS] || '')[match.curC + 1] || '';
      if (letter === nextCh) fuzzyStep = true;
    }

    const hit = isFever || letter === target || neighbors.has(letter) || skipStep || fuzzyStep;

    if (hit) {
      vibrateHit();
      match.hits += 1;
      match.combo += 1;
      match.shakeCur = false;
      match.charge = Math.min(match.maxCharge, match.charge + 1);
      match.myKeyBubble = letter.toUpperCase();

      const stepS = isFever ? 0.0155 : 0.0125;
      if (match.myRole === 'police') {
        match.policeS = Math.min(0.95, match.policeS + stepS);
      } else {
        match.thiefS = Math.min(0.95, match.thiefS + stepS);
      }

      if (skipStep) {
        match.curS += 1;
        match.curC = 1;
        if (match.curS >= match.syllables.length) {
          match.wordIdx += 1;
          loadWord(match.wordIdx);
        } else {
          renderSyllables();
          renderKeyboardVisuals();
        }
        matchToast.textContent = '宽容省键直通!';
      } else if (fuzzyStep) {
        advanceCursor();
        advanceCursor();
        matchToast.textContent = '模糊音自动补全!';
      } else {
        advanceCursor();
        matchToast.textContent = neighbors.has(letter) && letter !== target ? '邻键绿区生效!' : '命中推进!';
      }
    } else {
      // 打错不震动，仅轻微抖动字母
      match.misses += 1;
      match.combo = 0;
      match.shakeCur = true;
      matchToast.textContent = '敲错了，点亮橙键继续';
      renderSyllables();
    }

    const total = Math.max(1, match.hits + match.misses);
    matchComboEl.textContent = String(match.combo);
    matchAccEl.textContent = Math.round((match.hits / total) * 100) + '%';
    updateActiveSkillButton();
  }

  btnUseActive.addEventListener('click', () => {
    if (!match.active || match.charge < match.maxCharge || !profile.slots.active) return;
    const actId = profile.slots.active.id;
    match.charge = 0;
    updateActiveSkillButton();
    const now = performance.now();

    if (actId === 'shared_fever') {
      match.feverUntil = now + 4000;
      if (match.aiAgent) match.aiAgent.receiveDebuff('shared_fever', now, 4000);
      matchToast.textContent = '全场无双 4s! 乱按狂飙';
    } else if (actId === 'blackout_caps') {
      if (match.aiAgent) match.aiAgent.receiveDebuff('blackout_caps', now, 3500);
      matchToast.textContent = '对对手释放关灯无刻!';
    } else if (actId === 'banana_peel') {
      const targetS = match.myRole === 'police' ? match.thiefS : match.policeS;
      match.bananaS = Math.min(0.94, targetS + 0.015);
      match.thiefSlipUntil = now + 1200;
      if (match.aiAgent) match.aiAgent.receiveDebuff('banana_peel', now, 1200);
      matchToast.textContent = '扔出香蕉皮! 对手原地打滑';
    } else if (actId === 'key_swap') {
      if (match.aiAgent) match.aiAgent.receiveDebuff('key_swap', now, 4000);
      matchToast.textContent = '互换了对手一组高频键帽!';
    } else if (actId === 'faulty_key') {
      if (match.aiAgent) match.aiAgent.receiveDebuff('faulty_key', now, 4000);
      matchToast.textContent = '传染坏键盘给对手!';
    } else if (actId === 'dialect_drop') {
      if (match.aiAgent) match.aiAgent.receiveDebuff('dialect_drop', now, 3500);
      matchToast.textContent = '空投方言难词给对手!';
    } else if (actId === 'ai_instant_word') {
      if (match.myRole === 'police') match.policeS = Math.min(0.95, match.policeS + 0.045);
      else match.thiefS = Math.min(0.95, match.thiefS + 0.045);
      match.wordIdx += 1;
      loadWord(match.wordIdx);
      matchToast.textContent = 'AI 秒词瞬移前进!';
    } else {
      matchToast.textContent = '已释放主动干扰!';
    }
    renderKeyboardVisuals();
  });

  function startMatch({ myRole, oppBot = null, oppDisplayName = null }) {
    clearTransientTimers();
    const resolvedBot = oppBot || botEco.getBotById('hydrogen') || botEco.getLeaderboard()[0];
    const oppName = oppDisplayName || resolvedBot.name;
    const oppRole = myRole === 'police' ? 'thief' : 'police';
    const startMs = performance.now();

    match.active = true;
    match.myRole = myRole;
    match.oppBotId = resolvedBot.id;
    match.oppName = oppName;
    match.oppStreak = resolvedBot.streak || 0;
    match.oppRank = resolvedBot.rank || 1;
    match.oppSlipping = false;
    match.policeS = 0.10;
    match.thiefS = 0.225;
    match.remainSec = rulesCfg.match.round_duration_sec || 20;
    match.wordIdx = Math.floor(Math.random() * WORD_BANK.length);
    match.combo = 0;
    match.hits = 0;
    match.misses = 0;
    match.charge = 2; // 初始少量充能方便课堂首局体验主动卡
    match.feverUntil = 0;
    match.blackoutUntil = 0;
    match.swapUntil = 0;
    match.swapPair = null;
    match.thiefSlipUntil = 0;
    match.bananaS = null;
    match.myKeyBubble = 'F';
    match.oppKeyBubble = 'J';
    match.lastVisFlags = '';

    match.aiAgent = createHumanTypingAgent({
      persona: resolvedBot.persona || { archetype: '手速王' },
      role: oppRole,
      wordBank: WORD_BANK,
      cardsById: cardById,
      slots: resolvedBot.slots || { passives: [], active: null },
      startTimeMs: startMs
    });

    matchRoleTag.textContent = myRole === 'police' ? '我是警察' : '我是小偷';
    matchRoleTag.classList.toggle('is-thief', myRole === 'thief');
    matchVsLabel.textContent = (myRole === 'police' ? '追击 ' : '甩开 ') + oppName;
    matchComboEl.textContent = '0';
    matchAccEl.textContent = '100%';
    matchResultBanner.classList.add('is-hidden');
    matchAutoFill.style.width = '0%';
    matchAutoText.textContent = getPassiveLv('auto_complete') > 0 ? '读条补全就绪' : '读条补全(抽卡解锁)';

    loadWord(match.wordIdx);
    updateActiveSkillButton();
    showView('match');
  }

  function finishMatch(won, reasonText) {
    if (!match.active) return;
    match.active = false;
    matchResultBanner.textContent = reasonText;
    matchResultBanner.classList.remove('is-hidden');

    if (won) {
      profile.wins += 1;
      profile.winStreak += 1;
      profile.loseStreak = 0;
      profile.score += 30;
    } else {
      profile.losses += 1;
      profile.loseStreak += 1;
      profile.winStreak = 0;
      profile.score += 10;
    }
    saveProfile(profile);
    if (match.oppBotId) {
      botEco.recordHumanResult({ botId: match.oppBotId, humanWon: won });
    }
    updateRankBadge();
    renderLeaderboard(true);

    addTimer(() => {
      openDraftScreen(won, reasonText);
    }, 1050);
  }

  function applyAiActiveCardToHuman(fired, now) {
    const cid = fired.cardId;
    if (cid === 'blackout_caps') {
      match.blackoutUntil = now + 3500;
      matchToast.textContent = `${match.oppName} 触发关灯无刻!`;
    } else if (cid === 'key_swap') {
      match.swapPair = SWAP_CANDIDATES[Math.floor(Math.random() * SWAP_CANDIDATES.length)];
      match.swapUntil = now + 4000;
      matchToast.textContent = `${match.oppName} 互换了你的键帽!`;
    } else if (cid === 'banana_peel') {
      const targetS = match.myRole === 'police' ? match.policeS : match.thiefS;
      match.bananaS = Math.min(0.94, targetS + 0.01);
      match.thiefSlipUntil = now + 1200;
      matchToast.textContent = `${match.oppName} 甩出香蕉皮!`;
    } else if (cid === 'shared_fever') {
      match.feverUntil = now + 4000;
      matchToast.textContent = `${match.oppName} 开启全场无双!`;
    } else if (cid === 'faulty_key') {
      if (getPassiveLv('debounce_shield') > 0) {
        matchToast.textContent = '去抖电容挡下对方坏键盘!';
      } else {
        matchToast.textContent = `${match.oppName} 传染了坏键盘!`;
      }
    } else if (cid === 'dialect_drop') {
      matchToast.textContent = `${match.oppName} 空投了方言长词!`;
    } else if (cid === 'ai_instant_word') {
      matchToast.textContent = `${match.oppName} 触发 AI 秒词前冲!`;
    }
  }

  function stepMatch(dt, timeSec) {
    if (!match.active) return;
    const now = performance.now();
    match.remainSec = Math.max(0, match.remainSec - dt);

    // 自动补全读条
    if (match.autoStartAt > 0 && getPassiveLv('auto_complete') > 0) {
      const p = Math.min(1, (now - match.autoStartAt) / 650);
      matchAutoFill.style.width = `${Math.round(p * 100)}%`;
      if (p >= 1) {
        match.autoStartAt = 0;
        matchAutoFill.style.width = '0%';
        if (match.myRole === 'police') match.policeS = Math.min(0.95, match.policeS + 0.022);
        else match.thiefS = Math.min(0.95, match.thiefS + 0.022);
        match.wordIdx += 1;
        loadWord(match.wordIdx);
      }
    } else {
      matchAutoFill.style.width = '0%';
    }

    // 拟人化 AI 推进与真实按键气泡
    if (match.aiAgent) {
      const aiOut = match.aiAgent.step(now, dt, {
        policeS: match.policeS,
        thiefS: match.thiefS,
        remainSec: match.remainSec,
        trackMeters: mapCfg.world.track_meters
      });
      if (aiOut.advanceS > 0) {
        if (match.myRole === 'police') {
          match.thiefS = Math.min(0.95, match.thiefS + aiOut.advanceS);
        } else {
          match.policeS = Math.min(0.95, match.policeS + aiOut.advanceS);
        }
      }
      if (aiOut.keyBubble) match.oppKeyBubble = aiOut.keyBubble;
      match.oppSlipping = aiOut.slipping;
      if (aiOut.activeCardFired) {
        applyAiActiveCardToHuman(aiOut.activeCardFired, now);
      }
    }

    const visFlags = `${now < match.feverUntil ? 1 : 0}${now < match.blackoutUntil ? 1 : 0}${now < match.swapUntil ? 1 : 0}`;
    if (visFlags !== match.lastVisFlags) {
      match.lastVisFlags = visFlags;
      renderKeyboardVisuals();
    }

    let fxMode = 'normal';
    if (now < match.feverUntil) fxMode = 'fever';
    else if (now < match.blackoutUntil) fxMode = 'blackout';
    else if (now < match.thiefSlipUntil || match.oppSlipping) fxMode = 'banana';

    matchRenderer.render({
      viewMode: 'play',
      match: {
        policeS: match.policeS,
        thiefS: match.thiefS,
        focusRole: match.myRole,
        remainSec: match.remainSec,
        policeKey: match.myRole === 'police' ? match.myKeyBubble : match.oppKeyBubble,
        thiefKey: match.myRole === 'thief' ? match.myKeyBubble : match.oppKeyBubble,
        thiefSlipping: match.myRole === 'police' ? match.oppSlipping : now < match.thiefSlipUntil,
        bananaS: fxMode === 'banana' ? match.bananaS : null,
        fxMode,
        showHud: true
      }
    }, timeSec, dt);

    const caught = match.policeS >= match.thiefS;
    const escaped = match.thiefS >= 0.94 || match.remainSec <= 0;
    if (caught) {
      const won = match.myRole === 'police';
      finishMatch(won, won ? '抓捕成功！' : '被警察追上了');
    } else if (escaped) {
      const won = match.myRole === 'thief';
      finishMatch(won, won ? '成功逃脱！' : '小偷溜走了');
    }
  }

  btnQuitMatch.addEventListener('click', () => {
    match.active = false;
    clearTransientTimers();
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
  // 赛后 3D 肉鸽抽卡 + 场边踢馆弹窗
  // ------------------------------------------------------------------
  const draftState = {
    cards: [],
    gen: 0,
    canPick: false,
    pickedIdx: -1,
    awaitingReplace: null,
    keyEls: {},
    afterChallengeTimer: null
  };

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
      ? cardById[profile.slots.active.id].short_name
      : '主动';
    draftSlotDock.appendChild(aEl);
  }

  function getOwnedLevelsMap() {
    const m = {};
    profile.slots.passives.forEach((s) => { if (s) m[s.id] = s.lv; });
    return m;
  }

  function openDraftScreen(won, reasonText) {
    clearTransientTimers();
    draftVfx.resetEffects();
    draftCardArena.classList.remove('has-picked');
    draftPickBackdrop.style.removeProperty('--scrim-alpha');
    draftState.gen += 1;
    const myGen = draftState.gen;
    draftState.canPick = false;
    draftState.pickedIdx = -1;
    draftState.awaitingReplace = null;
    draftCountdownFill.style.width = '100%';
    Object.values(draftState.keyEls).forEach((el) => { el.className = 'mini-key'; });

    const ownedLevels = getOwnedLevelsMap();
    const res = rollDraft({
      cardsConfig: cardsCfg,
      dropRates: dropRatesCfg,
      context: {
        won,
        rankBottomHalf: profile.loseStreak >= 1,
        loseStreak: profile.loseStreak,
        winStreak: profile.winStreak,
        roundsSinceSsr: profile.roundsSinceSsr,
        ownedLevels,
        maxCardLevel: rulesCfg.roguelike.max_card_level
      }
    });

    const hasSsr = res.cards.some((c) => c.tier === 'SSR');
    profile.roundsSinceSsr = hasSsr ? 0 : profile.roundsSinceSsr + 1;
    saveProfile(profile);

    draftState.cards = res.cards;
    draftBanner.textContent = won ? `${reasonText} · 3选1` : `败者复仇 · 2选1`;
    draftBanner.style.background = won ? '#FACC15' : '#DDD6FE';
    renderDraftSlots(false);

    draftCardGrid.className = draftState.cards.length === 2 ? 'card-grid is-two' : 'card-grid';
    draftCardGrid.innerHTML = '';

    showView('draft');

    requestAnimationFrame(() => {
      draftVfx.resize();
      const entries = draftState.cards.map((card, idx) => {
        const style = themeCfg.card_tiers[card.tier];
        const ownedLv = ownedLevels[card.id] || 0;
        const slotTag = ownedLv > 0 ? `升Lv${ownedLv + 1}` : (card.slot_type === 'passive' ? '被动' : '主动');

        const wrap = document.createElement('div');
        wrap.className = `card-wrap rarity-${card.tier.toLowerCase()}`;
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
                    <span style="padding:2px 5px;border-radius:4px;border:1.5px solid #18181B;font-size:10.5px;font-weight:800;background:${ownedLv > 0 ? '#86EFAC' : '#FFFFFF'};">${slotTag}</span>
                  </div>
                  <div style="display:flex;flex-direction:column;align-items:center;gap:5px;text-align:center;">
                    ${cardSvgIcon(card.icon_id)}
                    <div style="font-size:12px;font-weight:900;">${card.name}</div>
                  </div>
                  <div style="background:rgba(255,255,255,0.82);border:1px solid rgba(24,24,27,0.2);border-radius:5px;padding:3px;font-size:10.5px;font-weight:600;text-align:center;line-height:1.2;">${card.desc}</div>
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

      draftStatusText.textContent = `防误触锁 ${rulesCfg.roguelike.draft_anti_misclick_ms}ms...`;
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
      }, rulesCfg.roguelike.draft_anti_misclick_ms);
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
    }
    equipDraftCard(idx, wrap, card, -1);
  }

  function equipDraftCard(idx, wrap, card, forcedIdx) {
    draftState.pickedIdx = idx;
    applyDraftSpotlight(idx, card, { persist: false });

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
        targetDomIdx = emptyIdx;
        profile.slots.passives[emptyIdx] = { id: card.id, lv: 1 };
      }
    } else {
      profile.slots.active = { id: card.id, lv: 1 };
    }
    saveProfile(profile);
    renderLobbyDeck();

    const pills = draftSlotDock.querySelectorAll('.slot-pill');
    draftVfx.flyCardToSlot(wrap, pills[targetDomIdx], card, () => {
      renderDraftSlots(false);
      Object.values(draftState.keyEls).forEach((el) => { el.className = 'mini-key'; });
      const targets = card.mini_kb_keys === 'ALL' ? Object.keys(draftState.keyEls) : card.mini_kb_keys;
      targets.forEach((k, i) => {
        if (draftState.keyEls[k]) {
          addTimer(() => draftState.keyEls[k].classList.add('fx-' + card.mini_kb_fx), i * 14);
        }
      });
      draftStatusText.textContent = `${label} [${card.name}]`;

      // 若胜出后有场边观众预约踢馆，弹出带对方排名的 5s 接战弹窗
      if (profile.winStreak >= 1) {
        addTimer(() => {
          if (currentView === 'draft') {
            const challenger = botEco.pickChallenger(match.oppBotId);
            if (challenger) openIncomingChallengeModal(challenger);
          }
        }, 700);
      }
    });
  }

  btnDraftSkip.addEventListener('click', () => {
    if (!draftState.canPick || draftState.pickedIdx !== -1) return;
    draftState.pickedIdx = -2;
    profile.score += 15;
    saveProfile(profile);
    Array.from(draftCardGrid.children).forEach((el) => el.classList.add('is-dimmed'));
    draftStatusText.textContent = '已跳过抽卡（+15 积分）';
  });

  btnDraftRematch.addEventListener('click', startQuickMatchmaking);
  btnDraftLobby.addEventListener('click', () => showView('lobby'));

  // ------------------------------------------------------------------
  // 收到场边踢馆邀请弹窗（5秒倒计时 + 对手当前排名）
  // ------------------------------------------------------------------
  let challengeCountdownId = null;
  let activeChallenger = null;

  function closeIncomingChallengeModal() {
    if (challengeCountdownId) {
      clearInterval(challengeCountdownId);
      challengeCountdownId = null;
    }
    modalChallenge.classList.add('is-hidden');
  }

  function openIncomingChallengeModal(challenger) {
    if (!ensureNickname()) return;
    closeIncomingChallengeModal();
    activeChallenger = challenger;
    challengeBadge.textContent = '场边踢馆邀请';
    challengerRankEl.textContent = `#${challenger.rank}`;
    challengerNameEl.textContent = challenger.name;
    challengerStatsEl.textContent = `当前第 ${challenger.rank} 名 · ${challenger.streak} 连胜`;
    challengeDescEl.textContent = '正在观战席向你发起 20 秒厚德大道 1v1 踢馆';
    challengeActionsEl.classList.remove('is-hidden');
    modalChallenge.classList.remove('is-hidden');

    let leftMs = 5000;
    const startedAt = performance.now();
    challengeCountdownId = setInterval(() => {
      const elapsed = performance.now() - startedAt;
      leftMs = Math.max(0, 5000 - elapsed);
      challengeTimerEl.textContent = (leftMs / 1000).toFixed(1) + 's';
      challengeBarFill.style.width = `${(leftMs / 5000) * 100}%`;
      if (leftMs <= 0) {
        closeIncomingChallengeModal();
      }
    }, 50);
  }

  btnAcceptChallenge.addEventListener('click', () => {
    const opp = activeChallenger || botEco.pickChallenger(null);
    closeIncomingChallengeModal();
    if (!opp) return;
    startMatch({
      myRole: resolvePlayerRole(),
      oppBot: opp,
      oppDisplayName: opp.name
    });
  });

  btnDeclineChallenge.addEventListener('click', () => {
    closeIncomingChallengeModal();
  });

  btnSimChallenge.addEventListener('click', () => {
    const challenger = botEco.pickChallenger(null);
    if (challenger) openIncomingChallengeModal(challenger);
  });

  // ------------------------------------------------------------------
  // 初始化 & 全局主动画循环
  // ------------------------------------------------------------------
  syncRoleButtons();
  updateRankBadge();
  renderLobbyDeck();
  renderLeaderboard(true);
  buildMatchKeyboard();
  buildDraftMiniKb();
  resizeActiveCanvases();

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

    botEco.tick(now, dt);

    if (currentView === 'lobby') {
      lobbyRenderer.render({ viewMode: 'lobby' }, timeSec, dt);
      renderLeaderboard(false);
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
