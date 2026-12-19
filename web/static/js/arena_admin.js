const TOKEN_STORAGE_KEY = "arena_admin_token";
const POLL_INTERVAL_MS = 3000;

const BOT_PRESETS = {
  chill: { skill_cps: 3.4, typo_rate: 9 },
  balanced: { skill_cps: 5.4, typo_rate: 6 },
  sweaty: { skill_cps: 7.8, typo_rate: 2 },
  chaos: { skill_cps: 5.8, typo_rate: 8 },
};

const TIERS = ["A", "S", "SS", "SSR"];

const BUFF_LABELS = {
  start_rocket: "起跑火箭",
  full_charge: "开局满充能",
  first_shield: "首击免疫盾",
};

const DEFAULT_WARMUP_ROSTER = [
  { nickname: "乐乐", pinned: false },
  { nickname: "111", pinned: false },
  { nickname: ".", pinned: false },
  { nickname: "ppp", pinned: false },
  { nickname: "daddy", pinned: false },
  { nickname: "一直烦串不串", pinned: false },
  { nickname: "kskbl", pinned: true },
  { nickname: "CA", pinned: false },
  { nickname: "219诗鬼", pinned: true },
  { nickname: "悲子", pinned: false },
  { nickname: "柳园第一深情", pinned: false },
  { nickname: "奶蛋", pinned: false },
];

const ANNOUNCEMENT_KIND_META = {
  megaphone: ["大喇叭", "badge-kind-megaphone"],
  bounty: ["悬赏通缉", "badge-kind-bounty"],
  bounty_claimed: ["赏金兑现", "badge-kind-claimed"],
};

let apiOrigin = "";

function parseAllowedApiOrigin(override, epCfg) {
  if (!override || !/^https?:\/\//i.test(override)) return "";
  let parsed;
  try {
    parsed = new URL(override);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  if (parsed.username || parsed.password) return "";
  const targetOrigin = parsed.origin;
  const allow = new Set();
  if (location.origin && location.origin !== "null") {
    allow.add(location.origin);
  }
  const cfgRaw = String(epCfg?.api_origin || "").trim();
  if (cfgRaw) {
    try {
      allow.add(new URL(cfgRaw).origin);
    } catch {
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

async function loadEndpoints() {
  const params = new URLSearchParams(location.search);
  const override = (params.get("api") || "").trim();
  if (override === "same") {
    apiOrigin = "";
    return;
  }
  const host = location.hostname;
  const isKnownLocal = ["localhost", "127.0.0.1", "47.122.111.202"].includes(host);
  const isKnownProdAlias = ["rime.xn--0iv.gay", "rime.是.gay"].includes(host);
  if (override) {
    const quickAllowed = parseAllowedApiOrigin(
      override,
      (isKnownLocal || isKnownProdAlias) ? { api_origin: "https://47.122.111.202" } : {}
    );
    if (quickAllowed) {
      apiOrigin = quickAllowed;
      return;
    }
  }
  if (isKnownLocal) {
    apiOrigin = "";
    return;
  }
  if (isKnownProdAlias) {
    apiOrigin = "https://47.122.111.202";
    return;
  }
  let cfg = {};
  try {
    const res = await fetch("/static/arena/config/endpoints.json?v=1");
    if (res.ok) {
      cfg = await res.json();
    }
  } catch {
    cfg = {};
  }
  const allowedOverride = parseAllowedApiOrigin(override, cfg);
  if (allowedOverride) {
    apiOrigin = allowedOverride;
    return;
  }
  apiOrigin = String(cfg?.api_origin || "").trim().replace(/\/+$/, "");
}

const state = {
  token: "",
  activeTab: "bots",
  autoRefresh: true,
  pollTimerId: null,
  pollInFlight: false,
  pollPending: false,
  pollPendingSilent: true,
  overview: null,
  bots: [],
  config: null,
  announcements: [],
  megaphoneSettings: { muted: false, cooldown_sec: 3.0 },
  megaphoneSettingsSynced: false,
  lastMegaphoneMuted: null,
  lastMegaphoneCooldown: null,
  warmup: null,
  warmupSettingsSynced: false,
  lastWarmupRetireStep: null,
  lastWarmupEggTrigger: null,
  lastWarmupMegaphoneText: null,
  boardSearchQuery: "",
};

const $ = (id) => document.getElementById(id);

function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function showToast(message, level = "info") {
  const stack = $("toast-stack");
  if (!stack) return;
  const item = document.createElement("div");
  item.className = `toast is-${level}`;
  item.textContent = message;
  stack.appendChild(item);
  window.setTimeout(() => {
    item.remove();
  }, 3400);
}

function formatAuthError(status, detail) {
  if (status === 401) {
    return "未输入管理员口令 (401)，请填写后重试。";
  }
  if (status === 403) {
    return "管理员口令错误 (403)，请核对服务端 ADMIN_TOKEN。";
  }
  if (status === 503) {
    return "服务端未配置 ADMIN_TOKEN (503)，请先设置环境变量后重启服务。";
  }
  return detail ? `请求失败 (${status}): ${detail}` : `请求失败 (${status})`;
}

async function apiFetch(path, options = {}) {
  const {
    method = "GET",
    body = undefined,
    tokenOverride = undefined,
    skipAuthGate = false,
  } = options;

  const headers = {};
  const effectiveToken = tokenOverride !== undefined ? tokenOverride : state.token;
  if (effectiveToken) {
    headers["X-Admin-Token"] = effectiveToken;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const url = path.startsWith("/") ? `${apiOrigin}${path}` : path;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutId = controller ? window.setTimeout(() => controller.abort(), 8000) : null;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller ? controller.signal : undefined,
    });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("请求超时 (8s)，请检查网络或服务状态");
    }
    throw err;
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const detail = data && typeof data.detail === "string" ? data.detail : "";
    const msg =
      response.status === 401 || response.status === 403 || response.status === 503
        ? formatAuthError(response.status, detail)
        : detail || `HTTP ${response.status}`;

    if (
      !skipAuthGate &&
      (response.status === 401 || response.status === 403 || response.status === 503)
    ) {
      logoutToAuthGate(msg);
    }
    const err = new Error(msg);
    err.status = response.status;
    throw err;
  }

  return data;
}

function showAuthError(msg) {
  const box = $("auth-error");
  if (!box) return;
  if (!msg) {
    box.textContent = "";
    box.classList.add("is-hidden");
    return;
  }
  box.textContent = msg;
  box.classList.remove("is-hidden");
}

function stopPolling() {
  if (state.pollTimerId !== null) {
    window.clearInterval(state.pollTimerId);
    state.pollTimerId = null;
  }
}

function startPolling() {
  stopPolling();
  if (!state.token || !state.autoRefresh) return;
  state.pollTimerId = window.setInterval(() => {
    if (state.autoRefresh && state.token && !document.hidden) {
      refreshLiveData({ silent: true });
    }
  }, POLL_INTERVAL_MS);
}

function logoutToAuthGate(errorMsg = "") {
  stopPolling();
  state.token = "";
  state.pollPending = false;
  state.megaphoneSettingsSynced = false;
  state.lastMegaphoneMuted = null;
  state.lastMegaphoneCooldown = null;
  state.warmup = null;
  state.warmupSettingsSynced = false;
  state.lastWarmupRetireStep = null;
  state.lastWarmupEggTrigger = null;
  state.lastWarmupMegaphoneText = null;
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  $("console-shell").classList.add("is-hidden");
  $("auth-gate").classList.remove("is-hidden");
  showAuthError(errorMsg);
}

async function enterConsole(token) {
  state.token = token;
  sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  showAuthError("");
  $("auth-gate").classList.add("is-hidden");
  $("console-shell").classList.remove("is-hidden");

  await Promise.all([refreshLiveData({ silent: true }), loadConfig()]);
  startPolling();
}

async function verifyAndLogin(token, { fromStorage = false } = {}) {
  const submitBtn = $("btn-auth-submit");
  if (submitBtn) submitBtn.disabled = true;
  try {
    await apiFetch("/api/arena/admin/auth", {
      tokenOverride: token,
      skipAuthGate: true,
    });
    await enterConsole(token);
    if (!fromStorage) {
      showToast("鉴权成功，已进入控制台", "success");
    }
  } catch (err) {
    if (fromStorage) {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
    showAuthError(err.message || "验证失败");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

/* ==================== 实时数据拉取与 KPI 渲染 ==================== */

function renderActiveTabContent() {
  if (state.activeTab === "bots") {
    renderWarmupCard();
    renderBotsTable();
  } else if (state.activeTab === "board") {
    renderRoomsTable();
    renderArenaLeaderboard();
    renderLegacyLeaderboard();
  } else if (state.activeTab === "megaphone") {
    renderAnnouncementsPanel();
  }
}

async function refreshLiveData({ silent = false } = {}) {
  if (!state.token) return;
  if (state.pollInFlight) {
    state.pollPending = true;
    if (!silent) state.pollPendingSilent = false;
    return;
  }
  state.pollInFlight = true;
  try {
    const [overview, botsRes] = await Promise.all([
      apiFetch("/api/arena/admin/overview"),
      apiFetch("/api/arena/admin/bots"),
    ]);
    state.overview = overview;
    state.bots = Array.isArray(botsRes?.bots) ? botsRes.bots : [];
    state.announcements = Array.isArray(overview?.announcements) ? overview.announcements : [];
    if (overview?.megaphone_settings) {
      state.megaphoneSettings = overview.megaphone_settings;
    }
    if (overview?.warmup) {
      state.warmup = overview.warmup;
    }
    renderKpis();
    renderActiveTabContent();
    updateSyncStamp();
    if (!silent) {
      showToast("数据已刷新", "success");
    }
  } catch (err) {
    if (!silent && err.status !== 401 && err.status !== 403 && err.status !== 503) {
      showToast(err.message || "刷新失败", "error");
    }
  } finally {
    state.pollInFlight = false;
    if (state.pollPending && state.token) {
      const nextSilent = state.pollPendingSilent;
      state.pollPending = false;
      state.pollPendingSilent = true;
      refreshLiveData({ silent: nextSilent });
    }
  }
}

function updateSyncStamp() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  $("sync-stamp").textContent = `最近同步 ${hh}:${mm}:${ss}`;
}

function renderKpis() {
  const stats = state.overview?.stats || {};
  $("kpi-human-online").textContent = String(stats.human_online ?? 0);
  $("kpi-human-sub").textContent = `总在线 ${stats.online_players ?? 0} · 排队 ${stats.queue_size ?? 0} · 峰值 ${stats.peak_online ?? 0}`;

  $("kpi-bots").textContent = `${stats.bot_online ?? 0} / ${stats.bot_total ?? 0}`;
  $("kpi-bots-sub").textContent = `活跃机器人 / 已部署总数`;

  $("kpi-rooms").textContent = String(stats.active_rooms ?? 0);
  $("kpi-rooms-sub").textContent = `完赛 ${stats.completed_matches ?? 0} 场 · 大屏 ${stats.screen_clients ?? 0}`;

  const p95 = Number(stats.tick_p95_ms ?? 0).toFixed(1);
  const maxTick = Number(stats.tick_max_ms ?? 0).toFixed(1);
  $("kpi-tick-p95").textContent = `${p95} ms`;
  $("kpi-tick-sub").textContent = `峰值 ${maxTick} ms · 丢帧 ${stats.dropped_frames ?? 0}`;

  $("kpi-boss-damage").textContent = String(stats.boss_damage ?? 0);
  $("kpi-msg-sub").textContent = `收发 ${stats.messages_in ?? 0} / ${stats.messages_out ?? 0} 条消息`;
}

/* ==================== Tab 1: 课堂暖场剧本 & 机器人管理 ==================== */

function renderWarmupCard(forceSync = false) {
  const w = state.warmup || {};
  const armed = Boolean(w.armed);
  const triggered = Boolean(w.triggered || w.started || w.active);
  const retireStep = Math.max(1, Number(w.retire_step ?? 3));
  const eggTrigger = Math.max(1, Number(w.egg_trigger_humans ?? 10));
  const megaphoneText = typeof w.megaphone_text === "string" && w.megaphone_text.trim()
    ? w.megaphone_text.trim()
    : "何意味";

  const peakHumans = Number(w.peak_humans ?? 0);
  const aliveNonPinned = Number(w.alive_non_pinned ?? 0);
  const alivePinned = Number(w.alive_pinned ?? 0);
  const aliveTotal = Number(w.alive_total ?? (aliveNonPinned + alivePinned));
  const eggFired = Boolean(w.egg_fired);

  const badge = $("warmup-status-badge");
  if (badge) {
    let badgeText = "未启用";
    let badgeCls = "badge badge-status-idle";
    if (!armed && aliveTotal === 0 && !triggered) {
      badgeText = "未启用";
      badgeCls = "badge badge-status-idle";
    } else if (armed && !triggered && aliveTotal === 0) {
      badgeText = "待命中·等首位真人";
      badgeCls = "badge badge-status-matching";
    } else if (aliveNonPinned > 0) {
      badgeText = `运行中·常规 ${aliveNonPinned}/10 + 常驻 ${alivePinned}`;
      badgeCls = "badge badge-status-playing";
    } else {
      badgeText = `常规已退完·常驻 ${alivePinned}`;
      badgeCls = "badge badge-status-idle";
    }
    badge.textContent = badgeText;
    badge.className = badgeCls;
  }

  const peakEl = $("warmup-peak-humans");
  if (peakEl) peakEl.textContent = String(peakHumans);

  const aliveEl = $("warmup-alive-bots");
  if (aliveEl) aliveEl.textContent = String(aliveTotal);

  const eggEl = $("warmup-egg-status");
  if (eggEl) {
    eggEl.textContent = eggFired ? "已触发" : "未触发";
    eggEl.className = eggFired ? "is-triggered" : "";
  }

  const stepInput = $("warmup-retire-step");
  const eggInput = $("warmup-egg-trigger");
  const megaInput = $("warmup-megaphone-text");
  const stepChanged = state.lastWarmupRetireStep !== retireStep;
  const eggChanged = state.lastWarmupEggTrigger !== eggTrigger;
  const megaChanged = state.lastWarmupMegaphoneText !== megaphoneText;
  if (!state.warmupSettingsSynced || forceSync || stepChanged || eggChanged || megaChanged) {
    state.warmupSettingsSynced = true;
    if (stepInput && document.activeElement !== stepInput && (forceSync || stepChanged)) {
      stepInput.value = String(retireStep);
      state.lastWarmupRetireStep = retireStep;
    }
    if (eggInput && document.activeElement !== eggInput && (forceSync || eggChanged)) {
      eggInput.value = String(eggTrigger);
      state.lastWarmupEggTrigger = eggTrigger;
    }
    if (megaInput && document.activeElement !== megaInput && (forceSync || megaChanged)) {
      megaInput.value = megaphoneText;
      state.lastWarmupMegaphoneText = megaphoneText;
    }
  }

  const rosterBox = $("warmup-roster-chips");
  if (rosterBox) {
    const rawRoster = Array.isArray(w.roster) && w.roster.length ? w.roster : DEFAULT_WARMUP_ROSTER;
    const html = rawRoster
      .map((item) => {
        if (typeof item === "string") {
          const isPerm = item === "kskbl" || item === "219诗鬼";
          return `<span class="warmup-chip${isPerm ? " is-permanent" : ""}">${escapeHtml(item)}${isPerm ? "(常驻)" : ""}</span>`;
        }
        const nick = String(item?.nickname ?? "");
        const isPerm = Boolean(item?.pinned);
        return `<span class="warmup-chip${isPerm ? " is-permanent" : ""}">${escapeHtml(nick)}${isPerm ? "(常驻)" : ""}</span>`;
      })
      .join("");
    if (rosterBox.dataset.renderedSig !== html) {
      rosterBox.dataset.renderedSig = html;
      rosterBox.innerHTML = html;
    }
  }

  const toggleBtn = $("btn-warmup-toggle");
  if (toggleBtn) {
    toggleBtn.textContent = armed ? "关闭自动暖场" : "开启自动暖场待命";
    toggleBtn.className = armed ? "btn warmup-btn is-armed" : "btn btn-primary warmup-btn";
  }
}

function readWarmupFormPayload(armed) {
  const retire_step = Math.max(1, Math.min(50, Math.round(Number($("warmup-retire-step")?.value || 3))));
  const egg_trigger_humans = Math.max(1, Math.min(200, Math.round(Number($("warmup-egg-trigger")?.value || 10))));
  const megaphone_text = String($("warmup-megaphone-text")?.value || "").trim() || "何意味";
  return {
    armed: Boolean(armed),
    retire_step,
    egg_trigger_humans,
    megaphone_text,
  };
}

async function saveWarmupSettings(nextArmed, okMsg) {
  const payload = readWarmupFormPayload(nextArmed);
  try {
    const res = await apiFetch("/api/arena/admin/warmup", {
      method: "PUT",
      body: payload,
    });
    if (res?.warmup) {
      state.warmup = res.warmup;
    } else if (res && typeof res === "object") {
      state.warmup = { ...(state.warmup || {}), ...res, ...payload };
    }
    renderWarmupCard(true);
    showToast(okMsg, "success");
    await refreshLiveData({ silent: true });
  } catch (err) {
    showToast(err.message || "更新暖场设置失败", "error");
  }
}

function statusLabel(status) {
  const map = {
    idle: ["空闲", "badge-status-idle"],
    matching: ["匹配中", "badge-status-matching"],
    playing: ["对战中", "badge-status-playing"],
    offline: ["已停用", "badge-status-offline"],
  };
  const entry = map[status] || [status || "未知", "badge-status-idle"];
  return `<span class="badge ${entry[1]}">${escapeHtml(entry[0])}</span>`;
}

function renderBotsTable() {
  const tbody = $("bots-tbody");
  const bots = state.bots || [];
  $("bot-table-count").textContent = String(bots.length);

  if (!bots.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">暂无机器人，请在左侧创建或批量投放。</td></tr>';
    return;
  }

  // 如果用户正在直接编辑某一行速度输入框或切换阵营下拉框，保留焦点避免打断
  const activeEl = document.activeElement;
  const focusedBotAction =
    activeEl && activeEl.dataset ? activeEl.dataset.action : null;
  if (focusedBotAction === "bot-cps-input" || focusedBotAction === "bot-role") return;

  tbody.innerHTML = bots
    .map((bot) => {
      const id = escapeHtml(bot.bot_id);
      const nick = escapeHtml(bot.nickname);
      const typoPct = Math.round(Number(bot.typo_rate || 0) * 100);
      const cps = Number(bot.skill_cps || 5.0).toFixed(1);
      const role = bot.role_pref || "auto";
      const enabled = Boolean(bot.enabled);
      const autoQueue = Boolean(bot.auto_queue);

      return `
        <tr data-bot-id="${id}">
          <td data-label="ID / 昵称">
            <div class="cell-stack">
              <span class="cell-main">${nick}</span>
              <span class="mono-id">${id} · ${escapeHtml(bot.persona || "balanced")}</span>
            </div>
          </td>
          <td data-label="状态">
            <div class="cell-stack">
              ${statusLabel(bot.status)}
              ${bot.room_id ? `<span class="mono-id">${escapeHtml(bot.room_id)}</span>` : ""}
            </div>
          </td>
          <td data-label="阵营">
            <select class="select-input select-compact" data-action="bot-role" data-id="${id}" aria-label="机器人阵营 ${nick}">
              <option value="auto" ${role === "auto" ? "selected" : ""}>自动</option>
              <option value="police" ${role === "police" ? "selected" : ""}>警察</option>
              <option value="thief" ${role === "thief" ? "selected" : ""}>小偷</option>
            </select>
          </td>
          <td data-label="速度 / 失误">
            <div class="inline-controls">
              <button type="button" class="btn btn-secondary btn-xs" data-action="bot-cps-step" data-id="${id}" data-delta="-0.5" aria-label="减速 0.5">-0.5</button>
              <input
                type="number"
                class="text-input text-input-compact"
                min="2.0"
                max="10.0"
                step="0.1"
                value="${cps}"
                data-action="bot-cps-input"
                data-id="${id}"
                aria-label="机器人速度 ${nick}"
              />
              <button type="button" class="btn btn-secondary btn-xs" data-action="bot-cps-step" data-id="${id}" data-delta="0.5" aria-label="加速 0.5">+0.5</button>
              <span class="cell-sub">失误 ${typoPct}%</span>
            </div>
          </td>
          <td data-label="积分 / 战绩">
            <div class="cell-stack">
              <span class="cell-main">${Number(bot.score ?? 100)} 分</span>
              <span class="cell-sub">${bot.wins ?? 0}胜 ${bot.losses ?? 0}负 · ${bot.win_streak ?? 0}连胜</span>
            </div>
          </td>
          <td data-label="开关控制">
            <div class="inline-controls">
              <button
                type="button"
                class="btn btn-xs ${enabled ? "btn-secondary" : "btn-danger-outline"}"
                data-action="bot-toggle-enabled"
                data-id="${id}"
                data-next="${enabled ? "0" : "1"}"
              >${enabled ? "已启用" : "已停用"}</button>
              <button
                type="button"
                class="btn btn-xs ${autoQueue ? "btn-secondary" : "btn-ghost"}"
                data-action="bot-toggle-queue"
                data-id="${id}"
                data-next="${autoQueue ? "0" : "1"}"
              >${autoQueue ? "自动排队:开" : "自动排队:关"}</button>
            </div>
          </td>
          <td class="actions-cell" data-label="操作">
            <button type="button" class="btn btn-danger-outline btn-xs" data-action="bot-delete" data-id="${id}">删除</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function handleCreateBots(count) {
  const nickname = count === 1 ? $("bot-nickname").value.trim() : "";
  const role_pref = $("bot-role-pref").value;
  const persona = $("bot-persona").value;
  const skill_cps = Number($("bot-skill-cps").value);
  const typo_rate = Number($("bot-typo-rate").value) / 100;
  const auto_queue = $("bot-auto-queue").checked;

  try {
    const res = await apiFetch("/api/arena/admin/bots", {
      method: "POST",
      body: {
        nickname,
        role_pref,
        skill_cps,
        typo_rate,
        persona,
        auto_queue,
        count,
      },
    });
    if (Array.isArray(res?.bots)) {
      state.bots = res.bots;
      renderBotsTable();
    }
    if (count === 1) {
      $("bot-nickname").value = "";
    }
    showToast(`成功创建 ${res?.created?.length ?? count} 个机器人`, "success");
    await refreshLiveData({ silent: true });
  } catch (err) {
    showToast(err.message || "创建机器人失败", "error");
  }
}

async function patchBot(botId, payload, okMsg) {
  try {
    await apiFetch(`/api/arena/admin/bots/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      body: payload,
    });
    if (okMsg) showToast(okMsg, "success");
    await refreshLiveData({ silent: true });
  } catch (err) {
    showToast(err.message || "更新机器人失败", "error");
  }
}

async function deleteBot(botId) {
  try {
    await apiFetch(`/api/arena/admin/bots/${encodeURIComponent(botId)}`, {
      method: "DELETE",
    });
    showToast(`已移除机器人 ${botId}`, "success");
    await refreshLiveData({ silent: true });
  } catch (err) {
    showToast(err.message || "删除机器人失败", "error");
  }
}

/* ==================== Tab 2: 榜单与房间 ==================== */

function getCardDisplayName(cardId) {
  const cards = state.config?.cards || [];
  const found = cards.find((c) => c.id === cardId);
  return found ? found.short_name || found.name || cardId : cardId;
}

function renderRoomsTable() {
  const tbody = $("rooms-tbody");
  const rooms = state.overview?.active_rooms || [];
  $("rooms-table-count").textContent = String(rooms.length);

  if (!rooms.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">当前没有正在进行的对局房间。</td></tr>';
    return;
  }

  const trackLen = Number(state.config?.rules?.match?.track_length_meters || 80);

  tbody.innerHTML = rooms
    .map((room) => {
      const pPos = Number(room.police_pos || 0);
      const tPos = Number(room.thief_pos || 0);
      const pPct = Math.max(0, Math.min(100, (pPos / trackLen) * 100)).toFixed(1);
      const tPct = Math.max(0, Math.min(100, (tPos / trackLen) * 100)).toFixed(1);
      const gap = Math.max(0, tPos - pPos).toFixed(1);

      return `
        <tr>
          <td data-label="房间 ID"><span class="mono-id">${escapeHtml(room.room_id)}</span></td>
          <td data-label="警察 vs 小偷">
            <div class="cell-stack">
              <span><strong>警察:</strong> ${escapeHtml(room.police)}</span>
              <span><strong>小偷:</strong> ${escapeHtml(room.thief)}</span>
            </div>
          </td>
          <td data-label="赛道进度 (米)">
            <div class="track-progress">
              <div class="track-bar-row">
                <span class="track-role-tag is-police">警</span>
                <div class="progress-track"><div class="progress-fill is-police" style="width:${pPct}%"></div></div>
                <span>${pPos.toFixed(1)}m</span>
              </div>
              <div class="track-bar-row">
                <span class="track-role-tag is-thief">贼</span>
                <div class="progress-track"><div class="progress-fill is-thief" style="width:${tPct}%"></div></div>
                <span>${tPos.toFixed(1)}m</span>
              </div>
              <span class="cell-sub">实时间距: ${gap} m / 赛道 ${trackLen} m</span>
            </div>
          </td>
          <td data-label="剩余时间"><strong>${Number(room.remain_sec ?? 0).toFixed(1)}s</strong></td>
          <td data-label="观战 / 道具次数">观战 ${room.spectators ?? 0} 人 · 道具 ${room.chaos_count ?? 0} 次</td>
        </tr>
      `;
    })
    .join("");
}

function renderArenaLeaderboard() {
  const tbody = $("arena-lb-tbody");
  const rows = state.overview?.leaderboard || [];
  $("arena-lb-count").textContent = String(rows.length);

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">暂无在线或历史玩家记录。</td></tr>';
    return;
  }

  const query = (state.boardSearchQuery || $("board-search-input")?.value || "").trim().toLowerCase();
  const filteredRows = query
    ? rows.filter((player) => {
        const nick = String(player.nickname || "").toLowerCase();
        const pid = String(player.player_id || "").toLowerCase();
        const code = String(player.invite_code || "").toLowerCase();
        return nick.includes(query) || pid.includes(query) || code.includes(query);
      })
    : rows;

  if (!filteredRows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">未找到匹配的玩家。</td></tr>';
    return;
  }

  tbody.innerHTML = filteredRows
    .map((player) => {
      const pid = escapeHtml(player.player_id);
      const nick = escapeHtml(player.nickname);
      const inviteCodeBadge = player.invite_code
        ? `<span class="badge badge-code">#${escapeHtml(player.invite_code)}</span>`
        : "";
      const coinsVal = Number(player.coins ?? 0);
      const bountyVal = Number(player.bounty_coins ?? 0);
      const passives = player.passives && typeof player.passives === "object" ? player.passives : {};
      const passiveChips = Object.entries(passives).map(
        ([cid, lv]) => `<span class="deck-chip">${escapeHtml(getCardDisplayName(cid))} Lv.${lv}</span>`,
      );
      if (player.active_card) {
        const stockNum = Math.max(1, Number(player.active_stock ?? 1));
        passiveChips.push(
          `<span class="deck-chip is-active-chip">[主动] ${escapeHtml(getCardDisplayName(player.active_card))} x${stockNum}</span>`,
        );
      }
      const nextBuffs = Array.isArray(player.next_match_buffs) ? player.next_match_buffs : [];
      nextBuffs.forEach((b) => {
        passiveChips.push(
          `<span class="deck-chip is-buff-chip">[加成] ${escapeHtml(BUFF_LABELS[b] || b)}</span>`,
        );
      });
      const deckHtml = passiveChips.length
        ? `<div class="deck-summary">${passiveChips.join("")}</div>`
        : '<span class="cell-sub">空卡槽</span>';

      return `
        <tr>
          <td data-label="排名"><strong>#${player.rank}</strong></td>
          <td data-label="昵称">
            <div class="inline-controls">
              <span class="cell-main">${nick}</span>
              ${inviteCodeBadge}
              ${player.is_bot ? '<span class="badge badge-ai">[AI]</span>' : '<span class="badge badge-human">真人</span>'}
            </div>
            <div class="mono-id">${pid}</div>
          </td>
          <td data-label="积分"><strong>${player.score ?? 0}</strong></td>
          <td data-label="金币 / 赏金">
            <div class="cell-stack">
              <span class="cell-main">${coinsVal} 金</span>
              ${bountyVal > 0 ? `<span class="badge badge-bounty">赏金 ${bountyVal}</span>` : '<span class="cell-sub">赏金 0</span>'}
            </div>
          </td>
          <td data-label="胜 / 负 / 连胜">${player.wins ?? 0}胜 / ${player.losses ?? 0}负 · ${player.win_streak ?? 0}连胜</td>
          <td data-label="当前状态">
            <div class="cell-stack">
              ${statusLabel(player.status)}
              ${player.room_id ? `<span class="mono-id">${escapeHtml(player.room_id)}</span>` : ""}
            </div>
          </td>
          <td data-label="卡槽摘要">${deckHtml}</td>
          <td class="actions-cell" data-label="管理操作">
            <div class="inline-controls">
              <button type="button" class="btn btn-secondary btn-xs" data-action="quick-rename" data-id="${pid}">合规改名</button>
              <button type="button" class="btn btn-secondary btn-xs" data-action="player-edit" data-id="${pid}">编辑数据/卡槽</button>
              <button type="button" class="btn btn-secondary btn-xs" data-action="player-reset-deck" data-id="${pid}">清空卡槽</button>
              <button type="button" class="btn btn-danger-outline btn-xs" data-action="player-delete" data-id="${pid}">移除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderLegacyLeaderboard() {
  const legacy = state.overview?.legacy_leaderboard || {};
  const rows = legacy.leaderboard || [];
  $("legacy-lb-total").textContent = String(legacy.total ?? rows.length);
  const tbody = $("legacy-lb-tbody");

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">暂无原版诊断记录。</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((item) => {
      const rules = Array.isArray(item.rules) ? item.rules : [];
      const rulesText = rules.length ? rules.map((r) => escapeHtml(r)).join(" · ") : "-";
      const created = item.created_at ? escapeHtml(String(item.created_at).replace("T", " ").slice(0, 19)) : "-";
      return `
        <tr>
          <td><strong>#${item.rank}</strong></td>
          <td><strong>${escapeHtml(item.nickname)}</strong></td>
          <td>${Number(item.cpm ?? 0).toFixed(1)}</td>
          <td>${Number(item.accuracy ?? 0).toFixed(1)}%</td>
          <td><strong>${Number(item.score ?? 0).toFixed(1)}</strong></td>
          <td>
            <div class="cell-stack">
              <span class="cell-main">${escapeHtml(item.title || "-")}</span>
              <span class="cell-sub">${rulesText}</span>
            </div>
          </td>
          <td><span class="mono-id">${created}</span></td>
        </tr>
      `;
    })
    .join("");
}

async function resetLeaderboard(target, keepBots, confirmText) {
  if (!window.confirm(confirmText)) return;
  try {
    await apiFetch("/api/arena/admin/leaderboard/reset", {
      method: "POST",
      body: { target, keep_bots: keepBots },
    });
    showToast("榜单重置完成", "success");
    await refreshLiveData({ silent: true });
  } catch (err) {
    showToast(err.message || "清榜失败", "error");
  }
}

function populatePlayerModalCardOptions() {
  const cards = state.config?.cards || [];
  const passiveCards = cards.filter((c) => c.slot_type === "passive");
  const activeCards = cards.filter((c) => c.slot_type === "active");

  const passiveOptsHtml =
    '<option value="">空槽位</option>' +
    passiveCards
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || c.short_name || c.id)} (${escapeHtml(c.tier || "A")})</option>`,
      )
      .join("");

  document.querySelectorAll(".edit-passive-card").forEach((sel) => {
    sel.innerHTML = passiveOptsHtml;
  });

  const activeSel = $("edit-player-active-card");
  if (activeSel) {
    activeSel.innerHTML =
      '<option value="">无</option>' +
      activeCards
        .map(
          (c) =>
            `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || c.short_name || c.id)} (${escapeHtml(c.tier || "S")})</option>`,
        )
        .join("");
  }
}

function openPlayerModal(playerId) {
  const rows = state.overview?.leaderboard || [];
  const target = rows.find((p) => p.player_id === playerId);
  if (!target) {
    showToast("未在当前榜单中找到该玩家", "warn");
    return;
  }
  populatePlayerModalCardOptions();

  $("edit-player-id").value = target.player_id;
  $("edit-player-nickname").value = target.nickname || "";
  $("edit-player-score").value = String(target.score ?? 100);
  $("edit-player-coins").value = String(target.coins ?? 40);
  $("edit-player-bounty").value = String(target.bounty_coins ?? 0);
  $("edit-player-wins").value = String(target.wins ?? 0);
  $("edit-player-losses").value = String(target.losses ?? 0);
  $("edit-player-streak").value = String(target.win_streak ?? 0);

  const passiveEntries = Object.entries(target.passives || {}).slice(0, 4);
  document.querySelectorAll(".edit-passive-card").forEach((sel, idx) => {
    const entry = passiveEntries[idx];
    const lvSel = document.querySelector(`.edit-passive-level[data-slot="${sel.dataset.slot}"]`);
    if (entry) {
      sel.value = entry[0];
      if (lvSel) lvSel.value = String(Math.max(1, Math.min(3, Number(entry[1] || 1))));
    } else {
      sel.value = "";
      if (lvSel) lvSel.value = "1";
    }
  });

  const activeCardId = target.active_card || "";
  $("edit-player-active-card").value = activeCardId;
  $("edit-player-active-stock").value = activeCardId ? String(Math.max(1, Number(target.active_stock ?? 1))) : "0";

  const buffs = Array.isArray(target.next_match_buffs) ? target.next_match_buffs : [];
  document.querySelectorAll('input[name="edit-next-buff"]').forEach((cb) => {
    cb.checked = buffs.includes(cb.value);
  });

  $("player-modal-backdrop").classList.remove("is-hidden");
}

function closePlayerModal() {
  $("player-modal-backdrop").classList.add("is-hidden");
}

/* ==================== Tab 4: 小喇叭管理 ==================== */

function renderAnnouncementsPanel(syncInputs = false) {
  const badge = $("megaphone-status-badge");
  const muted = Boolean(state.megaphoneSettings?.muted);
  const cooldown = Number(state.megaphoneSettings?.cooldown_sec ?? 3.0);
  if (badge) {
    badge.textContent = muted ? `全服禁言中 · 冷却 ${cooldown}s` : `正常发言 · 冷却 ${cooldown}s`;
    badge.className = `badge ${muted ? "badge-status-offline" : "badge-status-playing"}`;
  }

  const quickMuteBtn = $("btn-quick-mute");
  if (quickMuteBtn) {
    quickMuteBtn.textContent = muted ? "恢复玩家大喇叭" : "一键静音大喇叭";
    quickMuteBtn.className = muted
      ? "btn btn-primary btn-quick-mute is-active"
      : "btn btn-danger btn-quick-mute";
  }

  const mutedCb = $("megaphone-muted-checkbox");
  const cooldownInput = $("megaphone-cooldown-input");
  const mutedChanged = state.lastMegaphoneMuted !== muted;
  const cooldownChanged = state.lastMegaphoneCooldown !== cooldown;
  if (!state.megaphoneSettingsSynced || syncInputs || mutedChanged || cooldownChanged) {
    state.megaphoneSettingsSynced = true;
    if (mutedCb && document.activeElement !== mutedCb && (syncInputs || mutedChanged)) {
      mutedCb.checked = muted;
      state.lastMegaphoneMuted = muted;
    }
    if (cooldownInput && document.activeElement !== cooldownInput && (syncInputs || cooldownChanged)) {
      cooldownInput.value = String(cooldown);
      state.lastMegaphoneCooldown = cooldown;
    }
  }

  const items = state.announcements || [];
  const countEl = $("announcements-count");
  if (countEl) countEl.textContent = String(items.length);
  const tbody = $("announcements-tbody");
  if (!tbody) return;

  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂无全服广播记录。</td></tr>';
    return;
  }

  tbody.innerHTML = items
    .map((item) => {
      const id = Number(item.id ?? 0);
      const kindMeta = ANNOUNCEMENT_KIND_META[item.kind] || [item.kind || "广播", "badge-status-idle"];
      return `
        <tr>
          <td data-label="ID"><span class="mono-id">#${id}</span></td>
          <td data-label="类型"><span class="badge ${kindMeta[1]}">${escapeHtml(kindMeta[0])}</span></td>
          <td data-label="发送者"><strong>${escapeHtml(item.sender || "系统广播")}</strong></td>
          <td data-label="广播内容">${escapeHtml(item.text || "")}</td>
          <td class="actions-cell" data-label="操作">
            <button type="button" class="btn btn-danger-outline btn-xs" data-action="ann-delete" data-id="${id}">
              撤回删除
            </button>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function saveMegaphoneSettings(muted, cooldownSec, okMsg = "大喇叭设置已保存") {
  const clampedCooldown = Math.max(0, Math.min(60, Number(cooldownSec ?? 0)));
  try {
    const res = await apiFetch("/api/arena/admin/announcements/settings", {
      method: "PUT",
      body: { muted: Boolean(muted), cooldown_sec: clampedCooldown },
    });
    state.megaphoneSettings = {
      muted: Boolean(res?.muted),
      cooldown_sec: Number(res?.cooldown_sec ?? clampedCooldown),
    };
    renderAnnouncementsPanel(true);
    showToast(okMsg, "success");
  } catch (err) {
    renderAnnouncementsPanel(true);
    showToast(err.message || "保存大喇叭设置失败", "error");
  }
}

/* ==================== Tab 3: 概率与规则配置 ==================== */

async function loadConfig({ notify = false } = {}) {
  try {
    const cfg = await apiFetch("/api/arena/admin/config");
    state.config = cfg;
    populateDropRatesForm();
    renderCardsTable();
    populateRulesForm();
    if (notify) showToast("已重新加载服务端配置", "success");
  } catch (err) {
    showToast(err.message || "加载配置失败", "error");
  }
}

function getPoolPrefix(poolName) {
  if (poolName === "winner") return "winner";
  if (poolName === "starter") return "starter";
  return "loser";
}

function getActivePoolNames() {
  const pools = state.config?.drop_rates?.pools || {};
  const names = ["winner", "loser_revenge"];
  if (pools && Object.prototype.hasOwnProperty.call(pools, "starter") && pools.starter) {
    names.push("starter");
  }
  return names;
}

function updatePoolSumBadge(poolName) {
  const prefix = getPoolPrefix(poolName);
  const badge = $(`sum-badge-${poolName}`);
  if (!badge) return 0;
  let sum = 0;
  for (const tier of TIERS) {
    const input = $(`prob-${prefix}-${tier}`);
    const val = Number(input?.value || 0);
    sum += Number.isFinite(val) ? val : 0;
  }
  const rounded = Math.round(sum * 100) / 100;
  badge.textContent = `当前总和: ${rounded}%`;
  if (Math.abs(sum - 100) > 0.05) {
    badge.classList.add("is-invalid");
  } else {
    badge.classList.remove("is-invalid");
  }
  return sum;
}

function normalizePool(poolName) {
  const prefix = getPoolPrefix(poolName);
  const inputs = TIERS.map((tier) => $(`prob-${prefix}-${tier}`)).filter(Boolean);
  if (!inputs.length) return;
  const vals = inputs.map((el) => Math.max(0, Number(el.value || 0)));
  const total = vals.reduce((acc, v) => acc + v, 0);

  if (total <= 0) {
    const even = [25, 25, 25, 25];
    inputs.forEach((el, i) => {
      el.value = String(even[i]);
    });
  } else {
    const scaled = vals.map((v) => Math.round((v / total) * 1000) / 10);
    const diff = Math.round((100 - scaled.reduce((a, b) => a + b, 0)) * 10) / 10;
    let maxIdx = 0;
    for (let i = 1; i < scaled.length; i += 1) {
      if (scaled[i] > scaled[maxIdx]) maxIdx = i;
    }
    scaled[maxIdx] = Math.round((scaled[maxIdx] + diff) * 10) / 10;
    inputs.forEach((el, i) => {
      el.value = String(scaled[i]);
    });
  }
  updatePoolSumBadge(poolName);
}

function populateDropRatesForm() {
  const dr = state.config?.drop_rates;
  if (!dr || !dr.pools) return;

  const hasStarter = Boolean(Object.prototype.hasOwnProperty.call(dr.pools, "starter") && dr.pools.starter);
  const starterCard = $("pool-card-starter");
  if (starterCard) {
    starterCard.classList.toggle("is-hidden", !hasStarter);
  }
  const starterSimOpt = $("sim-pool-starter");
  if (starterSimOpt) {
    starterSimOpt.disabled = !hasStarter;
    starterSimOpt.hidden = !hasStarter;
    if (!hasStarter && $("sim-pool")?.value === "starter") {
      $("sim-pool").value = "winner";
    }
  }

  for (const poolName of getActivePoolNames()) {
    const prefix = getPoolPrefix(poolName);
    const pool = dr.pools[poolName] || {};
    const probs = pool.tier_probs || {};
    const muls = pool.category_multipliers || {};

    for (const tier of TIERS) {
      const input = $(`prob-${prefix}-${tier}`);
      if (input) input.value = String(probs[tier] ?? 0);
    }
    const imeEl = $(`mul-${prefix}-ime`);
    const chaosEl = $(`mul-${prefix}-chaos`);
    if (imeEl) imeEl.value = String(muls.ime_assist ?? 1.0);
    if (chaosEl) chaosEl.value = String(muls.chaos ?? 1.0);
    updatePoolSumBadge(poolName);
  }

  const rb = dr.rubber_banding || {};
  const bottom = rb.rank_bottom_50_pct || {};
  const lose = rb.lose_streak_2_plus || {};
  const win = rb.win_streak_3_plus || {};

  $("rb-bottom-chaos").value = String(bottom.chaos_weight_mul ?? 1.35);
  $("rb-lose-chaos").value = String(lose.chaos_weight_mul ?? 1.6);
  $("rb-lose-min-tier").value = String(lose.guarantee_min_tier || "S");
  $("rb-win-chaos").value = String(win.chaos_weight_mul ?? 0.85);

  for (const tier of TIERS) {
    $(`rb-bottom-d${tier}`).value = String(bottom.tier_deltas?.[tier] ?? 0);
    $(`rb-lose-d${tier}`).value = String(lose.tier_deltas?.[tier] ?? 0);
    $(`rb-win-d${tier}`).value = String(win.tier_deltas?.[tier] ?? 0);
  }

  const rules = dr.rules || {};
  $("dr-pity-rounds").value = String(rules.ssr_pity_after_rounds ?? 4);
  $("dr-pity-mul").value = String(rules.ssr_pity_multiplier ?? 2.0);
  $("dr-max-ssr").value = String(rules.max_ssr_per_draft ?? 1);
}

function collectDropRatesPayload() {
  const base = deepClone(state.config?.drop_rates || { version: "1.0.0", tiers: [...TIERS], pools: {}, rubber_banding: {}, rules: {} });

  for (const poolName of getActivePoolNames()) {
    const prefix = getPoolPrefix(poolName);
    const sum = updatePoolSumBadge(poolName);
    if (Math.abs(sum - 100) > 0.05) {
      throw new Error(`卡池 ${poolName} 的概率总和为 ${sum}% ，必须等于 100%`);
    }
    base.pools[poolName] = base.pools[poolName] || {};
    base.pools[poolName].tier_probs = {
      A: parseFiniteNumber($(`prob-${prefix}-A`).value, `${poolName} A级概率`, { min: 0, max: 100 }),
      S: parseFiniteNumber($(`prob-${prefix}-S`).value, `${poolName} S级概率`, { min: 0, max: 100 }),
      SS: parseFiniteNumber($(`prob-${prefix}-SS`).value, `${poolName} SS级概率`, { min: 0, max: 100 }),
      SSR: parseFiniteNumber($(`prob-${prefix}-SSR`).value, `${poolName} SSR级概率`, { min: 0, max: 100 }),
    };
    base.pools[poolName].category_multipliers = {
      ime_assist: parseFiniteNumber($(`mul-${prefix}-ime`).value, `${poolName} 辅助倍率`, { min: 0, max: 10 }),
      chaos: parseFiniteNumber($(`mul-${prefix}-chaos`).value, `${poolName} 整活倍率`, { min: 0, max: 10 }),
    };
  }

  base.rubber_banding = base.rubber_banding || {};
  base.rubber_banding.rank_bottom_50_pct = {
    ...(base.rubber_banding.rank_bottom_50_pct || {}),
    chaos_weight_mul: parseFiniteNumber($("rb-bottom-chaos").value, "榜后50% chaos倍率", { min: 0, max: 10 }),
    tier_deltas: {
      A: parseFiniteNumber($("rb-bottom-dA").value, "榜后50% dA"),
      S: parseFiniteNumber($("rb-bottom-dS").value, "榜后50% dS"),
      SS: parseFiniteNumber($("rb-bottom-dSS").value, "榜后50% dSS"),
      SSR: parseFiniteNumber($("rb-bottom-dSSR").value, "榜后50% dSSR"),
    },
  };
  base.rubber_banding.lose_streak_2_plus = {
    ...(base.rubber_banding.lose_streak_2_plus || {}),
    chaos_weight_mul: parseFiniteNumber($("rb-lose-chaos").value, "2连败 chaos倍率", { min: 0, max: 10 }),
    guarantee_min_tier: $("rb-lose-min-tier").value,
    tier_deltas: {
      A: parseFiniteNumber($("rb-lose-dA").value, "2连败 dA"),
      S: parseFiniteNumber($("rb-lose-dS").value, "2连败 dS"),
      SS: parseFiniteNumber($("rb-lose-dSS").value, "2连败 dSS"),
      SSR: parseFiniteNumber($("rb-lose-dSSR").value, "2连败 dSSR"),
    },
  };
  base.rubber_banding.win_streak_3_plus = {
    ...(base.rubber_banding.win_streak_3_plus || {}),
    chaos_weight_mul: parseFiniteNumber($("rb-win-chaos").value, "3连胜 chaos倍率", { min: 0, max: 10 }),
    tier_deltas: {
      A: parseFiniteNumber($("rb-win-dA").value, "3连胜 dA"),
      S: parseFiniteNumber($("rb-win-dS").value, "3连胜 dS"),
      SS: parseFiniteNumber($("rb-win-dSS").value, "3连胜 dSS"),
      SSR: parseFiniteNumber($("rb-win-dSSR").value, "3连胜 dSSR"),
    },
  };

  base.rules = {
    ...(base.rules || {}),
    ssr_pity_after_rounds: parseFiniteNumber($("dr-pity-rounds").value, "SSR保底轮次", { min: 0, max: 50 }),
    ssr_pity_multiplier: parseFiniteNumber($("dr-pity-mul").value, "SSR保底倍率", { min: 1, max: 20 }),
    max_ssr_per_draft: parseFiniteNumber($("dr-max-ssr").value, "单轮最多SSR", { min: 0, max: 3 }),
  };
  return base;
}

async function saveDropRates() {
  if (!state.config) {
    showToast("配置尚未加载完成，请稍后重试", "warn");
    return;
  }
  try {
    const drop_rates = collectDropRatesPayload();
    const persist = $("config-persist-checkbox").checked;
    const res = await apiFetch("/api/arena/admin/config/drop-rates", {
      method: "PUT",
      body: { drop_rates, persist },
    });
    if (res?.drop_rates) {
      state.config.drop_rates = res.drop_rates;
    }
    showToast(
      res?.persisted ? "概率配置已保存并持久化写入 JSON" : "概率配置已热更新（仅内存生效）",
      "success",
    );
  } catch (err) {
    showToast(err.message || "保存概率配置失败", "error");
  }
}

async function runSimulation() {
  const pool_name = $("sim-pool").value;
  const iterations = Math.max(100, Math.min(5000, Number($("sim-iterations").value || 1000)));
  const rounds_since_ssr = Math.max(0, Number($("sim-rounds-ssr").value || 0));
  const in_bottom_half = $("sim-bottom-half").checked;
  const lose_streak = $("sim-lose-streak").checked ? 2 : 0;
  const win_streak = $("sim-win-streak").checked ? 3 : 0;

  const btn = $("btn-run-sim");
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/arena/admin/config/simulate-draft", {
      method: "POST",
      body: {
        pool_name,
        iterations,
        in_bottom_half,
        lose_streak,
        win_streak,
        rounds_since_ssr,
      },
    });
    renderSimulationResult(res);
    showToast(`已完成 ${res.iterations} 次蒙特卡洛抽卡模拟`, "success");
  } catch (err) {
    showToast(err.message || "模拟失败", "error");
  } finally {
    btn.disabled = false;
  }
}

function renderSimulationResult(res) {
  $("sim-results").classList.remove("is-hidden");
  $("sim-meta").textContent = `卡池: ${res.pool_name} · 模拟轮次: ${res.iterations} · 累计抽取卡牌: ${res.total_cards_drawn} 张`;

  const tierPcts = res.tier_pcts || {};
  const tierCounts = res.tier_counts || {};
  $("sim-tier-bars").innerHTML = TIERS.map((tier) => {
    const pct = Number(tierPcts[tier] ?? 0);
    const cnt = Number(tierCounts[tier] ?? 0);
    return `
      <div class="bar-row">
        <span class="bar-label">${tier} 级</span>
        <div class="bar-track"><div class="bar-fill is-tier-${tier}" style="width:${Math.min(100, pct)}%"></div></div>
        <span class="bar-stat">${pct.toFixed(1)}% (${cnt})</span>
      </div>
    `;
  }).join("");

  const catPcts = res.category_pcts || {};
  const catCounts = res.category_counts || {};
  const catRows = [
    { key: "ime_assist", label: "辅助卡", cls: "is-cat-ime" },
    { key: "chaos", label: "整活卡", cls: "is-cat-chaos" },
  ];
  $("sim-cat-bars").innerHTML = catRows
    .map(({ key, label, cls }) => {
      const pct = Number(catPcts[key] ?? 0);
      const cnt = Number(catCounts[key] ?? 0);
      return `
        <div class="bar-row">
          <span class="bar-label">${label}</span>
          <div class="bar-track"><div class="bar-fill ${cls}" style="width:${Math.min(100, pct)}%"></div></div>
          <span class="bar-stat">${pct.toFixed(1)}% (${cnt})</span>
        </div>
      `;
    })
    .join("");

  const topCards = res.top_cards || [];
  $("sim-top-cards").innerHTML = topCards
    .map(
      (card) => `
      <div class="top-card-item">
        <div class="top-card-head">
          <span class="top-card-name">${escapeHtml(card.name)}</span>
          <span class="badge badge-tier-${escapeHtml(card.tier)}">${escapeHtml(card.tier)}</span>
        </div>
        <div class="top-card-stat">${Number(card.pct ?? 0).toFixed(2)}% · ${card.count ?? 0} 次</div>
      </div>
    `,
    )
    .join("");
}

function renderCardsTable() {
  const cards = state.config?.cards || [];
  $("cards-table-count").textContent = String(cards.length);
  const tbody = $("cards-tbody");

  if (!cards.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">暂无卡牌配置。</td></tr>';
    return;
  }

  tbody.innerHTML = cards
    .map((card) => {
      const cid = escapeHtml(card.id);
      const catBadge =
        card.category === "chaos"
          ? '<span class="badge badge-cat-chaos">整活 (chaos)</span>'
          : '<span class="badge badge-cat-ime">辅助 (ime_assist)</span>';
      const slotLabel = card.slot_type === "active" ? "主动" : "被动";

      return `
        <tr data-card-id="${cid}">
          <td><span class="mono-id">${cid}</span></td>
          <td><strong>${escapeHtml(card.name)}</strong></td>
          <td>
            <select class="select-input select-compact" data-card-field="tier" data-id="${cid}" aria-label="品质 ${escapeHtml(card.name)}">
              ${TIERS.map((t) => `<option value="${t}" ${card.tier === t ? "selected" : ""}>${t}</option>`).join("")}
            </select>
          </td>
          <td>${slotLabel}</td>
          <td>${catBadge}</td>
          <td>
            <input
              type="number"
              min="0"
              max="1000"
              step="1"
              class="text-input text-input-compact"
              data-card-field="weight"
              data-id="${cid}"
              value="${Number(card.weight ?? 0)}"
              aria-label="权重 ${escapeHtml(card.name)}"
            />
          </td>
          <td><span class="cell-sub">${escapeHtml(card.desc || "")}</span></td>
        </tr>
      `;
    })
    .join("");
}

function parseFiniteNumber(raw, label, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`${label} 必须是有效数字`);
  }
  if (n < min || n > max) {
    throw new Error(`${label} 超出范围 (${min}..${max})`);
  }
  return n;
}

async function saveCardsConfig() {
  if (!state.config) {
    showToast("配置尚未加载完成，请稍后重试", "warn");
    return;
  }
  const baseCards = deepClone(state.config?.cards || []);
  const rows = $("cards-tbody").querySelectorAll("tr[data-card-id]");
  const edits = new Map();
  try {
    rows.forEach((tr) => {
      const cid = tr.dataset.cardId;
      const tierEl = tr.querySelector('[data-card-field="tier"]');
      const weightEl = tr.querySelector('[data-card-field="weight"]');
      if (!cid || !tierEl || !weightEl) return;
      const weight = parseFiniteNumber(weightEl.value, `卡牌 ${cid} 权重`, { min: 0, max: 1000 });
      edits.set(cid, {
        tier: tierEl.value,
        weight,
      });
    });
  } catch (err) {
    showToast(err.message || "卡牌权重输入无效", "error");
    return;
  }

  const payloadCards = baseCards.map((card) => {
    const patch = edits.get(card.id);
    if (!patch) return card;
    return { ...card, tier: patch.tier, weight: patch.weight };
  });

  try {
    const persist = $("config-persist-checkbox").checked;
    const res = await apiFetch("/api/arena/admin/config/cards", {
      method: "PUT",
      body: { cards: payloadCards, persist },
    });
    if (Array.isArray(res?.cards)) {
      state.config.cards = res.cards;
      renderCardsTable();
    }
    showToast(
      res?.persisted ? "卡牌权重已保存并持久化写入 JSON" : "卡牌权重已热更新（仅内存生效）",
      "success",
    );
  } catch (err) {
    showToast(err.message || "保存卡牌权重失败", "error");
  }
}

function populateRulesForm() {
  const rules = state.config?.rules || {};
  const match = rules.match || {};
  const sync = rules.sync || {};
  const rogue = rules.roguelike || {};

  $("rule-round-duration").value = String(match.round_duration_sec ?? 20);
  $("rule-initial-gap").value = String(match.initial_gap_meters ?? 10);
  $("rule-track-length").value = String(match.track_length_meters ?? 80);
  $("rule-ghost-fallback").value = String(sync.ghost_fallback_sec ?? 3);
  $("rule-max-passive").value = String(rogue.max_passive_slots ?? 4);
  $("rule-max-level").value = String(rogue.max_card_level ?? 3);
  $("rule-speed-cap").value = String(rogue.speed_multiplier_cap ?? 1.6);
  $("rule-skip-bonus").value = String(rogue.skip_draft_bonus_score ?? 15);
  $("rule-bounty-streak").value = String(rogue.bounty_win_streak ?? 3);
}

async function saveRulesConfig() {
  if (!state.config) {
    showToast("配置尚未加载完成，请稍后重试", "warn");
    return;
  }
  const baseRules = deepClone(state.config?.rules || { version: "1.0.0", match: {}, sync: {}, roguelike: {} });
  baseRules.match = baseRules.match || {};
  baseRules.sync = baseRules.sync || {};
  baseRules.roguelike = baseRules.roguelike || {};

  let roundDur;
  let gap;
  let track;
  let ghostSec;
  let maxPassive;
  let maxLevel;
  let speedCap;
  let skipBonus;
  let bountyStreak;
  try {
    roundDur = parseFiniteNumber($("rule-round-duration").value, "单局时长", { min: 5, max: 120 });
    gap = parseFiniteNumber($("rule-initial-gap").value, "警匪初始间距", { min: 2, max: 50 });
    track = parseFiniteNumber($("rule-track-length").value, "赛道总长", { min: 20, max: 300 });
    ghostSec = parseFiniteNumber($("rule-ghost-fallback").value, "幽灵接管等待秒数", { min: 1, max: 15 });
    maxPassive = parseFiniteNumber($("rule-max-passive").value, "最大被动卡槽数", { min: 1, max: 8 });
    maxLevel = parseFiniteNumber($("rule-max-level").value, "卡牌最高等级", { min: 1, max: 5 });
    speedCap = parseFiniteNumber($("rule-speed-cap").value, "速度倍率上限", { min: 1.0, max: 3.0 });
    skipBonus = parseFiniteNumber($("rule-skip-bonus").value, "放弃抽卡奖励积分", { min: 0, max: 200 });
    bountyStreak = parseFiniteNumber($("rule-bounty-streak").value, "悬赏触发连胜数", { min: 1, max: 20 });
  } catch (err) {
    showToast(err.message || "规则参数无效", "error");
    return;
  }

  if (gap >= track) {
    showToast("警匪初始间距必须小于赛道总长", "error");
    return;
  }

  baseRules.match.round_duration_sec = roundDur;
  baseRules.match.initial_gap_meters = gap;
  baseRules.match.track_length_meters = track;
  baseRules.sync.ghost_fallback_sec = ghostSec;
  baseRules.roguelike.max_passive_slots = maxPassive;
  baseRules.roguelike.max_card_level = maxLevel;
  baseRules.roguelike.speed_multiplier_cap = speedCap;
  baseRules.roguelike.skip_draft_bonus_score = skipBonus;
  baseRules.roguelike.bounty_win_streak = bountyStreak;

  try {
    const persist = $("config-persist-checkbox").checked;
    const res = await apiFetch("/api/arena/admin/config/rules", {
      method: "PUT",
      body: { rules: baseRules, persist },
    });
    if (res?.rules) {
      state.config.rules = res.rules;
      populateRulesForm();
    }
    showToast(
      res?.persisted ? "核心规则已保存并持久化写入 JSON" : "核心规则已热更新（仅内存生效）",
      "success",
    );
  } catch (err) {
    showToast(err.message || "保存核心规则失败", "error");
  }
}

async function resetConfigDefaults() {
  if (!window.confirm("确认将概率、卡牌权重与核心规则全部恢复为出厂默认配置吗？")) {
    return;
  }
  try {
    const persist = $("config-persist-checkbox").checked;
    const res = await apiFetch("/api/arena/admin/config/reset-defaults", {
      method: "POST",
      body: { persist },
    });
    state.config = {
      ...(state.config || {}),
      rules: res.rules ?? state.config?.rules,
      cards: res.cards ?? state.config?.cards,
      drop_rates: res.drop_rates ?? state.config?.drop_rates,
    };
    populateDropRatesForm();
    renderCardsTable();
    populateRulesForm();
    showToast(
      res?.persisted ? "已恢复默认配置并写入 JSON" : "已恢复默认配置（仅内存生效）",
      "success",
    );
  } catch (err) {
    showToast(err.message || "恢复默认配置失败", "error");
  }
}

/* ==================== 事件绑定与初始化 ==================== */

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("is-active", panel.id === `panel-${tabName}`);
  });
  renderActiveTabContent();
}

function bindEvents() {
  // 登录与退出
  $("btn-toggle-token").addEventListener("click", () => {
    const input = $("admin-token-input");
    const isPwd = input.type === "password";
    input.type = isPwd ? "text" : "password";
    $("btn-toggle-token").textContent = isPwd ? "隐藏" : "显示";
  });

  $("auth-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const token = $("admin-token-input").value.trim();
    verifyAndLogin(token);
  });

  $("btn-logout").addEventListener("click", () => {
    logoutToAuthGate("");
    $("admin-token-input").value = "";
    showToast("已退出控制台", "info");
  });

  // 顶部刷新控制
  $("auto-refresh-checkbox").addEventListener("change", (event) => {
    state.autoRefresh = event.target.checked;
    if (state.autoRefresh) {
      startPolling();
      refreshLiveData({ silent: true });
      showToast("已开启 3 秒自动刷新", "info");
    } else {
      stopPolling();
      showToast("已暂停自动刷新", "info");
    }
  });

  $("btn-manual-refresh").addEventListener("click", () => {
    refreshLiveData({ silent: false });
  });

  // 标签页切换
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Tab 1: 课堂暖场剧本控制
  const warmupToggleBtn = $("btn-warmup-toggle");
  if (warmupToggleBtn) {
    warmupToggleBtn.addEventListener("click", () => {
      const nextArmed = !Boolean(state.warmup?.armed);
      saveWarmupSettings(
        nextArmed,
        nextArmed ? "已开启自动暖场待命，等待首位真人进场" : "已关闭自动暖场",
      );
    });
  }

  ["warmup-retire-step", "warmup-egg-trigger", "warmup-megaphone-text"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        const curArmed = Boolean(state.warmup?.armed);
        saveWarmupSettings(curArmed, "暖场参数已保存");
      }
    });
  });

  const warmupTriggerBtn = $("btn-warmup-trigger");
  if (warmupTriggerBtn) {
    warmupTriggerBtn.addEventListener("click", async () => {
      warmupTriggerBtn.disabled = true;
      try {
        const res = await apiFetch("/api/arena/admin/warmup/trigger", { method: "POST" });
        if (res?.warmup) {
          state.warmup = res.warmup;
          renderWarmupCard(true);
        }
        showToast("已手动触发 12 假人暖场剧本", "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "手动触发暖场失败", "error");
      } finally {
        warmupTriggerBtn.disabled = false;
      }
    });
  }

  const warmupPreviewAllBtn = $("btn-warmup-preview-all");
  if (warmupPreviewAllBtn) {
    warmupPreviewAllBtn.addEventListener("click", async () => {
      warmupPreviewAllBtn.disabled = true;
      try {
        const res = await apiFetch("/api/arena/admin/warmup/preview-all", { method: "POST" });
        if (res?.warmup) {
          state.warmup = res.warmup;
          renderWarmupCard(true);
        }
        showToast("已演练全部事件：12 假人入场 + kskbl 大喇叭 + 3.5秒后悬赏 219诗鬼", "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "一键演练失败", "error");
      } finally {
        warmupPreviewAllBtn.disabled = false;
      }
    });
  }

  const warmupResetAllBtn = $("btn-warmup-reset-all");
  if (warmupResetAllBtn) {
    warmupResetAllBtn.addEventListener("click", async () => {
      if (!window.confirm("确认清空全部暖场假人、榜单与播报，并立即进入首位真人触发待命？")) return;
      warmupResetAllBtn.disabled = true;
      try {
        const res = await apiFetch("/api/arena/admin/warmup/reset-all", { method: "POST" });
        if (res?.warmup) {
          state.warmup = res.warmup;
          renderWarmupCard(true);
        }
        showToast("已全重置并进入待命：首位真人起名入场即触发 12 假人", "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "一键全重置失败", "error");
      } finally {
        warmupResetAllBtn.disabled = false;
      }
    });
  }

  const warmupClearBtn = $("btn-warmup-clear");
  if (warmupClearBtn) {
    warmupClearBtn.addEventListener("click", async () => {
      if (!window.confirm("确认清空全部暖场假人吗？")) return;
      warmupClearBtn.disabled = true;
      try {
        const res = await apiFetch("/api/arena/admin/warmup/clear", { method: "POST" });
        if (res?.warmup) {
          state.warmup = res.warmup;
          renderWarmupCard(true);
        }
        showToast("已清空全部暖场假人", "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "清空暖场假人失败", "error");
      } finally {
        warmupClearBtn.disabled = false;
      }
    });
  }

  // Tab 1: 机器人预设与滑块联动
  $("bot-persona").addEventListener("change", (event) => {
    const preset = BOT_PRESETS[event.target.value];
    if (!preset) return;
    $("bot-skill-cps").value = String(preset.skill_cps);
    $("bot-skill-cps-val").textContent = `${preset.skill_cps.toFixed(1)} cps`;
    $("bot-typo-rate").value = String(preset.typo_rate);
    $("bot-typo-rate-val").textContent = `${preset.typo_rate}%`;
  });

  $("bot-skill-cps").addEventListener("input", (event) => {
    const val = Number(event.target.value).toFixed(1);
    $("bot-skill-cps-val").textContent = `${val} cps`;
    $("bot-persona").value = "custom";
  });

  $("bot-typo-rate").addEventListener("input", (event) => {
    const val = Number(event.target.value);
    $("bot-typo-rate-val").textContent = `${val}%`;
    $("bot-persona").value = "custom";
  });

  $("bot-create-form").addEventListener("submit", (event) => {
    event.preventDefault();
    handleCreateBots(1);
  });

  $("btn-spawn-5").addEventListener("click", () => handleCreateBots(5));
  $("btn-spawn-10").addEventListener("click", () => handleCreateBots(10));

  $("btn-clear-bots").addEventListener("click", async () => {
    if (!window.confirm("确认清空全部 AI 机器人吗？正在对战中的机器人将切换为幽灵托管。")) {
      return;
    }
    try {
      const res = await apiFetch("/api/arena/admin/bots/clear", { method: "POST" });
      showToast(`已清空 ${res?.removed ?? 0} 个机器人`, "success");
      await refreshLiveData({ silent: true });
    } catch (err) {
      showToast(err.message || "清空机器人失败", "error");
    }
  });

  // Tab 1: 机器人列表事件委托
  $("bots-tbody").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const botId = btn.dataset.id;
    if (!botId) return;

    if (action === "bot-cps-step") {
      const delta = Number(btn.dataset.delta || 0);
      const bot = state.bots.find((b) => b.bot_id === botId);
      const current = bot ? Number(bot.skill_cps) : 5.0;
      const next = Math.max(2.0, Math.min(10.0, Math.round((current + delta) * 10) / 10));
      patchBot(botId, { skill_cps: next }, `已调整 ${botId} 速度为 ${next.toFixed(1)} cps`);
    } else if (action === "bot-toggle-enabled") {
      const next = btn.dataset.next === "1";
      patchBot(botId, { enabled: next }, next ? `已启用 ${botId}` : `已停用 ${botId}`);
    } else if (action === "bot-toggle-queue") {
      const next = btn.dataset.next === "1";
      patchBot(botId, { auto_queue: next }, next ? `已开启 ${botId} 自动排队` : `已关闭 ${botId} 自动排队`);
    } else if (action === "bot-delete") {
      deleteBot(botId);
    }
  });

  $("bots-tbody").addEventListener("change", (event) => {
    const target = event.target;
    const action = target?.dataset?.action;
    const botId = target?.dataset?.id;
    if (!action || !botId) return;

    if (action === "bot-role") {
      patchBot(botId, { role_pref: target.value }, `已更新 ${botId} 阵营偏好`);
    } else if (action === "bot-cps-input") {
      const next = Math.max(2.0, Math.min(10.0, Number(target.value || 5.0)));
      target.value = next.toFixed(1);
      patchBot(botId, { skill_cps: next }, `已更新 ${botId} 速度为 ${next.toFixed(1)} cps`);
    }
  });

  // Tab 2: 榜单清理与玩家编辑
  $("btn-reset-arena-keep").addEventListener("click", () => {
    resetLeaderboard(
      "arena",
      true,
      "确认清空 Arena 实时风云榜吗？将保留当前部署的机器人并重置所有人积分与卡槽。",
    );
  });

  $("btn-reset-arena-all").addEventListener("click", () => {
    resetLeaderboard(
      "arena",
      false,
      "确认清空 Arena 榜单并销毁全部机器人吗？此操作不可撤销。",
    );
  });

  $("btn-reset-legacy").addEventListener("click", () => {
    resetLeaderboard(
      "legacy",
      true,
      "确认清空原版 /play 诊断排行榜的全部历史记录吗？此操作不可撤销。",
    );
  });

  $("btn-reset-both").addEventListener("click", () => {
    resetLeaderboard(
      "all",
      false,
      "警告：确认一键清空 Arena 榜（含机器人）与原版 /play 诊断榜吗？此操作不可撤销。",
    );
  });

  $("board-search-input").addEventListener("input", (event) => {
    state.boardSearchQuery = event.target.value;
    renderArenaLeaderboard();
  });

  $("arena-lb-tbody").addEventListener("click", async (event) => {
    const btn = event.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const playerId = btn.dataset.id;
    if (!playerId) return;

    if (action === "quick-rename") {
      const nextNick = "厚德选手_" + String(playerId).slice(-4);
      try {
        await apiFetch(`/api/arena/admin/players/${encodeURIComponent(playerId)}`, {
          method: "PATCH",
          body: { nickname: nextNick },
        });
        showToast(`已改名为 ${nextNick}`, "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "快速改名失败", "error");
      }
    } else if (action === "player-edit") {
      openPlayerModal(playerId);
    } else if (action === "player-reset-deck") {
      try {
        await apiFetch(`/api/arena/admin/players/${encodeURIComponent(playerId)}`, {
          method: "PATCH",
          body: { reset_deck: true },
        });
        showToast("已清空该玩家肉鸽卡槽", "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "清空卡槽失败", "error");
      }
    } else if (action === "player-delete") {
      if (!window.confirm(`确认从榜单及在线列表移除玩家 ${playerId} 吗？`)) return;
      try {
        await apiFetch(`/api/arena/admin/players/${encodeURIComponent(playerId)}`, {
          method: "DELETE",
        });
        showToast(`已移除玩家 ${playerId}`, "success");
        await refreshLiveData({ silent: true });
      } catch (err) {
        showToast(err.message || "移除玩家失败", "error");
      }
    }
  });

  // 玩家编辑弹窗
  $("btn-close-player-modal").addEventListener("click", closePlayerModal);
  $("btn-cancel-player-modal").addEventListener("click", closePlayerModal);
  $("player-modal-backdrop").addEventListener("click", (event) => {
    if (event.target === $("player-modal-backdrop")) closePlayerModal();
  });

  $("edit-player-active-card").addEventListener("change", (event) => {
    const val = event.target.value;
    const stockInput = $("edit-player-active-stock");
    if (!val) {
      stockInput.value = "0";
    } else if (Number(stockInput.value || 0) <= 0) {
      stockInput.value = "1";
    }
  });

  $("player-edit-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const playerId = $("edit-player-id").value;
    const passives = {};
    const passiveSelects = Array.from(document.querySelectorAll(".edit-passive-card"));
    for (const sel of passiveSelects) {
      const cid = sel.value.trim();
      if (!cid) continue;
      if (Object.prototype.hasOwnProperty.call(passives, cid)) {
        showToast(`被动卡槽存在重复卡牌：${getCardDisplayName(cid)}`, "error");
        return;
      }
      const lvSel = document.querySelector(`.edit-passive-level[data-slot="${sel.dataset.slot}"]`);
      const lvRaw = Number(lvSel?.value || 1);
      if (!Number.isFinite(lvRaw)) {
        showToast("被动卡等级必须是有效数字", "error");
        return;
      }
      passives[cid] = Math.max(1, Math.min(3, Math.round(lvRaw)));
    }

    let scoreVal;
    let coinsVal;
    let bountyVal;
    let winsVal;
    let lossesVal;
    let streakVal;
    let activeStockVal;
    try {
      scoreVal = Math.max(0, parseFiniteNumber($("edit-player-score").value, "积分", { min: 0 }));
      coinsVal = Math.max(0, parseFiniteNumber($("edit-player-coins").value, "金币", { min: 0 }));
      bountyVal = Math.max(0, parseFiniteNumber($("edit-player-bounty").value, "赏金", { min: 0 }));
      winsVal = Math.max(0, parseFiniteNumber($("edit-player-wins").value, "胜场", { min: 0 }));
      lossesVal = Math.max(0, parseFiniteNumber($("edit-player-losses").value, "负场", { min: 0 }));
      streakVal = Math.max(0, parseFiniteNumber($("edit-player-streak").value, "连胜", { min: 0 }));
      activeStockVal = parseFiniteNumber($("edit-player-active-stock").value || 0, "主动卡库存", { min: 0, max: 5 });
    } catch (err) {
      showToast(err.message || "玩家数值输入无效", "error");
      return;
    }

    const activeCardVal = $("edit-player-active-card").value.trim();
    const nextBuffs = [];
    document.querySelectorAll('input[name="edit-next-buff"]:checked').forEach((cb) => {
      nextBuffs.push(cb.value);
    });

    const payload = {
      nickname: $("edit-player-nickname").value.trim(),
      score: scoreVal,
      coins: coinsVal,
      bounty_coins: bountyVal,
      wins: winsVal,
      losses: lossesVal,
      win_streak: streakVal,
      passives,
      active_card: activeCardVal && activeStockVal > 0 ? activeCardVal : null,
      active_stock: activeCardVal && activeStockVal > 0 ? Math.round(activeStockVal) : 0,
      next_match_buffs: nextBuffs,
    };
    try {
      await apiFetch(`/api/arena/admin/players/${encodeURIComponent(playerId)}`, {
        method: "PATCH",
        body: payload,
      });
      closePlayerModal();
      showToast("玩家数据与卡槽已更新", "success");
      await refreshLiveData({ silent: true });
    } catch (err) {
      showToast(err.message || "更新玩家数据失败", "error");
    }
  });

  // Tab 4: 小喇叭管理
  $("btn-quick-mute").addEventListener("click", () => {
    const nextMuted = !Boolean(state.megaphoneSettings?.muted);
    const cooldownVal = $("megaphone-cooldown-input").value || state.megaphoneSettings?.cooldown_sec || 0;
    saveMegaphoneSettings(
      nextMuted,
      cooldownVal,
      nextMuted ? "已一键静音全服玩家大喇叭" : "已恢复全服玩家大喇叭",
    );
  });

  $("megaphone-muted-checkbox").addEventListener("change", (event) => {
    const nextMuted = Boolean(event.target.checked);
    const cooldownVal = $("megaphone-cooldown-input").value || state.megaphoneSettings?.cooldown_sec || 0;
    saveMegaphoneSettings(
      nextMuted,
      cooldownVal,
      nextMuted ? "已静音全服玩家大喇叭" : "已恢复全服玩家大喇叭",
    );
  });

  $("btn-save-megaphone-settings").addEventListener("click", () => {
    const muted = $("megaphone-muted-checkbox").checked;
    const cooldownVal = $("megaphone-cooldown-input").value || 0;
    saveMegaphoneSettings(muted, cooldownVal, "大喇叭设置已保存");
  });

  $("announcement-send-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const sender = $("megaphone-sender-input").value.trim() || "系统广播";
    const kind = $("megaphone-kind-select").value;
    const text = $("megaphone-text-input").value.trim();
    if (!text) {
      showToast("请输入广播内容", "warn");
      return;
    }
    try {
      const res = await apiFetch("/api/arena/admin/announcements", {
        method: "POST",
        body: { sender, kind, text },
      });
      $("megaphone-text-input").value = "";
      if (Array.isArray(res?.items)) {
        state.announcements = res.items;
        renderAnnouncementsPanel();
      }
      showToast("全服广播已发送", "success");
      await refreshLiveData({ silent: true });
    } catch (err) {
      showToast(err.message || "发送全服广播失败", "error");
    }
  });

  $("btn-clear-announcements").addEventListener("click", async () => {
    if (!window.confirm("确认一键清空全部全服广播并撤回客户端浮动弹幕吗？")) return;
    try {
      const res = await apiFetch("/api/arena/admin/announcements/clear", { method: "POST" });
      state.announcements = Array.isArray(res?.items) ? res.items : [];
      renderAnnouncementsPanel();
      showToast(`已清空 ${res?.removed ?? 0} 条广播记录`, "success");
      await refreshLiveData({ silent: true });
    } catch (err) {
      showToast(err.message || "清空广播失败", "error");
    }
  });

  $("announcements-tbody").addEventListener("click", async (event) => {
    const btn = event.target.closest('button[data-action="ann-delete"]');
    if (!btn) return;
    const annId = Number(btn.dataset.id);
    if (!annId) return;
    try {
      const res = await apiFetch(`/api/arena/admin/announcements/${annId}`, {
        method: "DELETE",
      });
      if (Array.isArray(res?.items)) {
        state.announcements = res.items;
        renderAnnouncementsPanel();
      }
      showToast(`已撤回广播 #${annId}`, "success");
      await refreshLiveData({ silent: true });
    } catch (err) {
      showToast(err.message || "撤回广播失败", "error");
    }
  });

  // Tab 3: 概率与规则
  document.querySelectorAll(".prob-input").forEach((input) => {
    input.addEventListener("input", () => {
      updatePoolSumBadge(input.dataset.pool);
    });
  });

  document.querySelectorAll(".btn-normalize").forEach((btn) => {
    btn.addEventListener("click", () => {
      normalizePool(btn.dataset.pool);
    });
  });

  $("btn-reload-config").addEventListener("click", () => loadConfig({ notify: true }));
  $("btn-reset-defaults").addEventListener("click", resetConfigDefaults);
  $("btn-save-drop-rates").addEventListener("click", saveDropRates);
  $("btn-run-sim").addEventListener("click", runSimulation);
  $("btn-save-cards").addEventListener("click", saveCardsConfig);
  $("btn-save-rules").addEventListener("click", saveRulesConfig);

  $("sim-iterations").addEventListener("input", (event) => {
    const val = Math.max(100, Math.min(5000, Number(event.target.value || 1000)));
    $("btn-run-sim").textContent = `运行 ${val} 次模拟`;
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.autoRefresh && state.token) {
      refreshLiveData({ silent: true });
    }
  });
}

async function init() {
  bindEvents();
  await loadEndpoints();
  const savedToken = sessionStorage.getItem(TOKEN_STORAGE_KEY);
  if (savedToken) {
    verifyAndLogin(savedToken, { fromStorage: true });
  }
}

init();
