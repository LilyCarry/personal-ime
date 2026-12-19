"""In-memory real-time multiplayer WebSocket hub for Houde Avenue Arena."""

from __future__ import annotations

import asyncio
from collections import deque
import copy
from dataclasses import dataclass, field
import json
import logging
import math
import os
from pathlib import Path
import random
import re
import secrets
import tempfile
import time
import uuid
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

try:
    import orjson as _orjson
except ImportError:
    _orjson = None

from web.server.moderation import TextModerator, sanitize_text

logger = logging.getLogger(__name__)

DEFAULT_CONFIG_DIR = Path(__file__).resolve().parents[1] / "static" / "arena" / "config"
MAX_ACTIVE_STOCK = 5
CHARGE_THRESHOLD = 8
ACTIVE_CAST_COOLDOWN_SEC = 5.5
BOT_CAST_COOLDOWN_SEC = 7.5
CHALLENGE_TTL_SEC = 20.0
CHALLENGE_PAIR_COOLDOWN_SEC = 5.0
MAX_PENDING_CHALLENGES_PER_TARGET = 10
MAX_CHALLENGER_QUEUE_PER_ROOM = 10
MAX_PLAYER_WS = 500
MAX_SCREEN_WS = 20
RELIABLE_QUEUE_MAXSIZE = 64
DROPPABLE_QUEUE_MAXSIZE = 16
WRITER_BATCH_MAX = 16
DEFAULT_MAX_WS_FRAME_BYTES = 4096
INPUT_BUCKET_CAPACITY = 25.0
INPUT_BUCKET_REFILL_PER_SEC = 18.0
CTRL_BUCKET_CAPACITY = 20.0
CTRL_BUCKET_REFILL_PER_SEC = 8.0
MAX_PLAYERS_BEFORE_PRUNE = 500
OFFLINE_PRUNE_TTL_SEC = 1800.0
PRUNE_KEEP_TOP_LEADERBOARD = 100
PRUNE_INTERVAL_SEC = 60.0
PLAYER_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{2,48}$")
RESERVED_PID_PREFIXES = ("bot_", "ghost_", "conn_")
TIER_RANK: dict[str, int] = {"A": 1, "S": 2, "SS": 3, "SSR": 4}

DEFAULT_WARMUP_ROSTER: list[dict[str, Any]] = [
    {"nickname": "乐乐", "skill_cps": 3.6, "typo_rate": 0.13, "role_pref": "auto", "pinned": False},
    {"nickname": "111", "skill_cps": 2.6, "typo_rate": 0.19, "role_pref": "police", "pinned": False},
    {"nickname": ".", "skill_cps": 2.8, "typo_rate": 0.18, "role_pref": "thief", "pinned": False},
    {"nickname": "ppp", "skill_cps": 3.8, "typo_rate": 0.12, "role_pref": "auto", "pinned": False},
    {"nickname": "daddy", "skill_cps": 4.9, "typo_rate": 0.08, "role_pref": "police", "pinned": False},
    {"nickname": "一直烦串不串", "skill_cps": 3.5, "typo_rate": 0.14, "role_pref": "thief", "pinned": False},
    {"nickname": "kskbl", "skill_cps": 5.1, "typo_rate": 0.07, "role_pref": "police", "pinned": True},
    {"nickname": "CA", "skill_cps": 4.8, "typo_rate": 0.09, "role_pref": "auto", "pinned": False},
    {"nickname": "219诗鬼", "skill_cps": 4.0, "typo_rate": 0.12, "role_pref": "thief", "pinned": True},
    {"nickname": "悲子", "skill_cps": 2.9, "typo_rate": 0.17, "role_pref": "auto", "pinned": False},
    {"nickname": "柳园第一深情", "skill_cps": 4.2, "typo_rate": 0.11, "role_pref": "police", "pinned": False},
    {"nickname": "奶蛋", "skill_cps": 2.5, "typo_rate": 0.20, "role_pref": "thief", "pinned": False},
]

SHOP_CATALOG: list[dict[str, Any]] = [
    {
        "id": "megaphone",
        "name": "全服大喇叭",
        "category": "social",
        "cost": 20,
        "desc": "向全大厅与大屏发送一条置顶喊话（限36字）",
    },
    {
        "id": "place_bounty",
        "name": "悬赏通缉令",
        "category": "social",
        "cost": 30,
        "reward": 40,
        "desc": "给指定对手挂上 +40 金币赏金，击败 TA 即可领走",
    },
    {
        "id": "buff_rocket",
        "name": "起跑火箭",
        "category": "buff",
        "buff_key": "start_rocket",
        "cost": 25,
        "desc": "下局开跑直接抢先 +5m",
    },
    {
        "id": "buff_full_charge",
        "name": "开局满充能",
        "category": "buff",
        "buff_key": "full_charge",
        "cost": 25,
        "desc": "下局进场直接满连击，0秒放主动卡",
    },
    {
        "id": "buff_shield",
        "name": "首击免疫盾",
        "category": "buff",
        "buff_key": "first_shield",
        "cost": 30,
        "desc": "下局自动挡下对手第一次干扰卡",
    },
    {
        "id": "buy_banana_peel",
        "name": "直购·香蕉皮",
        "category": "card",
        "card_id": "banana_peel",
        "cost": 35,
        "desc": "立刻装备香蕉皮（强控4s+击退2m）",
    },
    {
        "id": "buy_faulty_key",
        "name": "直购·坏键盘",
        "category": "card",
        "card_id": "faulty_key",
        "cost": 35,
        "desc": "立刻装备坏键盘（先点红键不算数）",
    },
    {
        "id": "buy_key_swap",
        "name": "直购·5组互换",
        "category": "card",
        "card_id": "key_swap",
        "cost": 40,
        "desc": "立刻装备双键互换（打乱5组6s）",
    },
    {
        "id": "buy_dialect_drop",
        "name": "直购·乱字空投",
        "category": "card",
        "card_id": "dialect_drop",
        "cost": 40,
        "desc": "立刻装备乱字空投（乱字怪句+减速5s）",
    },
    {
        "id": "buy_ai_instant_word",
        "name": "直购·AI秒词",
        "category": "card",
        "card_id": "ai_instant_word",
        "cost": 50,
        "desc": "立刻装备AI秒词（瞬秒2词+冲刺11m）",
    },
    {
        "id": "buy_blackout_caps",
        "name": "直购·关灯无刻",
        "category": "card",
        "card_id": "blackout_caps",
        "cost": 55,
        "desc": "立刻装备关灯无刻（全黑无边框5.5s）",
    },
    {
        "id": "buy_shared_fever",
        "name": "直购·全场无双",
        "category": "card",
        "card_id": "shared_fever",
        "cost": 55,
        "desc": "立刻装备全场无双（爆发递减控速）",
    },
]

SHOP_BY_ID: dict[str, dict[str, Any]] = {str(item["id"]): item for item in SHOP_CATALOG}

_FALLBACK_RULES: dict[str, Any] = {
    "match": {
        "round_duration_sec": 60,
        "initial_gap_meters": 14,
        "track_length_meters": 80,
        "catch_threshold_meters": 0,
    },
    "sync": {
        "tick_interval_ms": 200,
        "word_complete_immediate": True,
        "ghost_fallback_sec": 3,
    },
    "input_feedback": {
        "audio_enabled": False,
        "vibrate_on_hit_ms": 22,
        "vibrate_on_miss_ms": 0,
        "target_magnet_px": 10,
        "blackout_magnet_px": 6,
    },
    "roguelike": {
        "max_passive_slots": 4,
        "max_active_slots": 1,
        "max_card_level": 3,
        "speed_multiplier_cap": 2.2,
        "skip_draft_bonus_score": 20,
        "bounty_win_streak": 3,
    },
    "miss_penalty": {
        "thief": {
            "base_sec": 0.25,
            "step_sec": 0.085,
            "max_sec": 0.50,
            "decay_sec": 3.0,
        },
        "police": {
            "base_sec": 0.0,
            "step_sec": 0.0,
            "max_sec": 0.0,
            "decay_sec": 3.0,
        },
    },
}

_FALLBACK_CARDS: list[dict[str, Any]] = [
    {"id": "zone_left", "name": "左邻 SDFG", "short_name": "左邻", "tier": "A", "slot_type": "passive", "category": "ime_assist", "weight": 100, "levels": {"1": {"speed_bonus": 0.06}, "2": {"speed_bonus": 0.11}, "3": {"speed_bonus": 0.16}}},
    {"id": "zone_right", "name": "右邻 HJKL", "short_name": "右邻", "tier": "A", "slot_type": "passive", "category": "ime_assist", "weight": 100, "levels": {"1": {"speed_bonus": 0.06}, "2": {"speed_bonus": 0.11}, "3": {"speed_bonus": 0.16}}},
    {"id": "zone_vowels", "name": "元音热区", "short_name": "元音", "tier": "A", "slot_type": "passive", "category": "ime_assist", "weight": 95, "levels": {"1": {"speed_bonus": 0.06}, "2": {"speed_bonus": 0.12}, "3": {"speed_bonus": 0.18}}},
    {"id": "forgive_vowel", "name": "宽容省键", "short_name": "省键", "tier": "S", "slot_type": "passive", "category": "ime_assist", "weight": 100, "levels": {"1": {"speed_bonus": 0.10}, "2": {"speed_bonus": 0.16}, "3": {"speed_bonus": 0.22}}},
    {"id": "auto_complete", "name": "读条补全", "short_name": "补全", "tier": "S", "slot_type": "passive", "category": "ime_assist", "weight": 95, "levels": {"1": {"speed_bonus": 0.10}, "2": {"speed_bonus": 0.16}, "3": {"speed_bonus": 0.22}}},
    {"id": "banana_peel", "name": "弯道香蕉皮", "short_name": "香蕉", "tier": "S", "slot_type": "active", "category": "chaos", "weight": 110, "levels": {"1": {"slip_sec": 1.2}}},
    {"id": "key_swap", "name": "双键互换", "short_name": "互换", "tier": "SS", "slot_type": "active", "category": "chaos", "weight": 105, "levels": {"1": {"duration_sec": 4.0}}},
    {"id": "blackout_caps", "name": "关灯无刻", "short_name": "无刻", "tier": "SSR", "slot_type": "active", "category": "chaos", "weight": 100, "levels": {"1": {"duration_sec": 3.5}}},
]

_FALLBACK_DROP_RATES: dict[str, Any] = {
    "tiers": ["A", "S", "SS", "SSR"],
    "pools": {
        "starter": {"choices": 3, "tier_probs": {"A": 48, "S": 35, "SS": 14, "SSR": 3}, "category_multipliers": {"ime_assist": 1.0, "chaos": 1.15}},
        "winner": {"choices": 3, "tier_probs": {"A": 48, "S": 32, "SS": 14, "SSR": 6}, "category_multipliers": {"ime_assist": 1.0, "chaos": 1.0}},
        "loser_revenge": {"choices": 2, "tier_probs": {"A": 25, "S": 45, "SS": 22, "SSR": 8}, "category_multipliers": {"ime_assist": 0.85, "chaos": 1.65}},
    },
    "rubber_banding": {
        "rank_bottom_50_pct": {"tier_deltas": {"A": -8, "S": 0, "SS": 5, "SSR": 3}, "chaos_weight_mul": 1.35},
        "lose_streak_2_plus": {"tier_deltas": {"A": -13, "S": 0, "SS": 8, "SSR": 5}, "chaos_weight_mul": 1.6, "guarantee_min_tier": "S"},
        "win_streak_3_plus": {"tier_deltas": {"A": 3, "S": 2, "SS": -3, "SSR": -2}, "chaos_weight_mul": 0.85},
    },
    "rules": {
        "no_duplicate_within_draft": True,
        "max_ssr_per_draft": 1,
        "ssr_pity_after_rounds": 4,
        "ssr_pity_multiplier": 2.0,
        "owned_passive_upgrade_weight_mul": 1.25,
    },
}


def _load_json_or_fallback(path: Path, fallback_path: Path, default_data: dict[str, Any]) -> dict[str, Any]:
    for candidate in (path, fallback_path):
        if candidate.is_file():
            try:
                data = json.loads(candidate.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except (OSError, json.JSONDecodeError):
                pass
    return json.loads(json.dumps(default_data))


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((pct / 100.0) * len(ordered))) - 1))
    return float(ordered[idx])


def _json_dumps_bytes(payload: Any) -> bytes:
    if _orjson is not None:
        try:
            return _orjson.dumps(payload)
        except TypeError:
            pass
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _json_dumps(payload: Any) -> str:
    if _orjson is not None:
        try:
            return _orjson.dumps(payload).decode("utf-8")
        except TypeError:
            pass
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _json_loads(raw: str | bytes) -> Any:
    if _orjson is not None:
        return _orjson.loads(raw)
    return json.loads(raw)


def _utf8_len(text: str) -> int:
    return len(text) if text.isascii() else len(text.encode("utf-8"))


def _pack_frame(payload: Any) -> tuple[str, int]:
    if isinstance(payload, str):
        return (payload, _utf8_len(payload))
    if _orjson is not None:
        raw_bytes = _json_dumps_bytes(payload)
        return (raw_bytes.decode("utf-8"), len(raw_bytes))
    text = _json_dumps(payload)
    return (text, _utf8_len(text))


def _finite_float(val: Any, label: str) -> float:
    if isinstance(val, bool):
        raise ValueError(f"{label} must be a finite number")
    try:
        out = float(val)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be a finite number") from exc
    if not math.isfinite(out):
        raise ValueError(f"{label} must be a finite number")
    return out


def _strict_int(val: Any, label: str) -> int:
    if isinstance(val, bool):
        raise ValueError(f"{label} must be an integer")
    if isinstance(val, float) and not math.isfinite(val):
        raise ValueError(f"{label} must be an integer")
    try:
        return int(val)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be an integer") from exc


def roll_draft(
    *,
    cards: list[dict[str, Any]],
    drop_rates: dict[str, Any],
    pool_name: str,
    passives: dict[str, int],
    active_card: str | None = None,
    active_stock: int = 0,
    in_bottom_half: bool = False,
    lose_streak: int = 0,
    win_streak: int = 0,
    rounds_since_ssr: int = 0,
    max_passive_slots: int = 4,
    max_card_level: int = 3,
    rng: random.Random | None = None,
) -> list[dict[str, Any]]:
    """Roll 3 (winner) or 2 (loser) roguelike draft options honoring drop_rates.json."""
    rand = rng or random
    tiers: list[str] = list(drop_rates.get("tiers", ["A", "S", "SS", "SSR"]))
    pools = drop_rates.get("pools", {})
    pool = pools.get(pool_name) or pools.get("winner") or _FALLBACK_DROP_RATES["pools"]["winner"]
    choices_count = int(pool.get("choices", 3))

    tier_probs: dict[str, float] = {t: float(pool.get("tier_probs", {}).get(t, 0.0)) for t in tiers}
    cat_muls: dict[str, float] = dict(pool.get("category_multipliers", {}))
    rb = drop_rates.get("rubber_banding", {})
    rules = drop_rates.get("rules", {})

    chaos_mul = float(cat_muls.get("chaos", 1.0))
    assist_mul = float(cat_muls.get("ime_assist", 1.0))
    min_tier: str | None = None

    active_mods: list[str] = []
    if in_bottom_half and "rank_bottom_50_pct" in rb:
        active_mods.append("rank_bottom_50_pct")
    if lose_streak >= 2 and "lose_streak_2_plus" in rb:
        active_mods.append("lose_streak_2_plus")
    if win_streak >= 3 and "win_streak_3_plus" in rb:
        active_mods.append("win_streak_3_plus")

    for mod_key in active_mods:
        mod = rb[mod_key]
        for tier_name, delta in mod.get("tier_deltas", {}).items():
            if tier_name in tier_probs:
                tier_probs[tier_name] += float(delta)
        if "chaos_weight_mul" in mod:
            chaos_mul *= float(mod["chaos_weight_mul"])
        if mod.get("guarantee_min_tier"):
            min_tier = str(mod["guarantee_min_tier"])

    pity_after = int(rules.get("ssr_pity_after_rounds", 4))
    pity_mul = float(rules.get("ssr_pity_multiplier", 2.0))
    if rounds_since_ssr >= pity_after and "SSR" in tier_probs:
        tier_probs["SSR"] *= pity_mul

    for tier_name in tiers:
        tier_probs[tier_name] = max(0.0, tier_probs[tier_name])
    if sum(tier_probs.values()) <= 0.0:
        tier_probs = {t: 1.0 for t in tiers}

    upgrade_mul = float(rules.get("owned_passive_upgrade_weight_mul", 1.25))
    max_ssr = int(rules.get("max_ssr_per_draft", 1))
    no_dup = bool(rules.get("no_duplicate_within_draft", True))

    eligible: list[dict[str, Any]] = []
    for card in cards:
        cid = str(card["id"])
        slot_type = str(card.get("slot_type", "passive"))
        if slot_type == "passive":
            cur_lv = int(passives.get(cid, 0))
            if cur_lv >= max_card_level:
                continue
            if cur_lv == 0 and len(passives) >= max_passive_slots:
                continue
        eligible.append(card)

    if not eligible:
        eligible = list(cards)

    chosen: list[dict[str, Any]] = []
    chosen_ids: set[str] = set()
    ssr_picked = 0

    def _tier_index(tier_name: str) -> int:
        try:
            return tiers.index(tier_name)
        except ValueError:
            return 0

    min_tier_idx = _tier_index(min_tier) if min_tier else 0

    for slot_idx in range(choices_count):
        pool_candidates = [
            c
            for c in eligible
            if (not no_dup or str(c["id"]) not in chosen_ids)
            and not (ssr_picked >= max_ssr and c.get("tier") == "SSR")
        ]
        if not pool_candidates:
            pool_candidates = [c for c in cards if not no_dup or str(c["id"]) not in chosen_ids]
        if not pool_candidates:
            pool_candidates = list(cards)

        if slot_idx == 0 and min_tier:
            guaranteed = [c for c in pool_candidates if _tier_index(str(c.get("tier", "A"))) >= min_tier_idx]
            if guaranteed:
                pool_candidates = guaranteed

        weights: list[float] = []
        for card in pool_candidates:
            tier_name = str(card.get("tier", "A"))
            w = max(0.01, float(card.get("weight", 50.0)))
            w *= max(0.05, float(tier_probs.get(tier_name, 1.0)))
            cat = str(card.get("category", "ime_assist"))
            w *= chaos_mul if cat == "chaos" else assist_mul
            cid = str(card["id"])
            if card.get("slot_type") == "passive" and passives.get(cid, 0) > 0:
                w *= upgrade_mul
            elif card.get("slot_type") == "active" and active_card == cid:
                w *= 0.75 if active_stock < MAX_ACTIVE_STOCK else 0.15
            weights.append(max(0.01, w))

        picked = rand.choices(pool_candidates, weights=weights, k=1)[0]
        cid = str(picked["id"])
        chosen_ids.add(cid)
        if picked.get("tier") == "SSR":
            ssr_picked += 1

        next_lv = min(max_card_level, int(passives.get(cid, 0)) + 1) if picked.get("slot_type") == "passive" else 1
        chosen.append(
            {
                "id": cid,
                "name": picked.get("name", cid),
                "short_name": picked.get("short_name", cid),
                "tier": picked.get("tier", "A"),
                "slot_type": picked.get("slot_type", "passive"),
                "category": picked.get("category", "ime_assist"),
                "next_level": next_lv,
                "desc": picked.get("desc", ""),
            }
        )
    return chosen


@dataclass
class PlayerSession:
    player_id: str
    nickname: str = ""
    invite_code: str = ""
    role_pref: str = "auto"
    ws: WebSocket | None = None
    reliable_queue: deque[tuple[str, int]] = field(default_factory=deque)
    droppable_queue: deque[tuple[str, int]] = field(default_factory=deque)
    send_event: asyncio.Event | None = None
    writer_task: asyncio.Task[None] | None = None
    session_token: str = field(default_factory=lambda: secrets.token_hex(12))
    status: str = "idle"  # idle | matching | playing | spectating | drafting | offline
    room_id: str | None = None
    spectate_room_id: str | None = None
    score: int = 100
    wins: int = 0
    losses: int = 0
    win_streak: int = 0
    lose_streak: int = 0
    rounds_since_ssr: int = 0
    passives: dict[str, int] = field(default_factory=dict)
    speed_mul: float = 1.0
    active_card: str | None = None
    active_stock: int = 0
    queued_at: float = 0.0
    disconnected_at: float | None = None
    pending_draft: list[dict[str, Any]] | None = None
    queued_challenger_id: str | None = None
    is_bot: bool = False
    bot_enabled: bool = False
    coins: int = 40
    bounty_coins: int = 0
    next_match_buffs: list[str] = field(default_factory=list)
    last_megaphone_at: float = -100.0
    starter_draft_claimed: bool = False
    draft_deadline: float = 0.0
    last_seen_at: float = 0.0
    input_tokens: float = INPUT_BUCKET_CAPACITY
    input_token_ts: float = 0.0
    ctrl_tokens: float = CTRL_BUCKET_CAPACITY
    ctrl_token_ts: float = 0.0


@dataclass
class BotProfile:
    bot_id: str
    nickname: str
    role_pref: str = "auto"
    skill_cps: float = 5.5
    typo_rate: float = 0.06
    persona: str = "balanced"
    auto_queue: bool = True
    enabled: bool = True
    next_action_at: float = 0.0
    is_warmup: bool = False
    warmup_pinned: bool = False
    warmup_retiring: bool = False


@dataclass
class MatchRoom:
    room_id: str
    police_id: str
    thief_id: str
    police_name: str
    thief_name: str
    police_is_ghost: bool = False
    thief_is_ghost: bool = False
    started_at: float = 0.0
    duration_sec: float = 60.0
    track_length: float = 80.0
    police_pos: float = 0.0
    thief_pos: float = 14.0
    police_last_key: str = ""
    thief_last_key: str = ""
    police_hits: int = 0
    thief_hits: int = 0
    police_words: int = 0
    thief_words: int = 0
    police_debuff: dict[str, Any] | None = None
    thief_debuff: dict[str, Any] | None = None
    shared_fever_until: float = 0.0
    shared_fever_caster: str = ""
    shared_fever_started_at: float = 0.0
    fever_tick_police_m: float = 0.0
    fever_tick_thief_m: float = 0.0
    police_shield: bool = False
    thief_shield: bool = False
    police_last_cast_at: float = -100.0
    thief_last_cast_at: float = -100.0
    police_charge: int = 0
    thief_charge: int = 0
    thief_miss_streak: int = 0
    thief_last_miss_at: float = 0.0
    thief_miss_lock_until: float = 0.0
    police_miss_streak: int = 0
    police_last_miss_at: float = 0.0
    police_miss_lock_until: float = 0.0
    spectators: set[str] = field(default_factory=set)
    challenger_queue: list[str] = field(default_factory=list)
    finished: bool = False
    winner_role: str = ""
    finish_reason: str = ""
    chaos_count: int = 0


@dataclass
class ScreenClient:
    client_id: str
    ws: WebSocket | None
    reliable_queue: deque[tuple[str, int]] = field(default_factory=deque)
    droppable_queue: deque[tuple[str, int]] = field(default_factory=deque)
    send_event: asyncio.Event | None = None
    writer_task: asyncio.Task[None] | None = None


class ArenaHub:
    """In-memory matchmaking, 200ms race tick engine, and WS broadcaster."""

    def __init__(
        self,
        config_dir: Path | str | None = None,
        moderation_dir: Path | str | None = None,
    ) -> None:
        self.moderator = TextModerator(moderation_dir=moderation_dir)
        resolved_cfg = Path(config_dir) if config_dir is not None else DEFAULT_CONFIG_DIR
        self.config_dir = resolved_cfg if resolved_cfg.is_dir() else DEFAULT_CONFIG_DIR
        self.rules = _load_json_or_fallback(
            resolved_cfg / "rules.json",
            DEFAULT_CONFIG_DIR / "rules.json",
            _FALLBACK_RULES,
        )
        cards_data = _load_json_or_fallback(
            resolved_cfg / "cards.json",
            DEFAULT_CONFIG_DIR / "cards.json",
            {"cards": _FALLBACK_CARDS},
        )
        self.cards: list[dict[str, Any]] = list(cards_data.get("cards", _FALLBACK_CARDS))
        self.cards_by_id: dict[str, dict[str, Any]] = {str(c["id"]): c for c in self.cards}
        self.drop_rates = _load_json_or_fallback(
            resolved_cfg / "drop_rates.json",
            DEFAULT_CONFIG_DIR / "drop_rates.json",
            _FALLBACK_DROP_RATES,
        )
        self._default_rules = copy.deepcopy(self.rules)
        self._default_cards = copy.deepcopy(self.cards)
        self._default_drop_rates = copy.deepcopy(self.drop_rates)

        self._apply_rules_attrs()

        self.players: dict[str, PlayerSession] = {}
        self.bots: dict[str, BotProfile] = {}
        self._player_by_invite_code: dict[str, str] = {}
        self._connected_humans: set[str] = set()
        self._rng = random.Random()
        self._bot_rng = random.Random()
        self.rooms: dict[str, MatchRoom] = {}
        self.match_queue: list[str] = []
        self.pending_challenges: dict[str, dict[str, float]] = {}
        self._challenge_pair_last_at: dict[tuple[str, str], float] = {}
        self._last_prune_at: float = 0.0
        self._last_warmup_tick_at: float = 0.0
        self.screens: dict[str, ScreenClient] = {}
        self.announcements: deque[dict[str, Any]] = deque(maxlen=15)
        self._announcement_seq = 0
        self.megaphone_muted = False
        self.megaphone_cooldown_sec = 3.0

        self.warmup_armed: bool = False
        self.warmup_triggered: bool = False
        self.warmup_retire_step: int = 3
        self.warmup_peak_humans: int = 0
        self.warmup_egg_trigger_humans: int = 10
        self.warmup_egg_fired: bool = False
        self.warmup_egg_bounty_due_at: float | None = None
        self.warmup_megaphone_text: str = "何意味"

        self._leaderboard_dirty = True
        self._leaderboard_full_dirty = True
        self._leaderboard_cache_full: list[dict[str, Any]] = []
        self._leaderboard_cache_compact: list[dict[str, Any]] = []
        self._rank_by_id: dict[str, int] = {}
        self._lobby_snapshot_dirty = True
        self._lobby_snapshot_cache: tuple[str, int] | None = None
        self._public_config_bytes: bytes | None = None
        self._shared_fever_caster_max_mps: float = 6.75
        self._shared_fever_opp_max_mps: float = 4.5
        self._refresh_cached_config_params()

        self._tick_task: asyncio.Task[None] | None = None
        self._running = False
        self._tick_count = 0
        self._last_tick_at: float | None = None
        self._tick_durations_ms: deque[float] = deque(maxlen=600)
        self._tick_drifts_ms: deque[float] = deque(maxlen=600)

        self.peak_online = 0
        self.peak_rooms = 0
        self.completed_matches = 0
        self.messages_in = 0
        self.messages_out = 0
        self.bytes_in = 0
        self.bytes_out = 0
        self.dropped_frames = 0
        self.boss_damage = 0

        self.superlatives: dict[str, Any] = {
            "longest_chase_pair": None,
            "fastest_catch": None,
            "most_chaos_hits": None,
            "bounty_streak": None,
        }

    async def start(self) -> None:
        if self._running and self._tick_task and not self._tick_task.done():
            return
        self._running = True
        self._last_tick_at = time.monotonic()
        self._tick_task = asyncio.create_task(self._tick_loop(), name="arena-hub-tick")

    async def ensure_started(self) -> None:
        if not self._running or self._tick_task is None or self._tick_task.done():
            await self.start()

    async def stop(self) -> None:
        self._running = False
        if self._tick_task and not self._tick_task.done():
            self._tick_task.cancel()
            try:
                await self._tick_task
            except asyncio.CancelledError:
                pass
        self._tick_task = None

        for session in list(self.players.values()):
            if session.writer_task and not session.writer_task.done():
                session.writer_task.cancel()
                try:
                    await session.writer_task
                except asyncio.CancelledError:
                    pass
            session.writer_task = None
            session.ws = None
        self._connected_humans.clear()

        for screen in list(self.screens.values()):
            if screen.writer_task and not screen.writer_task.done():
                screen.writer_task.cancel()
                try:
                    await screen.writer_task
                except asyncio.CancelledError:
                    pass
            screen.writer_task = None
        self.screens.clear()

    async def _safe_close_ws(self, ws: WebSocket, code: int | None = None) -> None:
        try:
            if code is None:
                await asyncio.wait_for(ws.close(), timeout=1.0)
            else:
                await asyncio.wait_for(ws.close(code=code), timeout=1.0)
        except Exception:
            pass

    def _enqueue(
        self,
        target: PlayerSession | ScreenClient,
        payload: str | tuple[str, int],
        *,
        droppable: bool = True,
    ) -> bool:
        if getattr(target, "ws", None) is None or target.writer_task is None or target.writer_task.done():
            return False
        frame = payload if isinstance(payload, tuple) else _pack_frame(payload)
        if not droppable:
            q = target.reliable_queue
            if len(q) >= RELIABLE_QUEUE_MAXSIZE:
                q.popleft()
                self.dropped_frames += 1
            q.append(frame)
        else:
            q = target.droppable_queue
            while len(q) >= DROPPABLE_QUEUE_MAXSIZE:
                q.popleft()
                self.dropped_frames += 1
            q.append(frame)
        ev = target.send_event
        if ev is not None:
            ev.set()
        return True

    async def _writer_loop(self, target: PlayerSession | ScreenClient) -> None:
        bound_ws = getattr(target, "ws", None)
        my_task = asyncio.current_task()
        unexpected_error = False

        async def _send_batch(ws: WebSocket, batch: list[tuple[str, int]]) -> None:
            for frame_text, frame_bytes in batch:
                await ws.send_text(frame_text)
                self.messages_out += 1
                self.bytes_out += frame_bytes

        try:
            while True:
                while target.reliable_queue or target.droppable_queue:
                    ws = getattr(target, "ws", None)
                    if ws is None:
                        break
                    batch: list[tuple[str, int]] = []
                    while len(batch) < WRITER_BATCH_MAX:
                        if target.reliable_queue:
                            batch.append(target.reliable_queue.popleft())
                        elif target.droppable_queue:
                            batch.append(target.droppable_queue.popleft())
                        else:
                            break
                    if not batch:
                        break
                    try:
                        if len(batch) == 1:
                            text, byte_len = batch[0]
                            await asyncio.wait_for(ws.send_text(text), timeout=1.5)
                            self.messages_out += 1
                            self.bytes_out += byte_len
                        else:
                            await asyncio.wait_for(_send_batch(ws, batch), timeout=1.5)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        unexpected_error = True
                        break
                if unexpected_error:
                    break
                ev = target.send_event
                if ev is None:
                    break
                ev.clear()
                if target.reliable_queue or target.droppable_queue:
                    continue
                await ev.wait()
        except asyncio.CancelledError:
            raise
        except Exception:
            unexpected_error = True
        finally:
            if unexpected_error and bound_ws is not None and getattr(target, "ws", None) is bound_ws:
                target.ws = None
                if target.writer_task is my_task:
                    target.writer_task = None
                if isinstance(target, PlayerSession):
                    self._connected_humans.discard(target.player_id)
                    if target.player_id in self.match_queue:
                        self.match_queue.remove(target.player_id)
                    self._leave_spectate(target)
                    self.pending_challenges.pop(target.player_id, None)
                    if target.room_id and target.room_id in self.rooms and target.disconnected_at is None:
                        target.disconnected_at = time.monotonic()
                    target.status = "offline"
                    self._mark_leaderboard_dirty()
                elif isinstance(target, ScreenClient):
                    self.screens.pop(target.client_id, None)
                try:
                    await asyncio.wait_for(bound_ws.close(code=1011), timeout=1.0)
                except Exception:
                    pass

    def _start_writer(self, target: PlayerSession | ScreenClient) -> None:
        if target.writer_task and not target.writer_task.done():
            target.writer_task.cancel()
        target.reliable_queue.clear()
        target.droppable_queue.clear()
        target.send_event = asyncio.Event()
        target.writer_task = asyncio.create_task(self._writer_loop(target))

    def _leave_spectate(self, session: PlayerSession) -> None:
        rid = session.spectate_room_id
        if rid and rid in self.rooms:
            room = self.rooms[rid]
            room.spectators.discard(session.player_id)
            if session.player_id in room.challenger_queue:
                room.challenger_queue.remove(session.player_id)
        session.spectate_room_id = None

    def _register_pending_challenge(self, target_id: str, challenger_id: str, now: float) -> bool:
        bucket = self.pending_challenges.setdefault(target_id, {})
        expired = [cid for cid, exp in bucket.items() if exp < now]
        for cid in expired:
            del bucket[cid]
        if challenger_id not in bucket and len(bucket) >= MAX_PENDING_CHALLENGES_PER_TARGET:
            return False
        bucket[challenger_id] = now + CHALLENGE_TTL_SEC
        return True

    def _consume_ctrl_token(self, session: PlayerSession, now: float) -> bool:
        if session.ctrl_token_ts <= 0.0:
            session.ctrl_token_ts = now
            session.ctrl_tokens = CTRL_BUCKET_CAPACITY
        else:
            dt = max(0.0, now - session.ctrl_token_ts)
            session.ctrl_token_ts = now
            session.ctrl_tokens = min(
                CTRL_BUCKET_CAPACITY,
                session.ctrl_tokens + dt * CTRL_BUCKET_REFILL_PER_SEC,
            )
        if session.ctrl_tokens < 1.0:
            return False
        session.ctrl_tokens -= 1.0
        return True

    def _prune_offline_players(self, now: float) -> int:
        stale_pairs = [
            pair
            for pair, ts in self._challenge_pair_last_at.items()
            if (now - ts) >= CHALLENGE_PAIR_COOLDOWN_SEC
        ]
        for pair in stale_pairs:
            self._challenge_pair_last_at.pop(pair, None)

        if len(self.players) <= MAX_PLAYERS_BEFORE_PRUNE:
            return 0

        self._refresh_leaderboard_cache()
        keep_top = {
            row["player_id"] for row in self._leaderboard_cache_compact[:PRUNE_KEEP_TOP_LEADERBOARD]
        }
        removed = 0
        for pid in list(self.players.keys()):
            sess = self.players[pid]
            if sess.ws is not None or sess.is_bot or pid in keep_top:
                continue
            if sess.room_id and sess.room_id in self.rooms:
                continue
            if (now - sess.last_seen_at) <= OFFLINE_PRUNE_TTL_SEC:
                continue
            self.players.pop(pid, None)
            self._unindex_player(pid, sess)
            self.pending_challenges.pop(pid, None)
            if pid in self.match_queue:
                self.match_queue.remove(pid)
            removed += 1
        if removed:
            self._mark_leaderboard_dirty()
        return removed

    def _set_player_invite_code(self, sess: PlayerSession, code: str) -> None:
        old_code = sess.invite_code
        if old_code and old_code != code and self._player_by_invite_code.get(old_code) == sess.player_id:
            self._player_by_invite_code.pop(old_code, None)
        sess.invite_code = code
        if code:
            self._player_by_invite_code[code] = sess.player_id

    def _unindex_player(self, player_id: str, sess: PlayerSession | None) -> None:
        self._connected_humans.discard(player_id)
        if sess is not None and sess.invite_code:
            if self._player_by_invite_code.get(sess.invite_code) == player_id:
                self._player_by_invite_code.pop(sess.invite_code, None)

    def _refresh_cached_config_params(self) -> None:
        self._public_config_bytes = None
        fever_params = self._card_level1("shared_fever")
        self._shared_fever_caster_max_mps = float(fever_params.get("caster_max_mps", 6.75))
        self._shared_fever_opp_max_mps = float(fever_params.get("opp_max_mps", 4.5))
        for sess in self.players.values():
            self._refresh_speed_multiplier(sess)

    def get_public_config_bytes(self) -> bytes:
        if self._public_config_bytes is None:
            self._public_config_bytes = _json_dumps_bytes(
                {"rules": self.rules, "cards": self.cards, "shop": SHOP_CATALOG}
            )
        return self._public_config_bytes

    def _card_level1(self, card_id: str) -> dict[str, Any]:
        card = self.cards_by_id.get(card_id)
        if not isinstance(card, dict):
            return {}
        levels = card.get("levels")
        if isinstance(levels, dict) and isinstance(levels.get("1"), dict):
            return levels["1"]
        return {}

    def _apply_rules_attrs(self) -> None:
        match_cfg = self.rules.get("match", {})
        sync_cfg = self.rules.get("sync", {})
        rogue_cfg = self.rules.get("roguelike", {})

        self.round_duration_sec = float(match_cfg.get("round_duration_sec", 20.0))
        self.initial_gap_meters = float(match_cfg.get("initial_gap_meters", 10.0))
        self.track_length_meters = float(match_cfg.get("track_length_meters", 80.0))
        self.tick_interval_sec = max(0.05, float(sync_cfg.get("tick_interval_ms", 200)) / 1000.0)
        self.ghost_fallback_sec = float(sync_cfg.get("ghost_fallback_sec", 3.0))
        self.max_passive_slots = int(rogue_cfg.get("max_passive_slots", 4))
        self.max_card_level = int(rogue_cfg.get("max_card_level", 3))
        self.speed_multiplier_cap = float(rogue_cfg.get("speed_multiplier_cap", 1.6))
        self.skip_draft_bonus = int(rogue_cfg.get("skip_draft_bonus_score", 15))
        self.bounty_win_streak = int(rogue_cfg.get("bounty_win_streak", 3))

    def _allocate_invite_code(self) -> str:
        used = self._player_by_invite_code
        for _ in range(64):
            code = str(self._rng.randint(1000, 9999))
            if code not in used:
                return code
        if len(used) < 9000:
            for num in range(1000, 10000):
                code = str(num)
                if code not in used:
                    return code
        while True:
            code = str(self._rng.randint(10000, 99999))
            if code not in used:
                return code

    def _human_online_count(self) -> int:
        count = 0
        stale: list[str] = []
        for pid in self._connected_humans:
            p = self.players.get(pid)
            if p is not None and p.ws is not None and not p.is_bot:
                count += 1
            else:
                stale.append(pid)
        for pid in stale:
            self._connected_humans.discard(pid)
        return count

    def _named_human_count(self) -> int:
        count = 0
        stale: list[str] = []
        for pid in self._connected_humans:
            p = self.players.get(pid)
            if p is not None and p.ws is not None and not p.is_bot:
                if p.nickname:
                    count += 1
            else:
                stale.append(pid)
        for pid in stale:
            self._connected_humans.discard(pid)
        return count

    def _bot_online_count(self) -> int:
        return sum(1 for p in self.players.values() if p.is_bot and p.bot_enabled)

    def _online_count(self) -> int:
        return self._human_online_count() + self._bot_online_count()

    def _is_human_in_room_side(self, player_id: str, is_ghost: bool) -> bool:
        if is_ghost:
            return False
        sess = self.players.get(player_id)
        return sess is not None and not sess.is_bot

    def _is_bot_vs_bot_room(self, room: MatchRoom) -> bool:
        return (
            not self._is_human_in_room_side(room.police_id, room.police_is_ghost)
            and not self._is_human_in_room_side(room.thief_id, room.thief_is_ghost)
        )

    def _teardown_bot_vs_bot_room(
        self,
        room: MatchRoom,
        *,
        skip_bot_id: str | None = None,
        now: float | None = None,
    ) -> None:
        ts = now if now is not None else time.monotonic()
        room.finished = True
        self.rooms.pop(room.room_id, None)
        room.challenger_queue.clear()
        spec_end_frame = _pack_frame(
            {
                "type": "spectate_end",
                "room_id": room.room_id,
                "winner_role": "",
                "reason": "room_closed",
                "elapsed_sec": round(max(0.0, ts - room.started_at), 2),
            }
        )
        for spec_id in list(room.spectators):
            spec_sess = self.players.get(spec_id)
            if spec_sess is not None:
                spec_sess.spectate_room_id = None
                if spec_sess.status == "spectating":
                    spec_sess.status = "idle"
                self._enqueue(spec_sess, spec_end_frame, droppable=False)
        room.spectators.clear()
        for side_id, is_ghost in ((room.police_id, room.police_is_ghost), (room.thief_id, room.thief_is_ghost)):
            if is_ghost or side_id == skip_bot_id:
                continue
            other = self.players.get(side_id)
            if other is not None and other.room_id == room.room_id:
                other.room_id = None
                other.pending_draft = None
                other.draft_deadline = 0.0
                other.status = "idle"
                other_bot = self.bots.get(side_id)
                if other_bot is not None:
                    other_bot.next_action_at = ts + self._bot_rng.uniform(0.5, 1.5)
        self._mark_leaderboard_dirty()

    def _evict_bot_for_name_collision(self, bot_id: str, *, now: float | None = None) -> bool:
        bot = self.bots.get(bot_id)
        sess = self.players.get(bot_id)
        if bot is None or sess is None:
            return False
        ts = now if now is not None else time.monotonic()
        room = self.rooms.get(sess.room_id) if sess.room_id else None
        if room is not None and not self._is_bot_vs_bot_room(room):
            bot.warmup_retiring = True
            bot.auto_queue = False
            temp_name = f"{bot.nickname[:12]}_离场"
            bot.nickname = temp_name
            sess.nickname = temp_name
            if room.police_id == bot_id:
                room.police_name = temp_name
            if room.thief_id == bot_id:
                room.thief_name = temp_name
            if bot_id in self.match_queue:
                self.match_queue.remove(bot_id)
            self._mark_leaderboard_dirty()
            return False
        if room is not None:
            self._teardown_bot_vs_bot_room(room, skip_bot_id=bot_id, now=ts)
        return self.delete_bot(bot_id)

    def _find_warmup_bot(self, nickname: str, *, include_retiring: bool = False) -> BotProfile | None:
        for bot in self.bots.values():
            if not bot.is_warmup or bot.nickname != nickname:
                continue
            if not include_retiring and bot.warmup_retiring:
                continue
            return bot
        return None

    def _any_alive_warmup_bot(self) -> BotProfile | None:
        for bot in self.bots.values():
            if bot.is_warmup and not bot.warmup_retiring:
                return bot
        return None

    def _retire_one_warmup_bot(self, candidates: list[BotProfile], *, now: float) -> bool:
        if not candidates:
            return False
        # Priority 1: idle / matching / drafting (not inside an active room)
        for bot in candidates:
            sess = self.players.get(bot.bot_id)
            if sess is None or not sess.room_id or sess.room_id not in self.rooms:
                self.delete_bot(bot.bot_id)
                return True
        # Priority 2: inside a bot-vs-bot room
        for bot in candidates:
            sess = self.players.get(bot.bot_id)
            room = self.rooms.get(sess.room_id) if (sess and sess.room_id) else None
            if room is not None and self._is_bot_vs_bot_room(room):
                self._teardown_bot_vs_bot_room(room, skip_bot_id=bot.bot_id, now=now)
                self.delete_bot(bot.bot_id)
                return True
        # Priority 3: inside a match with a real human -> retire gracefully on match end
        victim = candidates[0]
        victim.warmup_retiring = True
        victim.auto_queue = False
        if victim.bot_id in self.match_queue:
            self.match_queue.remove(victim.bot_id)
        self._mark_leaderboard_dirty()
        return True

    def _trigger_warmup(self, now: float | None = None) -> int:
        ts = now if now is not None else time.monotonic()
        taken_human = {p.nickname for p in self.players.values() if not p.is_bot and p.nickname}
        existing_warmup = {b.nickname for b in self.bots.values() if b.is_warmup and not b.warmup_retiring}
        spawned = 0
        for entry in DEFAULT_WARMUP_ROSTER:
            name = str(entry["nickname"])
            if name in taken_human or name in existing_warmup:
                continue
            bot_id = "bot_" + uuid.uuid4().hex[:6]
            role_pref = str(entry["role_pref"])
            bot = BotProfile(
                bot_id=bot_id,
                nickname=name,
                role_pref=role_pref,
                skill_cps=float(entry["skill_cps"]),
                typo_rate=float(entry["typo_rate"]),
                persona="chill",
                auto_queue=True,
                enabled=True,
                next_action_at=ts + self._bot_rng.uniform(0.3, 1.5),
                is_warmup=True,
                warmup_pinned=bool(entry["pinned"]),
                warmup_retiring=False,
            )
            sess = PlayerSession(
                player_id=bot_id,
                nickname=name,
                invite_code="",
                role_pref=role_pref,
                status="idle",
                is_bot=True,
                bot_enabled=True,
            )
            self._set_player_invite_code(sess, self._allocate_invite_code())
            self.bots[bot_id] = bot
            self.players[bot_id] = sess
            spawned += 1
        self.warmup_triggered = True
        cur_humans = self._named_human_count()
        self.warmup_peak_humans = max(self.warmup_peak_humans, max(1, cur_humans) if cur_humans > 0 else 0)
        self._mark_leaderboard_dirty()
        self.peak_online = max(self.peak_online, self._online_count())
        self._update_warmup_lifecycle(ts)
        return spawned

    def _update_warmup_lifecycle(self, now: float) -> None:
        if not self.warmup_triggered:
            return
        cur_humans = self._named_human_count()
        if cur_humans > self.warmup_peak_humans:
            self.warmup_peak_humans = cur_humans
        desired_non_pinned = max(
            0,
            10 - max(0, (self.warmup_peak_humans - 1) // max(1, self.warmup_retire_step)),
        )
        while True:
            alive_non_pinned = [
                b
                for b in self.bots.values()
                if b.is_warmup and not b.warmup_pinned and not b.warmup_retiring
            ]
            if len(alive_non_pinned) <= desired_non_pinned:
                break
            if not self._retire_one_warmup_bot(alive_non_pinned, now=now):
                break
        if (
            self.warmup_triggered
            and not self.warmup_egg_fired
            and self.warmup_peak_humans >= self.warmup_egg_trigger_humans
        ):
            self._fire_warmup_egg(now)

    def _fire_warmup_egg(self, now: float) -> bool:
        if self.warmup_egg_fired:
            return False
        self.warmup_egg_fired = True
        speaker = self._find_warmup_bot("kskbl") or self._any_alive_warmup_bot()
        if speaker is not None:
            self._broadcast_announcement(
                "megaphone",
                speaker.nickname,
                self.warmup_megaphone_text,
            )
        self.warmup_egg_bounty_due_at = now + 3.5
        return True

    def _maybe_fire_warmup_egg_bounty(self, now: float) -> None:
        if self.warmup_egg_bounty_due_at is None or now < self.warmup_egg_bounty_due_at:
            return
        self.warmup_egg_bounty_due_at = None
        target_bot = self._find_warmup_bot("219诗鬼", include_retiring=True)
        if target_bot is None:
            return
        target_sess = self.players.get(target_bot.bot_id)
        if target_sess is None:
            return
        alive_others = [
            b
            for b in self.bots.values()
            if b.is_warmup and not b.warmup_retiring and b.bot_id != target_bot.bot_id
        ]
        if not alive_others:
            return
        preferred = [b for b in alive_others if b.nickname != "kskbl"]
        pool = preferred if preferred else alive_others
        placer = self._bot_rng.choice(pool)
        target_sess.bounty_coins += 40
        self._mark_leaderboard_dirty()
        self._broadcast_announcement(
            "bounty",
            placer.nickname,
            f"{placer.nickname} 给 {target_sess.nickname} 挂了 +40 金币悬赏！",
            extra={
                "target_id": target_sess.player_id,
                "target_name": target_sess.nickname,
                "bounty_coins": target_sess.bounty_coins,
            },
        )

    def _is_session_active(self, sess: PlayerSession | None) -> bool:
        if sess is None:
            return False
        return sess.ws is not None or (sess.is_bot and sess.bot_enabled)

    def _mark_leaderboard_dirty(self) -> None:
        self._leaderboard_dirty = True
        self._leaderboard_full_dirty = True
        self._lobby_snapshot_dirty = True

    def _refresh_leaderboard_cache(self, *, need_full: bool = False) -> None:
        if self._leaderboard_dirty:
            ranked = sorted(
                [p for p in self.players.values() if p.nickname],
                key=lambda p: (-p.score, -p.wins, p.player_id),
            )
            compact_rows: list[dict[str, Any]] = []
            rank_by_id: dict[str, int] = {}
            for idx, p in enumerate(ranked, start=1):
                rank_by_id[p.player_id] = idx
                status = p.status if self._is_session_active(p) else "offline"
                compact_rows.append(
                    {
                        "rank": idx,
                        "player_id": p.player_id,
                        "invite_code": p.invite_code,
                        "nickname": p.nickname,
                        "score": p.score,
                        "coins": p.coins,
                        "bounty_coins": p.bounty_coins,
                        "wins": p.wins,
                        "losses": p.losses,
                        "win_streak": p.win_streak,
                        "status": status,
                        "room_id": p.room_id,
                        "is_bot": p.is_bot,
                        "active_card": p.active_card,
                        "active_stock": p.active_stock,
                    }
                )
            self._rank_by_id = rank_by_id
            self._leaderboard_cache_compact = compact_rows
            self._leaderboard_dirty = False
            self._leaderboard_full_dirty = True
        if need_full and self._leaderboard_full_dirty:
            full_rows: list[dict[str, Any]] = []
            for base in self._leaderboard_cache_compact:
                p = self.players.get(base["player_id"])
                full_row = dict(base)
                full_row["passives"] = dict(p.passives) if p is not None else {}
                full_row["next_match_buffs"] = list(p.next_match_buffs) if p is not None else []
                full_rows.append(full_row)
            self._leaderboard_cache_full = full_rows
            self._leaderboard_full_dirty = False

    def _build_leaderboard(self, limit: int = 30, *, compact: bool = False) -> list[dict[str, Any]]:
        self._refresh_leaderboard_cache(need_full=not compact)
        rows = self._leaderboard_cache_compact if compact else self._leaderboard_cache_full
        return rows[:limit]

    def _player_rank(self, player_id: str) -> tuple[int, int]:
        self._refresh_leaderboard_cache()
        total = max(1, len(self._rank_by_id))
        return self._rank_by_id.get(player_id, total), total

    def _build_lobby_snapshot_frame(self) -> tuple[str, int]:
        if not self._lobby_snapshot_dirty and self._lobby_snapshot_cache is not None:
            return self._lobby_snapshot_cache
        frame = _pack_frame(
            {
                "type": "lobby_snapshot",
                "online": self._online_count(),
                "active_rooms": len(self.rooms),
                "queue_size": len(self.match_queue),
                "boss_damage": self.boss_damage,
                "leaderboard": self._build_leaderboard(30, compact=True),
            }
        )
        self._lobby_snapshot_cache = frame
        self._lobby_snapshot_dirty = False
        return frame

    def _broadcast_lobby_snapshot(self, *, mark_dirty: bool = False) -> None:
        if mark_dirty:
            self._lobby_snapshot_dirty = True
        if not self._connected_humans:
            return
        recipients: list[PlayerSession] = []
        stale: list[str] = []
        for pid in self._connected_humans:
            sess = self.players.get(pid)
            if sess is None or sess.ws is None or sess.is_bot:
                stale.append(pid)
                continue
            if sess.status in ("idle", "matching"):
                recipients.append(sess)
        for pid in stale:
            self._connected_humans.discard(pid)
        if not recipients:
            return
        lobby_frame = self._build_lobby_snapshot_frame()
        for sess in recipients:
            self._enqueue(sess, lobby_frame, droppable=True)

    def _build_lobby_snapshot_json(self) -> str:
        return self._build_lobby_snapshot_frame()[0]

    def _build_room_tick_payload(self, room: MatchRoom, now: float) -> dict[str, Any]:
        elapsed = max(0.0, now - room.started_at)
        remain = max(0.0, room.duration_sec - elapsed)
        payload: dict[str, Any] = {
            "type": "room_tick",
            "room_id": room.room_id,
            "remain_sec": round(remain, 2),
            "police_pos": round(room.police_pos, 2),
            "thief_pos": round(room.thief_pos, 2),
            "police_key": room.police_last_key,
            "thief_key": room.thief_last_key,
            "police_hits": room.police_hits,
            "thief_hits": room.thief_hits,
            # Keep stumble/panic keys present as tests assert False/0 defaults.
            "thief_stumble": bool(now < room.thief_miss_lock_until),
            "thief_panic": int(room.thief_miss_streak),
            "police_stumble": bool(now < room.police_miss_lock_until),
        }
        if now < room.shared_fever_until:
            payload["shared_fever"] = True
        if room.police_debuff:
            payload["police_debuff"] = room.police_debuff["id"]
        if room.thief_debuff:
            payload["thief_debuff"] = room.thief_debuff["id"]
        return payload

    def _build_room_tick_json(self, room: MatchRoom, now: float) -> str:
        return _json_dumps(self._build_room_tick_payload(room, now))

    def _build_screen_snapshot_payload(self, now: float) -> dict[str, Any]:
        room_list = list(self.rooms.values())
        featured = room_list[0] if room_list else None
        pairs = [
            {
                "room_id": r.room_id,
                "p": r.police_name,
                "t": r.thief_name,
                "pp": round(r.police_pos, 1),
                "tp": round(r.thief_pos, 1),
                "gap": round(r.thief_pos - r.police_pos, 1),
            }
            for r in room_list[:40]
        ]
        featured_payload = None
        if featured is not None:
            featured_payload = {
                "room_id": featured.room_id,
                "police": featured.police_name,
                "thief": featured.thief_name,
                "police_pos": round(featured.police_pos, 2),
                "thief_pos": round(featured.thief_pos, 2),
                "remain_sec": round(max(0.0, featured.duration_sec - (now - featured.started_at)), 1),
            }
        return {
            "type": "screen_snapshot",
            "online": self._online_count(),
            "active_rooms": len(room_list),
            "boss_damage": self.boss_damage,
            "pairs": pairs,
            "featured": featured_payload,
            "superlatives": self.superlatives,
            "announcements": list(self.announcements)[-5:],
            "leaderboard": self._build_leaderboard(10),
        }

    def _build_screen_snapshot_json(self, now: float) -> str:
        return _json_dumps(self._build_screen_snapshot_payload(now))

    def _miss_penalty_cfg(self, role: str) -> dict[str, Any]:
        fallback = _FALLBACK_RULES["miss_penalty"].get(role, _FALLBACK_RULES["miss_penalty"]["police"])
        mp = self.rules.get("miss_penalty")
        if isinstance(mp, dict) and isinstance(mp.get(role), dict):
            return mp[role]
        return fallback

    def _register_miss(self, room: MatchRoom, role: str, now: float) -> tuple[int, float]:
        cfg = self._miss_penalty_cfg(role)
        decay_sec = float(cfg.get("decay_sec", 3.0))
        base_sec = float(cfg.get("base_sec", 0.0))
        step_sec = float(cfg.get("step_sec", 0.0))
        max_sec = float(cfg.get("max_sec", 0.0))

        if role == "police":
            streak = room.police_miss_streak
            last_miss_at = room.police_last_miss_at
        else:
            streak = room.thief_miss_streak
            last_miss_at = room.thief_last_miss_at

        if last_miss_at > 0 and (now - last_miss_at) > decay_sec:
            streak = 0
        streak += 1
        last_miss_at = now

        if max_sec <= 0.0 or base_sec <= 0.0:
            lock_sec = 0.0
        else:
            lock_sec = min(max_sec, base_sec + (streak - 1) * step_sec)

        if role == "police":
            room.police_miss_streak = streak
            room.police_last_miss_at = last_miss_at
            if lock_sec > 0.0:
                room.police_miss_lock_until = now + lock_sec
        else:
            room.thief_miss_streak = streak
            room.thief_last_miss_at = last_miss_at
            if lock_sec > 0.0:
                room.thief_miss_lock_until = now + lock_sec

        return streak, round(lock_sec, 3)

    def _clear_miss_streak(self, room: MatchRoom, role: str) -> None:
        if role == "police":
            room.police_miss_streak = 0
        else:
            room.thief_miss_streak = 0

    def _refresh_speed_multiplier(self, session: PlayerSession) -> float:
        bonus = 0.0
        for cid, lv in session.passives.items():
            card = self.cards_by_id.get(cid)
            if not card:
                continue
            lv_data = card.get("levels", {}).get(str(lv), {})
            bonus += float(lv_data.get("speed_bonus", 0.05))
        session.speed_mul = min(self.speed_multiplier_cap, 1.0 + bonus)
        return session.speed_mul

    def _speed_multiplier(self, session: PlayerSession | None) -> float:
        if session is None:
            return 1.0
        return session.speed_mul

    def _start_room(
        self,
        police: PlayerSession | None,
        thief: PlayerSession | None,
        *,
        police_ghost_name: str = "幽灵警长",
        thief_ghost_name: str = "幽灵键盘侠",
        now: float | None = None,
    ) -> MatchRoom:
        ts = now if now is not None else time.monotonic()
        room_id = "r_" + uuid.uuid4().hex[:8]
        p_id = police.player_id if police else ("ghost_p_" + uuid.uuid4().hex[:6])
        t_id = thief.player_id if thief else ("ghost_t_" + uuid.uuid4().hex[:6])
        p_name = police.nickname if police else police_ghost_name
        t_name = thief.nickname if thief else thief_ghost_name

        room = MatchRoom(
            room_id=room_id,
            police_id=p_id,
            thief_id=t_id,
            police_name=p_name,
            thief_name=t_name,
            police_is_ghost=(police is None),
            thief_is_ghost=(thief is None),
            started_at=ts,
            duration_sec=self.round_duration_sec,
            track_length=self.track_length_meters,
            police_pos=0.0,
            thief_pos=self.initial_gap_meters,
        )
        # Apply and consume one-shot next-match shop buffs (thief rocket first so police cap is consistent)
        if thief is not None and "start_rocket" in thief.next_match_buffs:
            thief.next_match_buffs.remove("start_rocket")
            room.thief_pos = min(room.track_length - 5.0, room.thief_pos + 5.0)
        if police is not None and "start_rocket" in police.next_match_buffs:
            police.next_match_buffs.remove("start_rocket")
            room.police_pos = min(room.thief_pos - 2.0, room.police_pos + 5.0)

        p_full_charge = False
        t_full_charge = False
        if police is not None and "full_charge" in police.next_match_buffs:
            police.next_match_buffs.remove("full_charge")
            p_full_charge = True
            room.police_charge = CHARGE_THRESHOLD
        if thief is not None and "full_charge" in thief.next_match_buffs:
            thief.next_match_buffs.remove("full_charge")
            t_full_charge = True
            room.thief_charge = CHARGE_THRESHOLD

        if police is not None and "first_shield" in police.next_match_buffs:
            police.next_match_buffs.remove("first_shield")
            room.police_shield = True
        if thief is not None and "first_shield" in thief.next_match_buffs:
            thief.next_match_buffs.remove("first_shield")
            room.thief_shield = True

        self.rooms[room_id] = room
        self.peak_rooms = max(self.peak_rooms, len(self.rooms))

        for role, sess, opp_name, is_ghost, full_charge, has_shield in (
            ("police", police, t_name, room.thief_is_ghost, p_full_charge, room.police_shield),
            ("thief", thief, p_name, room.police_is_ghost, t_full_charge, room.thief_shield),
        ):
            if sess is None:
                continue
            self._leave_spectate(sess)
            sess.status = "playing"
            sess.room_id = room_id
            sess.pending_draft = None
            sess.draft_deadline = 0.0
            payload = _json_dumps(
                {
                    "type": "match_found",
                    "room_id": room_id,
                    "role": role,
                    "police_name": p_name,
                    "thief_name": t_name,
                    "opponent_name": opp_name,
                    "opponent_is_ghost": is_ghost,
                    "duration_sec": room.duration_sec,
                    "track_length": room.track_length,
                    "police_pos": room.police_pos,
                    "thief_pos": room.thief_pos,
                    "start_full_charge": full_charge,
                    "has_first_shield": has_shield,
                    "active_stock": sess.active_stock,
                }
            )
            self._enqueue(sess, payload, droppable=False)
        self._mark_leaderboard_dirty()
        return room

    def _try_matchmaking(self, now: float) -> None:
        # Remove stale or already busy entries
        clean_queue: list[str] = []
        seen: set[str] = set()
        for pid in self.match_queue:
            if pid in seen:
                continue
            sess = self.players.get(pid)
            if not self._is_session_active(sess) or sess.status != "matching":
                continue
            seen.add(pid)
            clean_queue.append(pid)
        self.match_queue = clean_queue

        used: set[str] = set()
        # First pass: pair compatible role preferences, or anyone waiting >= 1.2s
        for idx, pid_a in enumerate(self.match_queue):
            if pid_a in used:
                continue
            sess_a = self.players.get(pid_a)
            if sess_a is None or sess_a.status != "matching":
                continue
            wait_a = now - sess_a.queued_at
            partner_id: str | None = None
            for pid_b in self.match_queue[idx + 1 :]:
                if pid_b in used:
                    continue
                sess_b = self.players.get(pid_b)
                if sess_b is None or sess_b.status != "matching":
                    continue
                compatible = (
                    sess_a.role_pref == "auto"
                    or sess_b.role_pref == "auto"
                    or sess_a.role_pref != sess_b.role_pref
                    or wait_a >= 1.2
                )
                if compatible:
                    partner_id = pid_b
                    break
            if partner_id is not None:
                sess_b = self.players[partner_id]
                used.add(pid_a)
                used.add(partner_id)
                if sess_a.role_pref == "thief" or (sess_b.role_pref == "police" and sess_a.role_pref != "police"):
                    police_s, thief_s = sess_b, sess_a
                else:
                    police_s, thief_s = sess_a, sess_b
                self._start_room(police_s, thief_s, now=now)

        if used:
            self.match_queue = [pid for pid in self.match_queue if pid not in used]

        # Second pass: ghost fallback for solo waiters past threshold
        still_waiting: list[str] = []
        for pid in self.match_queue:
            sess = self.players.get(pid)
            if sess is None or sess.status != "matching":
                continue
            if (now - sess.queued_at) >= self.ghost_fallback_sec:
                if sess.role_pref == "thief":
                    self._start_room(None, sess, now=now)
                else:
                    self._start_room(sess, None, now=now)
            else:
                still_waiting.append(pid)
        self.match_queue = still_waiting

    def _finish_room(
        self,
        room: MatchRoom,
        winner_role: str,
        reason: str,
        now: float,
        *,
        forfeiter_id: str | None = None,
    ) -> None:
        if room.finished:
            return
        room.finished = True
        room.winner_role = winner_role
        room.finish_reason = reason
        self.completed_matches += 1
        elapsed = max(0.5, now - room.started_at)

        # Track superlatives
        if winner_role == "police":
            best_catch = self.superlatives.get("fastest_catch")
            if best_catch is None or elapsed < best_catch["sec"]:
                self.superlatives["fastest_catch"] = {
                    "police": room.police_name,
                    "thief": room.thief_name,
                    "sec": round(elapsed, 2),
                }
        else:
            best_chase = self.superlatives.get("longest_chase_pair")
            if best_chase is None or elapsed > best_chase["sec"]:
                self.superlatives["longest_chase_pair"] = {
                    "police": room.police_name,
                    "thief": room.thief_name,
                    "sec": round(elapsed, 2),
                }
        if room.chaos_count > 0:
            best_chaos = self.superlatives.get("most_chaos_hits")
            if best_chaos is None or room.chaos_count > best_chaos["count"]:
                self.superlatives["most_chaos_hits"] = {
                    "room_id": room.room_id,
                    "pair": f"{room.police_name} vs {room.thief_name}",
                    "count": room.chaos_count,
                }

        p_sess = None if room.police_is_ghost else self.players.get(room.police_id)
        t_sess = None if room.thief_is_ghost else self.players.get(room.thief_id)

        winner_sess = p_sess if winner_role == "police" else t_sess
        loser_sess = t_sess if winner_role == "police" else p_sess
        winner_pid = winner_sess.player_id if winner_sess is not None else ""
        first_challenger: str | None = None
        for cid in room.challenger_queue:
            if cid == winner_pid:
                continue
            c_sess = self.players.get(cid)
            if c_sess is None or not self._is_session_active(c_sess):
                continue
            if c_sess.status == "playing":
                continue
            first_challenger = cid
            break
        room.challenger_queue.clear()

        claimed_bounty = 0
        bounty_loser_name = ""
        if winner_sess is not None and loser_sess is not None and loser_sess.bounty_coins > 0:
            claimed_bounty = loser_sess.bounty_coins
            bounty_loser_name = loser_sess.nickname
            loser_sess.bounty_coins = 0
            winner_sess.coins += claimed_bounty

        retiring_bot_ids: list[str] = []
        for role, sess in (("police", p_sess), ("thief", t_sess)):
            if sess is None:
                continue
            won = (role == winner_role)
            sess_bot = self.bots.get(sess.player_id) if sess.is_bot else None
            is_retiring_bot = bool(sess_bot is not None and sess_bot.warmup_retiring)
            if is_retiring_bot:
                retiring_bot_ids.append(sess.player_id)
            if won:
                sess.wins += 1
                sess.win_streak += 1
                sess.lose_streak = 0
                sess.score += 25 + min(15, sess.win_streak * 3)
                sess.coins += 35
                if sess.win_streak >= self.bounty_win_streak:
                    cur_bounty = self.superlatives.get("bounty_streak")
                    if cur_bounty is None or sess.win_streak >= cur_bounty["streak"]:
                        self.superlatives["bounty_streak"] = {
                            "nickname": sess.nickname,
                            "streak": sess.win_streak,
                        }
                if first_challenger and first_challenger != sess.player_id and not is_retiring_bot:
                    sess.queued_challenger_id = first_challenger
            else:
                sess.losses += 1
                sess.lose_streak += 1
                sess.win_streak = 0
                sess.score = max(0, sess.score - 5)
                sess.coins += 20

        self._mark_leaderboard_dirty()

        for role, sess in (("police", p_sess), ("thief", t_sess)):
            if sess is None:
                continue
            won = (role == winner_role)
            is_forfeiter = (forfeiter_id is not None and sess.player_id == forfeiter_id)
            is_retiring_bot = sess.player_id in retiring_bot_ids
            rank_idx, total_players = self._player_rank(sess.player_id)
            pool_name = "winner" if won else "loser_revenge"

            end_payload: dict[str, Any] = {
                "type": "match_end",
                "room_id": room.room_id,
                "winner_role": winner_role,
                "won": won,
                "reason": reason,
                "elapsed_sec": round(elapsed, 2),
                "police_pos": round(room.police_pos, 2),
                "thief_pos": round(room.thief_pos, 2),
                "score": sess.score,
                "coins": sess.coins,
                "bounty_coins": sess.bounty_coins,
                "bounty_claimed": claimed_bounty if won else 0,
                "next_match_buffs": list(sess.next_match_buffs),
                "active_card": sess.active_card,
                "active_stock": sess.active_stock,
                "rank": rank_idx,
                "win_streak": sess.win_streak,
                "pool": pool_name,
            }

            if is_forfeiter or is_retiring_bot:
                sess.pending_draft = None
                sess.room_id = None
                sess.status = "idle" if (self._is_session_active(sess) and not is_retiring_bot) else "offline"
            else:
                in_bottom_half = rank_idx > (total_players * 0.5)
                draft = roll_draft(
                    cards=self.cards,
                    drop_rates=self.drop_rates,
                    pool_name=pool_name,
                    passives=sess.passives,
                    active_card=sess.active_card,
                    active_stock=sess.active_stock,
                    in_bottom_half=in_bottom_half,
                    lose_streak=sess.lose_streak,
                    win_streak=sess.win_streak,
                    rounds_since_ssr=sess.rounds_since_ssr,
                    max_passive_slots=self.max_passive_slots,
                    max_card_level=self.max_card_level,
                )
                if any(d["tier"] == "SSR" for d in draft):
                    sess.rounds_since_ssr = 0
                else:
                    sess.rounds_since_ssr += 1

                sess.pending_draft = draft
                sess.room_id = None
                sess.status = "drafting" if self._is_session_active(sess) else "offline"
                if sess.is_bot and sess.player_id in self.bots:
                    self.bots[sess.player_id].next_action_at = now + self._bot_rng.uniform(0.6, 1.4)
                end_payload["draft_options"] = draft

            self._enqueue(sess, _json_dumps(end_payload), droppable=False)

        self._mark_leaderboard_dirty()

        spec_end_frame = _pack_frame(
            {
                "type": "spectate_end",
                "room_id": room.room_id,
                "winner_role": winner_role,
                "reason": reason,
                "elapsed_sec": round(elapsed, 2),
            }
        )
        for spec_id in list(room.spectators):
            spec_sess = self.players.get(spec_id)
            if spec_sess is not None:
                spec_sess.spectate_room_id = None
                if spec_sess.status == "spectating":
                    spec_sess.status = "idle"
                self._enqueue(spec_sess, spec_end_frame, droppable=False)
        room.spectators.clear()

        if claimed_bounty > 0 and winner_sess is not None:
            self._broadcast_announcement(
                "bounty_claimed",
                winner_sess.nickname or "匿名同学",
                f"{winner_sess.nickname} 击败 {bounty_loser_name} 领走 {claimed_bounty} 金币悬赏!",
                extra={"winner_id": winner_sess.player_id, "claimed": claimed_bounty},
            )

        for bid in retiring_bot_ids:
            self.delete_bot(bid)
        if self.warmup_triggered:
            self._update_warmup_lifecycle(now)

    def _broadcast_announcement(
        self,
        kind: str,
        sender: str,
        text: str,
        *,
        extra: dict[str, Any] | None = None,
    ) -> None:
        self._announcement_seq += 1
        item: dict[str, Any] = {
            "type": "global_announcement",
            "id": self._announcement_seq,
            "kind": kind,
            "sender": sender,
            "text": text,
            "ts": round(time.time(), 2),
        }
        if extra:
            item.update(extra)
        self.announcements.append(item)
        frame = _pack_frame(item)
        for pid in list(self._connected_humans):
            sess = self.players.get(pid)
            if sess is not None and sess.ws is not None:
                self._enqueue(sess, frame, droppable=False)
        for screen in list(self.screens.values()):
            self._enqueue(screen, frame, droppable=False)

    def _card_tier_rank(self, card_id: str | None) -> int:
        if not card_id:
            return 0
        card = self.cards_by_id.get(card_id)
        if not card:
            return 1
        return TIER_RANK.get(str(card.get("tier", "A")), 1)

    def _grant_active_card(
        self,
        session: PlayerSession,
        card_id: str,
        *,
        mode: str = "auto",
    ) -> tuple[bool, int, str]:
        if session.active_card == card_id and session.active_stock > 0:
            if session.active_stock >= MAX_ACTIVE_STOCK:
                return False, session.active_stock, "err_full"
            session.active_stock += 1
            return True, session.active_stock, "stack_same"

        if mode == "merge":
            if not session.active_card or session.active_stock <= 0:
                session.active_card = card_id
                session.active_stock = 1
                return True, 1, "replace"
            new_rank = self._card_tier_rank(card_id)
            cur_rank = self._card_tier_rank(session.active_card)
            if new_rank < cur_rank:
                return False, session.active_stock, "err_lower_tier"
            if session.active_stock >= MAX_ACTIVE_STOCK:
                return False, session.active_stock, "err_full"
            session.active_stock += 1
            action = "merge_same_tier" if new_rank == cur_rank else "merge_downgrade"
            return True, session.active_stock, action

        session.active_card = card_id
        session.active_stock = 1
        return True, 1, "replace"

    def _consume_active_stock(self, session: PlayerSession) -> None:
        session.active_stock = max(0, session.active_stock - 1)
        if session.active_stock <= 0:
            session.active_card = None
            session.active_stock = 0

    def _apply_draft_pick(
        self,
        session: PlayerSession,
        card_id: str,
        *,
        replace_id: str | None = None,
        active_mode: str = "auto",
    ) -> tuple[bool, str | None]:
        if card_id == "skip":
            session.score += self.skip_draft_bonus
            session.coins += 25
        else:
            card = self.cards_by_id.get(card_id)
            if card is not None:
                if card.get("slot_type") == "active":
                    ok, _, code = self._grant_active_card(session, card_id, mode=active_mode)
                    if not ok and code == "err_lower_tier":
                        self._grant_active_card(session, card_id, mode="replace")
                    elif not ok and code == "err_full" and active_mode == "merge":
                        return False, "err_full"
                else:
                    cur_lv = session.passives.get(card_id, 0)
                    if cur_lv > 0:
                        session.passives[card_id] = min(self.max_card_level, cur_lv + 1)
                    else:
                        if replace_id and replace_id in session.passives:
                            session.passives.pop(replace_id, None)
                        if len(session.passives) < self.max_passive_slots:
                            session.passives[card_id] = 1
                    self._refresh_speed_multiplier(session)
        session.pending_draft = None
        session.draft_deadline = 0.0
        session.status = "idle"
        self._mark_leaderboard_dirty()
        return True, None

    def _assign_pair_roles(
        self,
        sess_a: PlayerSession,
        sess_b: PlayerSession,
    ) -> tuple[PlayerSession, PlayerSession]:
        if sess_a.role_pref == "thief" or (
            sess_b.role_pref == "police" and sess_a.role_pref != "police"
        ):
            return sess_b, sess_a
        return sess_a, sess_b

    def _apply_debuff_and_fever(
        self,
        room: MatchRoom,
        *,
        is_police: bool,
        base_step: float,
        now: float,
    ) -> float:
        my_debuff = room.police_debuff if is_police else room.thief_debuff
        if my_debuff and now < float(my_debuff.get("until", 0.0)):
            did = my_debuff.get("id")
            if did == "banana_peel":
                return 0.0

        step = base_step
        role = "police" if is_police else "thief"
        in_fever = now < room.shared_fever_until
        if in_fever:
            fever_dur = max(0.5, float(room.shared_fever_until - room.shared_fever_started_at))
            progress = max(0.0, min(1.0, (now - room.shared_fever_started_at) / fever_dur))
            if room.shared_fever_caster == role:
                step *= 1.85 - 0.90 * progress
            else:
                step *= 1.25 - 0.50 * progress

        if my_debuff and now < float(my_debuff.get("until", 0.0)):
            did = my_debuff.get("id")
            if did in ("blackout_caps", "dialect_drop"):
                step *= 0.68
            elif did in ("key_swap", "faulty_key"):
                step *= 0.65

        if in_fever:
            caster_max_mps = self._shared_fever_caster_max_mps
            opp_max_mps = self._shared_fever_opp_max_mps
            tick_cap = (caster_max_mps if room.shared_fever_caster == role else opp_max_mps) * self.tick_interval_sec
            used = room.fever_tick_police_m if is_police else room.fever_tick_thief_m
            budget = max(0.0, tick_cap - used)
            step = min(step, budget)
            if is_police:
                room.fever_tick_police_m += step
            else:
                room.fever_tick_thief_m += step
        return step

    def _check_room_win_after_move(self, room: MatchRoom, now: float) -> bool:
        if room.police_pos >= room.thief_pos:
            room.police_pos = min(room.police_pos, room.thief_pos)
            self._finish_room(room, "police", "caught", now)
            self.rooms.pop(room.room_id, None)
            return True
        if room.thief_pos >= room.track_length:
            room.thief_pos = room.track_length
            self._finish_room(room, "thief", "finish_line", now)
            self.rooms.pop(room.room_id, None)
            return True
        return False

    def _apply_active_card(
        self,
        room: MatchRoom,
        *,
        caster_session: PlayerSession | None,
        is_police: bool,
        card_id: str,
        now: float,
    ) -> None:
        room.chaos_count += 1
        caster_role = "police" if is_police else "thief"
        blocked_by_shield = False
        params = self._card_level1(card_id)

        if card_id == "ai_instant_word":
            dash_m = max(0.0, float(params.get("dash_meters", 11.0)))
            inst_words = max(0, int(params.get("instant_words", 2)))
            if is_police:
                room.police_pos = min(room.track_length, room.police_pos + dash_m)
                room.police_words += inst_words
            else:
                room.thief_pos = min(room.track_length, room.thief_pos + dash_m)
                room.thief_words += inst_words
        elif card_id == "shared_fever":
            fever_dur = max(0.5, float(params.get("duration_sec", 5.5)))
            head_start_m = max(0.0, float(params.get("head_start_m", 3.0)))
            room.shared_fever_started_at = now
            room.shared_fever_until = now + fever_dur
            room.shared_fever_caster = caster_role
            if is_police:
                room.police_pos = min(room.track_length, room.police_pos + head_start_m)
            else:
                room.thief_pos = min(room.track_length, room.thief_pos + head_start_m)
        else:
            if is_police and room.thief_shield:
                room.thief_shield = False
                blocked_by_shield = True
            elif not is_police and room.police_shield:
                room.police_shield = False
                blocked_by_shield = True
            else:
                default_durations = {
                    "banana_peel": 4.0,
                    "faulty_key": 6.0,
                    "key_swap": 6.0,
                    "dialect_drop": 5.0,
                    "blackout_caps": 5.5,
                }
                if card_id == "banana_peel":
                    duration = max(0.5, float(params.get("slip_sec", default_durations["banana_peel"])))
                    knockback_m = max(0.0, float(params.get("knockback_m", 2.0)))
                else:
                    duration = max(0.5, float(params.get("duration_sec", default_durations.get(card_id, 5.0))))
                    knockback_m = 0.0
                debuff_obj = {"id": card_id, "until": now + duration}
                if is_police:
                    room.thief_debuff = debuff_obj
                    if card_id == "banana_peel":
                        room.thief_pos = min(room.thief_pos, max(room.police_pos + 0.1, room.thief_pos - knockback_m))
                else:
                    room.police_debuff = debuff_obj
                    if card_id == "banana_peel":
                        room.police_pos = max(0.0, room.police_pos - knockback_m)

        chaos_frame = _pack_frame(
            {
                "type": "chaos_event",
                "room_id": room.room_id,
                "by": "police" if is_police else "thief",
                "card_id": card_id,
                "blocked_by_shield": blocked_by_shield,
                "caster_active_card": caster_session.active_card if caster_session is not None else None,
                "caster_active_stock": caster_session.active_stock if caster_session is not None else 0,
            }
        )
        for target_id in (room.police_id, room.thief_id, *room.spectators):
            t_sess = self.players.get(target_id)
            if t_sess is not None:
                self._enqueue(t_sess, chaos_frame, droppable=False)

    def _tick_bots_lifecycle(self, now: float) -> None:
        tier_rank = {"SSR": 4, "SS": 3, "S": 2, "A": 1}
        for bot_id, bot in list(self.bots.items()):
            sess = self.players.get(bot_id)
            if sess is None:
                continue
            sess.bot_enabled = bot.enabled
            if not bot.enabled or bot.warmup_retiring:
                continue
            if sess.status == "drafting" and now >= bot.next_action_at:
                opts = sess.pending_draft or []
                if opts:
                    best = max(opts, key=lambda c: (tier_rank.get(str(c.get("tier", "A")), 1), self._bot_rng.random()))
                    ok, _ = self._apply_draft_pick(sess, str(best.get("id", "skip")))
                    if not ok:
                        self._apply_draft_pick(sess, "skip")
                else:
                    sess.status = "idle"
                    self._mark_leaderboard_dirty()
                bot.next_action_at = now + self._bot_rng.uniform(1.2, 3.0)
                cid = sess.queued_challenger_id
                if cid:
                    sess.queued_challenger_id = None
                    challenger = self.players.get(cid)
                    if (
                        challenger is not None
                        and self._is_session_active(challenger)
                        and challenger.status not in ("playing", "drafting")
                    ):
                        if cid in self.match_queue:
                            self.match_queue.remove(cid)
                        self._leave_spectate(challenger)
                        police_s, thief_s = self._assign_pair_roles(challenger, sess)
                        self._start_room(police_s, thief_s, now=now)
                        continue
            elif sess.status in ("idle", "offline") and bot.auto_queue and now >= bot.next_action_at:
                self._leave_spectate(sess)
                sess.role_pref = bot.role_pref
                sess.status = "matching"
                sess.queued_at = now
                if bot_id not in self.match_queue:
                    self.match_queue.append(bot_id)
                self._mark_leaderboard_dirty()
                bot.next_action_at = now + self._bot_rng.uniform(1.5, 3.5)

    def _advance_bot_in_room(
        self,
        room: MatchRoom,
        sess: PlayerSession,
        bot: BotProfile,
        *,
        is_police: bool,
        now: float,
    ) -> None:
        bot_role = "police" if is_police else "thief"
        bot_lock_until = room.police_miss_lock_until if is_police else room.thief_miss_lock_until
        if now < bot_lock_until:
            return

        expected_hits = bot.skill_cps * self.tick_interval_sec
        base_hits = int(expected_hits)
        if self._bot_rng.random() < (expected_hits - base_hits):
            base_hits += 1
        if base_hits <= 0:
            return

        effective_hits = 0
        for _ in range(base_hits):
            if self._bot_rng.random() >= bot.typo_rate:
                self._clear_miss_streak(room, bot_role)
                effective_hits += 1
            else:
                self._register_miss(room, bot_role, now)
                cur_lock = room.police_miss_lock_until if is_police else room.thief_miss_lock_until
                if cur_lock > now:
                    break
        if effective_hits <= 0:
            return

        base_step = 0.52 * effective_hits * self._speed_multiplier(sess)
        step = self._apply_debuff_and_fever(room, is_police=is_police, base_step=base_step, now=now)

        self.boss_damage += effective_hits
        key_char = self._bot_rng.choice("asdfghjklqwertuiop")
        if is_police:
            room.police_last_key = key_char
            room.police_hits += effective_hits
            room.police_charge = min(CHARGE_THRESHOLD, room.police_charge + effective_hits)
            room.police_pos = min(room.track_length, room.police_pos + step)
            if (room.police_hits % 5) == 0:
                room.police_words += 1
        else:
            room.thief_last_key = key_char
            room.thief_hits += effective_hits
            room.thief_charge = min(CHARGE_THRESHOLD, room.thief_charge + effective_hits)
            room.thief_pos = min(room.track_length, room.thief_pos + step)
            if (room.thief_hits % 5) == 0:
                room.thief_words += 1

        last_cast_at = room.police_last_cast_at if is_police else room.thief_last_cast_at
        if (
            sess.active_card
            and sess.active_stock > 0
            and (now - room.started_at) >= 5.0
            and (now - last_cast_at) >= BOT_CAST_COOLDOWN_SEC
            and self._bot_rng.random() < 0.08
        ):
            cid = sess.active_card
            self._consume_active_stock(sess)
            if is_police:
                room.police_last_cast_at = now
                room.police_charge = 0
            else:
                room.thief_last_cast_at = now
                room.thief_charge = 0
            self._apply_active_card(
                room,
                caster_session=sess,
                is_police=is_police,
                card_id=cid,
                now=now,
            )
            if cid in ("ai_instant_word", "shared_fever"):
                self._check_room_win_after_move(room, now)

    async def _tick_once(self) -> None:
        t0 = time.perf_counter()
        now = time.monotonic()
        if self._last_tick_at is not None:
            actual_dt_ms = (now - self._last_tick_at) * 1000.0
            drift_ms = max(0.0, actual_dt_ms - (self.tick_interval_sec * 1000.0))
            self._tick_drifts_ms.append(drift_ms)
        self._last_tick_at = now
        self._tick_count += 1

        self._tick_bots_lifecycle(now)
        self._try_matchmaking(now)
        if (now - self._last_warmup_tick_at) >= 1.0:
            self._last_warmup_tick_at = now
            self._update_warmup_lifecycle(now)
        self._maybe_fire_warmup_egg_bounty(now)
        if (now - self._last_prune_at) >= PRUNE_INTERVAL_SEC:
            self._last_prune_at = now
            self._prune_offline_players(now)
        self.peak_online = max(self.peak_online, self._online_count())

        finished_ids: list[str] = []
        tick_scale = self.tick_interval_sec / 0.2
        for room_id, room in list(self.rooms.items()):
            elapsed = now - room.started_at
            room.fever_tick_police_m = 0.0
            room.fever_tick_thief_m = 0.0

            # Expire debuffs
            if room.police_debuff and now >= room.police_debuff.get("until", 0.0):
                room.police_debuff = None
            if room.thief_debuff and now >= room.thief_debuff.get("until", 0.0):
                room.thief_debuff = None

            p_sess = None if room.police_is_ghost else self.players.get(room.police_id)
            t_sess = None if room.thief_is_ghost else self.players.get(room.thief_id)

            if p_sess and p_sess.is_bot and room.police_id in self.bots:
                self._advance_bot_in_room(room, p_sess, self.bots[room.police_id], is_police=True, now=now)
                if room.finished or room_id not in self.rooms:
                    continue
            elif room.police_is_ghost or (
                p_sess and p_sess.disconnected_at and (now - p_sess.disconnected_at) >= 6.0
            ):
                p_step = self._apply_debuff_and_fever(room, is_police=True, base_step=0.58 * tick_scale, now=now)
                room.police_pos = min(room.track_length, room.police_pos + p_step)

            if t_sess and t_sess.is_bot and room.thief_id in self.bots:
                self._advance_bot_in_room(room, t_sess, self.bots[room.thief_id], is_police=False, now=now)
                if room.finished or room_id not in self.rooms:
                    continue
            elif room.thief_is_ghost or (
                t_sess and t_sess.disconnected_at and (now - t_sess.disconnected_at) >= 6.0
            ):
                t_step = self._apply_debuff_and_fever(room, is_police=False, base_step=0.55 * tick_scale, now=now)
                room.thief_pos = min(room.track_length, room.thief_pos + t_step)

            if room.police_pos >= room.thief_pos:
                room.police_pos = min(room.police_pos, room.thief_pos)
                self._finish_room(room, "police", "caught", now)
                finished_ids.append(room_id)
                continue
            if room.thief_pos >= room.track_length:
                room.thief_pos = room.track_length
                self._finish_room(room, "thief", "finish_line", now)
                finished_ids.append(room_id)
                continue
            if elapsed >= room.duration_sec:
                self._finish_room(room, "thief", "timeout", now)
                finished_ids.append(room_id)
                continue

            tick_frame = _pack_frame(self._build_room_tick_payload(room, now))
            if p_sess is not None:
                self._enqueue(p_sess, tick_frame, droppable=True)
            if t_sess is not None:
                self._enqueue(t_sess, tick_frame, droppable=True)
            for spec_id in list(room.spectators):
                spec_sess = self.players.get(spec_id)
                if spec_sess is not None:
                    self._enqueue(spec_sess, tick_frame, droppable=True)

        for rid in finished_ids:
            self.rooms.pop(rid, None)

        # 1 Hz lobby snapshot to idle/matching players
        if (self._tick_count % 5) == 0 and self._connected_humans:
            self._broadcast_lobby_snapshot(mark_dirty=bool(self.rooms))

        # ~2.5 Hz panoramic snapshot to connected big screens
        if (self._tick_count % 2) == 0 and self.screens:
            screen_frame = _pack_frame(self._build_screen_snapshot_payload(now))
            for screen in list(self.screens.values()):
                self._enqueue(screen, screen_frame, droppable=True)

        dur_ms = (time.perf_counter() - t0) * 1000.0
        self._tick_durations_ms.append(dur_ms)

    async def _tick_loop(self) -> None:
        next_tick = time.monotonic() + self.tick_interval_sec
        try:
            while self._running:
                try:
                    await self._tick_once()
                except Exception:
                    logger.exception("arena tick loop error")
                now = time.monotonic()
                if now >= next_tick:
                    if (now - next_tick) > self.tick_interval_sec:
                        next_tick = now + self.tick_interval_sec
                    else:
                        next_tick += self.tick_interval_sec
                delay = max(0.005, next_tick - now)
                await asyncio.sleep(delay)
        except asyncio.CancelledError:
            raise

    def _emit_incoming_challenge(self, target: PlayerSession, now: float | None = None) -> None:
        cid = target.queued_challenger_id
        if not cid:
            return
        target.queued_challenger_id = None
        challenger = self.players.get(cid)
        if challenger is None or challenger.ws is None:
            return
        ts = now if now is not None else time.monotonic()
        if not self._register_pending_challenge(target.player_id, challenger.player_id, ts):
            return
        c_rank, _ = self._player_rank(challenger.player_id)
        payload = _json_dumps(
            {
                "type": "incoming_challenge",
                "challenger_id": challenger.player_id,
                "challenger_name": challenger.nickname,
                "challenger_rank": c_rank,
                "challenger_win_streak": challenger.win_streak,
                "timeout_sec": 5,
            }
        )
        self._enqueue(target, payload, droppable=False)

    async def handle_message(
        self,
        conn_player_id: str,
        raw_text: str,
        *,
        raw_bytes: int | None = None,
    ) -> str:
        self.messages_in += 1
        self.bytes_in += raw_bytes if raw_bytes is not None else _utf8_len(raw_text)
        try:
            msg = _json_loads(raw_text)
        except (json.JSONDecodeError, ValueError):
            return conn_player_id
        if not isinstance(msg, dict):
            return conn_player_id

        mtype = str(msg.get("type", ""))
        now = time.monotonic()
        session = self.players.get(conn_player_id)
        if session is not None:
            session.last_seen_at = now
            if mtype not in ("input", "ping") and not self._consume_ctrl_token(session, now):
                return conn_player_id

        if mtype == "join":
            raw_requested_pid = msg.get("player_id", "")
            requested_pid = ("" if raw_requested_pid is None else str(raw_requested_pid)).strip() or conn_player_id
            raw_nick_val = msg.get("nickname", "")
            clean_nick = sanitize_text("" if raw_nick_val is None else str(raw_nick_val), 16)
            role_pref = str(msg.get("role_pref", "auto"))
            if role_pref not in ("auto", "police", "thief"):
                role_pref = "auto"

            join_guard_error: tuple[str, str] | None = None
            if requested_pid != conn_player_id and (
                not PLAYER_ID_RE.match(requested_pid)
                or requested_pid.startswith(RESERVED_PID_PREFIXES)
            ):
                join_guard_error = ("invalid_player_id", "该玩家编号不可使用")
                requested_pid = conn_player_id

            existing = self.players.get(requested_pid)
            if existing is not None and requested_pid != conn_player_id:
                if existing.is_bot:
                    # Never allow a human connection to hijack or impersonate a bot session
                    join_guard_error = ("invalid_player_id", "该玩家编号不可使用")
                    if session is None:
                        session = PlayerSession(player_id=conn_player_id)
                        self._set_player_invite_code(session, self._allocate_invite_code())
                        self.players[conn_player_id] = session
                else:
                    provided = str(msg.get("session_token", "")).strip()
                    if not provided or not secrets.compare_digest(provided, existing.session_token):
                        join_guard_error = ("session_token_mismatch", "会话凭证不匹配，已分配新连接")
                        if session is None:
                            session = PlayerSession(player_id=conn_player_id)
                            self._set_player_invite_code(session, self._allocate_invite_code())
                            self.players[conn_player_id] = session
                    else:
                        # Rebind socket to persistent player_id (mid-match reconnect recovery)
                        old_conn = self.players.pop(conn_player_id, None)
                        self._unindex_player(conn_player_id, old_conn)
                        old_ws = existing.ws
                        if old_conn is not None:
                            new_ws = old_conn.ws
                            if old_conn.writer_task and not old_conn.writer_task.done():
                                old_conn.writer_task.cancel()
                            old_conn.writer_task = None
                            old_conn.ws = None
                            existing.ws = new_ws
                            if new_ws is not None and not existing.is_bot:
                                self._connected_humans.add(existing.player_id)
                            self._start_writer(existing)
                            if old_ws is not None and old_ws is not new_ws:
                                try:
                                    await asyncio.wait_for(old_ws.close(), timeout=1.0)
                                except Exception:
                                    pass
                        session = existing
                        conn_player_id = requested_pid
            elif requested_pid != conn_player_id and session is not None:
                # Migrate newly opened conn_* session onto client's persistent player_id
                self.players.pop(conn_player_id, None)
                self._connected_humans.discard(conn_player_id)
                old_code = session.invite_code
                session.player_id = requested_pid
                self.players[requested_pid] = session
                if old_code:
                    self._player_by_invite_code[old_code] = requested_pid
                if session.ws is not None and not session.is_bot:
                    self._connected_humans.add(requested_pid)
                conn_player_id = requested_pid
            elif session is None:
                session = PlayerSession(player_id=requested_pid)
                self._set_player_invite_code(session, self._allocate_invite_code())
                self.players[requested_pid] = session
                conn_player_id = requested_pid

            if not session.invite_code:
                self._set_player_invite_code(session, self._allocate_invite_code())
            else:
                self._player_by_invite_code[session.invite_code] = session.player_id
            if session.ws is not None and not session.is_bot:
                self._connected_humans.add(session.player_id)

            nickname_blocked = False
            nickname_adjusted = False
            if clean_nick:
                allowed_nick, _nick_cat = self.moderator.check_text(clean_nick, scope="nickname")
                if allowed_nick:
                    if session.nickname == clean_nick:
                        nickname_adjusted = False
                    else:
                        human_nicks = {
                            other.nickname
                            for other in self.players.values()
                            if not other.is_bot and other.player_id != session.player_id and other.nickname
                        }
                        candidate = clean_nick
                        if candidate in human_nicks:
                            suffix_num = 2
                            while True:
                                suffix = f"#{suffix_num}"
                                cand = f"{clean_nick[:16 - len(suffix)]}{suffix}"
                                if cand not in human_nicks:
                                    candidate = cand
                                    nickname_adjusted = True
                                    break
                                suffix_num += 1
                        colliding_bots = [
                            other.player_id
                            for other in list(self.players.values())
                            if other.is_bot and other.player_id != session.player_id and other.nickname == candidate
                        ]
                        for bid in colliding_bots:
                            self._evict_bot_for_name_collision(bid, now=now)
                        session.nickname = candidate
                else:
                    nickname_blocked = True
                    if not session.nickname:
                        session.nickname = f"厚德选手_{session.player_id[-4:]}"
            session.role_pref = role_pref
            session.disconnected_at = None
            session.last_seen_at = now
            if session.active_card is not None and session.active_stock <= 0:
                session.active_card = None
                session.active_stock = 0

            in_room = bool(session.room_id and session.room_id in self.rooms)
            if in_room:
                session.status = "playing"
            elif session.status not in ("matching", "spectating", "drafting"):
                session.status = "idle"
            if not session.is_bot and session.nickname:
                if self.warmup_armed and not self.warmup_triggered:
                    self._trigger_warmup(now)
                elif self.warmup_triggered:
                    self._update_warmup_lifecycle(now)
            self._mark_leaderboard_dirty()

            rank_idx, _ = self._player_rank(session.player_id)
            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "joined",
                        "player_id": session.player_id,
                        "invite_code": session.invite_code,
                        "session_token": session.session_token,
                        "nickname": session.nickname,
                        "nickname_adjusted": nickname_adjusted,
                        "role_pref": session.role_pref,
                        "score": session.score,
                        "coins": session.coins,
                        "bounty_coins": session.bounty_coins,
                        "next_match_buffs": list(session.next_match_buffs),
                        "wins": session.wins,
                        "losses": session.losses,
                        "win_streak": session.win_streak,
                        "lose_streak": session.lose_streak,
                        "rank": rank_idx if session.nickname else 0,
                        "passives": dict(session.passives),
                        "active_card": session.active_card,
                        "active_stock": session.active_stock,
                        "starter_draft_claimed": session.starter_draft_claimed,
                        "in_room": in_room,
                    }
                ),
                droppable=False,
            )

            if join_guard_error is not None:
                err_code, err_msg = join_guard_error
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": err_code,
                            "message": err_msg,
                        }
                    ),
                    droppable=False,
                )

            if nickname_blocked:
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "nickname_blocked",
                            "message": "昵称包含不适宜内容，请更换后重试",
                            "nickname": session.nickname,
                        }
                    ),
                    droppable=False,
                )

            if in_room:
                room = self.rooms[session.room_id]
                role = "police" if room.police_id == session.player_id else "thief"
                lock_until = room.police_miss_lock_until if role == "police" else room.thief_miss_lock_until
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "room_sync",
                            "room_id": room.room_id,
                            "role": role,
                            "police_name": room.police_name,
                            "thief_name": room.thief_name,
                            "duration_sec": room.duration_sec,
                            "track_length": room.track_length,
                            "police_pos": round(room.police_pos, 2),
                            "thief_pos": round(room.thief_pos, 2),
                            "police_hits": room.police_hits,
                            "thief_hits": room.thief_hits,
                            "police_words": room.police_words,
                            "thief_words": room.thief_words,
                            "police_debuff": (
                                room.police_debuff["id"]
                                if room.police_debuff and now < float(room.police_debuff.get("until", 0.0))
                                else None
                            ),
                            "thief_debuff": (
                                room.thief_debuff["id"]
                                if room.thief_debuff and now < float(room.thief_debuff.get("until", 0.0))
                                else None
                            ),
                            "shared_fever": round(max(0.0, room.shared_fever_until - now), 2),
                            "police_shield": room.police_shield,
                            "thief_shield": room.thief_shield,
                            "miss_lock_sec": round(max(0.0, lock_until - now), 3),
                            "opponent_is_ghost": room.thief_is_ghost if role == "police" else room.police_is_ghost,
                            "server_ts": round(now, 4),
                            "remain_sec": round(max(0.0, room.duration_sec - (now - room.started_at)), 2),
                            "passives": dict(session.passives),
                            "active_card": session.active_card,
                            "active_stock": session.active_stock,
                            "charge": room.police_charge if role == "police" else room.thief_charge,
                        }
                    ),
                    droppable=False,
                )
            else:
                self._enqueue(session, self._build_lobby_snapshot_frame(), droppable=True)

            self.peak_online = max(self.peak_online, self._online_count())
            return conn_player_id

        if session is None:
            return conn_player_id

        if mtype == "ping":
            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "pong",
                        "client_ts": msg.get("client_ts"),
                        "server_ts": round(now, 4),
                    }
                ),
                droppable=False,
            )
            return conn_player_id

        if mtype == "queue":
            if session.status in ("playing", "matching"):
                return conn_player_id
            self._leave_spectate(session)
            pref = str(msg.get("role_pref", session.role_pref))
            if pref in ("auto", "police", "thief"):
                session.role_pref = pref
            session.status = "matching"
            session.queued_at = now
            if session.player_id not in self.match_queue:
                self.match_queue.append(session.player_id)
            self._mark_leaderboard_dirty()
            self._try_matchmaking(now)
            return conn_player_id

        if mtype == "cancel_queue":
            if session.player_id in self.match_queue:
                self.match_queue.remove(session.player_id)
            if session.status == "matching":
                session.status = "idle"
                self._mark_leaderboard_dirty()
                self._enqueue(session, self._build_lobby_snapshot_frame(), droppable=True)
            return conn_player_id

        if mtype == "reset_deck":
            session.passives.clear()
            session.speed_mul = 1.0
            session.active_card = None
            session.active_stock = 0
            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "deck_sync",
                        "passives": {},
                        "active_card": None,
                        "active_stock": 0,
                    }
                ),
                droppable=False,
            )
            return conn_player_id

        if mtype == "quit_match":
            if session.player_id in self.match_queue:
                self.match_queue.remove(session.player_id)
            self._leave_spectate(session)
            if session.room_id and session.room_id in self.rooms:
                rid = session.room_id
                room = self.rooms[rid]
                winner_role = "thief" if room.police_id == session.player_id else "police"
                self._finish_room(room, winner_role, "forfeit", now, forfeiter_id=session.player_id)
                self.rooms.pop(rid, None)
            session.pending_draft = None
            session.draft_deadline = 0.0
            session.status = "idle"
            self._mark_leaderboard_dirty()
            self._enqueue(session, self._build_lobby_snapshot_frame(), droppable=True)
            return conn_player_id

        if mtype == "claim_starter_draft":
            if session.starter_draft_claimed:
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "starter_already_claimed",
                            "message": "新手见面礼已领取",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            if (
                session.status != "idle"
                or session.room_id is not None
                or bool(session.pending_draft)
                or len(session.passives) > 0
                or session.active_card is not None
            ):
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "invalid_state",
                            "message": "当前状态无法领取新手见面礼",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            options = roll_draft(
                cards=self.cards,
                drop_rates=self.drop_rates,
                pool_name="starter",
                passives=session.passives,
                rng=self._rng,
            )
            session.starter_draft_claimed = True
            session.status = "drafting"
            session.pending_draft = options
            session.draft_deadline = now + 20.0
            self._mark_leaderboard_dirty()
            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "starter_draft_ready",
                        "draft_options": options,
                        "draft_sec": 20,
                    }
                ),
                droppable=False,
            )
            return conn_player_id

        if mtype == "challenge":
            raw_code = msg.get("target_code", "")
            target_code = ("" if raw_code is None else str(raw_code)).strip().lstrip("#").strip()
            target_id = ("" if msg.get("target_id", "") is None else str(msg.get("target_id", ""))).strip()
            if not session.nickname or session.status == "playing":
                self._enqueue(
                    session,
                    _json_dumps({"type": "challenge_error", "message": "请先输入昵称后再约战"}),
                    droppable=False,
                )
                return conn_player_id
            target: PlayerSession | None = None
            if target_code:
                mapped_pid = self._player_by_invite_code.get(target_code)
                target = self.players.get(mapped_pid) if mapped_pid else None
            else:
                if target_id == session.player_id:
                    self._enqueue(
                        session,
                        _json_dumps(
                            {
                                "type": "error",
                                "code": "cannot_challenge_self",
                                "message": "不能向自己发起约战",
                            }
                        ),
                        droppable=False,
                    )
                    return conn_player_id
                target = self.players.get(target_id)
            if target is None or not self._is_session_active(target):
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "target_not_found",
                            "message": "未找到该编号玩家或对方已离线",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            if target.player_id == session.player_id:
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "cannot_challenge_self",
                            "message": "不能向自己发起约战",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            target_bot = self.bots.get(target.player_id) if target.is_bot else None
            if target.status not in ("idle", "matching") or (target_bot is not None and target_bot.warmup_retiring):
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "target_busy",
                            "message": "对方正在对局中，可从榜单观战排队",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            if target.is_bot and target.bot_enabled and target.status in ("idle", "matching"):
                if session.player_id in self.match_queue:
                    self.match_queue.remove(session.player_id)
                if target.player_id in self.match_queue:
                    self.match_queue.remove(target.player_id)
                police_s, thief_s = self._assign_pair_roles(session, target)
                self._start_room(police_s, thief_s, now=now)
                return conn_player_id
            if target.ws is not None and target.status in ("idle", "matching"):
                pair_key = (session.player_id, target.player_id)
                last_pair_at = self._challenge_pair_last_at.get(pair_key, -100.0)
                if (now - last_pair_at) < CHALLENGE_PAIR_COOLDOWN_SEC:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "challenge_error", "message": "约战过于频繁，请稍后再试"}),
                        droppable=False,
                    )
                    return conn_player_id
                if not self._register_pending_challenge(target.player_id, session.player_id, now):
                    self._enqueue(
                        session,
                        _json_dumps({"type": "challenge_error", "message": "对方待处理约战已满，请稍后再试"}),
                        droppable=False,
                    )
                    return conn_player_id
                self._challenge_pair_last_at[pair_key] = now
                c_rank, _ = self._player_rank(session.player_id)
                self._enqueue(
                    target,
                    _json_dumps(
                        {
                            "type": "incoming_challenge",
                            "challenger_id": session.player_id,
                            "challenger_name": session.nickname,
                            "challenger_rank": c_rank,
                            "challenger_win_streak": session.win_streak,
                            "timeout_sec": 5,
                        }
                    ),
                    droppable=False,
                )
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "challenge_sent",
                            "target_id": target.player_id,
                            "target_name": target.nickname,
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "error",
                        "code": "target_busy",
                        "message": "对方正在对局中，可从榜单观战排队",
                    }
                ),
                droppable=False,
            )
            return conn_player_id

        if mtype == "accept_challenge":
            cid = str(msg.get("challenger_id", "")).strip()
            pending = self.pending_challenges.get(session.player_id)
            expires_at = pending.pop(cid, None) if pending is not None else None
            if pending is not None and not pending:
                self.pending_challenges.pop(session.player_id, None)
            challenger = self.players.get(cid)
            if (
                expires_at is not None
                and now <= expires_at
                and challenger is not None
                and self._is_session_active(challenger)
                and self._is_session_active(session)
                and session.status in ("idle", "matching")
                and challenger.status in ("idle", "matching")
            ):
                if session.player_id in self.match_queue:
                    self.match_queue.remove(session.player_id)
                if challenger.player_id in self.match_queue:
                    self.match_queue.remove(challenger.player_id)
                self._challenge_pair_last_at.pop((cid, session.player_id), None)
                police_s, thief_s = self._assign_pair_roles(session, challenger)
                self._start_room(police_s, thief_s, now=now)
            else:
                self._enqueue(
                    session,
                    _json_dumps({"type": "challenge_error", "message": "挑战已失效或对方已进入其他对局"}),
                    droppable=False,
                )
            return conn_player_id

        if mtype == "decline_challenge":
            cid = str(msg.get("challenger_id", "")).strip()
            pending = self.pending_challenges.get(session.player_id)
            expires_at = pending.pop(cid, None) if pending is not None else None
            if pending is not None and not pending:
                self.pending_challenges.pop(session.player_id, None)
            if expires_at is not None and now <= expires_at:
                challenger = self.players.get(cid)
                if challenger is not None and challenger.ws is not None:
                    self._enqueue(
                        challenger,
                        _json_dumps({"type": "challenge_declined", "by": session.nickname or "对手"}),
                        droppable=False,
                    )
            return conn_player_id

        if mtype == "input":
            if not session.room_id or session.room_id not in self.rooms:
                return conn_player_id
            room = self.rooms[session.room_id]
            if session.player_id not in (room.police_id, room.thief_id):
                return conn_player_id
            if session.input_token_ts <= 0.0:
                session.input_token_ts = now
                session.input_tokens = INPUT_BUCKET_CAPACITY
            else:
                dt = max(0.0, now - session.input_token_ts)
                session.input_token_ts = now
                session.input_tokens = min(
                    INPUT_BUCKET_CAPACITY,
                    session.input_tokens + dt * INPUT_BUCKET_REFILL_PER_SEC,
                )
            if session.input_tokens < 1.0:
                return conn_player_id
            session.input_tokens -= 1.0

            key = str(msg.get("key", ""))[:1].lower()
            hit = bool(msg.get("hit", True))
            word_done = bool(msg.get("word_done", False))
            is_police = (room.police_id == session.player_id)
            role = "police" if is_police else "thief"
            seq = msg.get("seq")
            client_ts = msg.get("client_ts")
            lock_until = room.police_miss_lock_until if is_police else room.thief_miss_lock_until

            if now < lock_until:
                if seq is not None or client_ts is not None:
                    streak = room.police_miss_streak if is_police else room.thief_miss_streak
                    self._enqueue(
                        session,
                        _json_dumps(
                            {
                                "type": "ack",
                                "seq": seq,
                                "client_ts": client_ts,
                                "police_pos": round(room.police_pos, 2),
                                "thief_pos": round(room.thief_pos, 2),
                                "police_hits": room.police_hits,
                                "thief_hits": room.thief_hits,
                                "charge": room.police_charge if is_police else room.thief_charge,
                                "miss_locked": True,
                                "miss_lock_remain": round(lock_until - now, 3),
                                "miss_streak": streak,
                            }
                        ),
                        droppable=True,
                    )
                return conn_player_id

            if is_police:
                room.police_last_key = key
            else:
                room.thief_last_key = key

            if hit:
                self._clear_miss_streak(room, role)
                self.boss_damage += 1
                base_step = 0.52 * self._speed_multiplier(session)
                if word_done:
                    base_step += 0.48
                step = self._apply_debuff_and_fever(room, is_police=is_police, base_step=base_step, now=now)

                if is_police:
                    room.police_hits += 1
                    room.police_charge = min(CHARGE_THRESHOLD, room.police_charge + 1)
                    if word_done:
                        room.police_words += 1
                    room.police_pos = min(room.track_length, room.police_pos + step)
                else:
                    room.thief_hits += 1
                    room.thief_charge = min(CHARGE_THRESHOLD, room.thief_charge + 1)
                    if word_done:
                        room.thief_words += 1
                    room.thief_pos = min(room.track_length, room.thief_pos + step)

                if room.police_pos >= room.thief_pos:
                    room.police_pos = min(room.police_pos, room.thief_pos)
                    self._finish_room(room, "police", "caught", now)
                    self.rooms.pop(room.room_id, None)
                    return conn_player_id
                if room.thief_pos >= room.track_length:
                    room.thief_pos = room.track_length
                    self._finish_room(room, "thief", "finish_line", now)
                    self.rooms.pop(room.room_id, None)
                    return conn_player_id

                if word_done:
                    word_frame = _pack_frame(
                        {
                            "type": "word_event",
                            "room_id": room.room_id,
                            "by": role,
                            "police_pos": round(room.police_pos, 2),
                            "thief_pos": round(room.thief_pos, 2),
                            "police_hits": room.police_hits,
                            "thief_hits": room.thief_hits,
                        }
                    )
                    for target_id in (room.police_id, room.thief_id, *room.spectators):
                        t_sess = self.players.get(target_id)
                        if t_sess is not None:
                            self._enqueue(t_sess, word_frame, droppable=True)

                if seq is not None or client_ts is not None:
                    self._enqueue(
                        session,
                        _json_dumps(
                            {
                                "type": "ack",
                                "seq": seq,
                                "client_ts": client_ts,
                                "police_pos": round(room.police_pos, 2),
                                "thief_pos": round(room.thief_pos, 2),
                                "police_hits": room.police_hits,
                                "thief_hits": room.thief_hits,
                                "charge": room.police_charge if is_police else room.thief_charge,
                            }
                        ),
                        droppable=True,
                    )
            else:
                streak, lock_sec = self._register_miss(room, role, now)
                if seq is not None or client_ts is not None:
                    self._enqueue(
                        session,
                        _json_dumps(
                            {
                                "type": "ack",
                                "seq": seq,
                                "client_ts": client_ts,
                                "police_pos": round(room.police_pos, 2),
                                "thief_pos": round(room.thief_pos, 2),
                                "police_hits": room.police_hits,
                                "thief_hits": room.thief_hits,
                                "charge": room.police_charge if is_police else room.thief_charge,
                                "miss_lock_sec": lock_sec,
                                "miss_streak": streak,
                            }
                        ),
                        droppable=True,
                    )
            return conn_player_id

        if mtype == "cast_active":
            if not session.room_id or session.room_id not in self.rooms:
                return conn_player_id
            room = self.rooms[session.room_id]
            is_police = (room.police_id == session.player_id)
            last_cast_at = room.police_last_cast_at if is_police else room.thief_last_cast_at
            cur_charge = room.police_charge if is_police else room.thief_charge
            if (
                not session.active_card
                or session.active_stock <= 0
                or (now - last_cast_at) < ACTIVE_CAST_COOLDOWN_SEC
            ):
                if session.active_stock <= 0:
                    session.active_card = None
                    session.active_stock = 0
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "deck_sync",
                            "passives": dict(session.passives),
                            "active_card": session.active_card,
                            "active_stock": session.active_stock,
                            "charge": cur_charge,
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            if cur_charge < CHARGE_THRESHOLD:
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "charge_not_ready",
                            "message": f"连击充能不足（{cur_charge}/{CHARGE_THRESHOLD}）",
                            "charge": cur_charge,
                            "charge_threshold": CHARGE_THRESHOLD,
                            "active_card": session.active_card,
                            "active_stock": session.active_stock,
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            card_id = session.active_card
            self._consume_active_stock(session)
            if is_police:
                room.police_last_cast_at = now
                room.police_charge = 0
            else:
                room.thief_last_cast_at = now
                room.thief_charge = 0
            self._apply_active_card(
                room,
                caster_session=session,
                is_police=is_police,
                card_id=card_id,
                now=now,
            )
            if card_id in ("ai_instant_word", "shared_fever"):
                self._check_room_win_after_move(room, now)
            return conn_player_id

        if mtype == "spectate":
            rid = str(msg.get("room_id", ""))
            room = self.rooms.get(rid)
            if room is not None and session.status != "playing":
                if session.spectate_room_id != rid:
                    self._leave_spectate(session)
                room.spectators.add(session.player_id)
                session.spectate_room_id = rid
                session.status = "spectating"
                self._mark_leaderboard_dirty()
                p_sess = self.players.get(room.police_id)
                t_sess = self.players.get(room.thief_id)
                p_rank, _ = self._player_rank(room.police_id)
                t_rank, _ = self._player_rank(room.thief_id)
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "spectate_joined",
                            "room_id": room.room_id,
                            "police_name": room.police_name,
                            "thief_name": room.thief_name,
                            "police_rank": p_rank,
                            "thief_rank": t_rank,
                            "police_streak": p_sess.win_streak if p_sess else 0,
                            "thief_streak": t_sess.win_streak if t_sess else 0,
                            "queued_challengers": len(room.challenger_queue),
                            "track_length": room.track_length,
                        }
                    ),
                    droppable=False,
                )
                self._enqueue(session, self._build_room_tick_json(room, now), droppable=False)
            return conn_player_id

        if mtype == "leave_spectate":
            self._leave_spectate(session)
            if session.status == "spectating":
                session.status = "idle"
                self._mark_leaderboard_dirty()
                self._enqueue(session, self._build_lobby_snapshot_frame(), droppable=True)
            return conn_player_id

        if mtype == "queue_challenge":
            rid = str(msg.get("room_id") or session.spectate_room_id or "")
            room = self.rooms.get(rid)
            if (
                room is None
                or session.status == "playing"
                or not session.nickname
                or session.player_id in (room.police_id, room.thief_id)
            ):
                self._enqueue(
                    session,
                    _json_dumps({"type": "challenge_error", "message": "当前无法加入踢馆队列"}),
                    droppable=False,
                )
                return conn_player_id
            if session.player_id not in room.challenger_queue:
                if len(room.challenger_queue) >= MAX_CHALLENGER_QUEUE_PER_ROOM:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "challenge_error", "message": "该房间踢馆队列已满"}),
                        droppable=False,
                    )
                    return conn_player_id
                for other_room in self.rooms.values():
                    if other_room.room_id != rid and session.player_id in other_room.challenger_queue:
                        other_room.challenger_queue.remove(session.player_id)
                        self._lobby_snapshot_dirty = True
                room.challenger_queue.append(session.player_id)
                self._lobby_snapshot_dirty = True
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "challenge_queued",
                            "room_id": rid,
                            "position": len(room.challenger_queue),
                        }
                    ),
                    droppable=False,
                )
            return conn_player_id

        if mtype == "cancel_queue_challenge":
            rid = str(msg.get("room_id") or session.spectate_room_id or "")
            room = self.rooms.get(rid)
            if room is not None and session.player_id in room.challenger_queue:
                room.challenger_queue.remove(session.player_id)
                self._lobby_snapshot_dirty = True
            self._enqueue(
                session,
                _json_dumps({"type": "challenge_queue_cancelled", "room_id": rid}),
                droppable=False,
            )
            return conn_player_id

        if mtype == "draft_pick":
            pending = session.pending_draft
            card_id = str(msg.get("card_id", "skip"))
            valid_ids = {str(opt.get("id", "")) for opt in (pending or []) if isinstance(opt, dict)}
            if (
                session.status != "drafting"
                or not pending
                or (card_id != "skip" and card_id not in valid_ids)
            ):
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "invalid_draft",
                            "message": "当前无可选择的卡牌",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            replace_id = msg.get("replace_id")
            active_mode = str(msg.get("active_mode", "auto")).strip()
            if active_mode not in ("auto", "merge", "replace"):
                active_mode = "auto"
            ok, err_code = self._apply_draft_pick(
                session,
                card_id,
                replace_id=str(replace_id) if replace_id else None,
                active_mode=active_mode,
            )
            if not ok and err_code == "err_full":
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "error",
                            "code": "active_stock_full",
                            "message": f"当前主动卡库存已满（上限 {MAX_ACTIVE_STOCK} 个），请选择替换或跳过",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id
            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "draft_confirmed",
                        "passives": session.passives,
                        "active_card": session.active_card,
                        "active_stock": session.active_stock,
                        "score": session.score,
                        "coins": session.coins,
                        "bounty_coins": session.bounty_coins,
                        "next_match_buffs": list(session.next_match_buffs),
                    }
                ),
                droppable=False,
            )
            self._enqueue(session, self._build_lobby_snapshot_frame(), droppable=True)
            self._emit_incoming_challenge(session, now=now)
            return conn_player_id

        if mtype == "shop_buy":
            item_id = str(msg.get("item_id", "")).strip()
            item = SHOP_BY_ID.get(item_id)
            if item is None:
                self._enqueue(
                    session,
                    _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "message": "商品不存在"}),
                    droppable=False,
                )
                return conn_player_id

            cost = int(item["cost"])
            if session.coins < cost:
                self._enqueue(
                    session,
                    _json_dumps(
                        {
                            "type": "shop_result",
                            "ok": False,
                            "item_id": item_id,
                            "coins": session.coins,
                            "message": f"金币不足（需要 {cost}，当前 {session.coins}）",
                        }
                    ),
                    droppable=False,
                )
                return conn_player_id

            cat = item["category"]
            result_msg = ""
            pending_broadcast: tuple[str, str, str, dict[str, Any] | None, bool] | None = None

            if item_id == "megaphone":
                if not session.nickname:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": "请先设置昵称后再使用全服大喇叭"}),
                        droppable=False,
                    )
                    return conn_player_id
                if self.megaphone_muted:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": "当前全服大喇叭已被管理员禁言"}),
                        droppable=False,
                    )
                    return conn_player_id
                raw_mega = msg.get("text", "")
                clean_text = sanitize_text("" if raw_mega is None else str(raw_mega), 36)
                if not clean_text:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": "请输入大喇叭喊话内容"}),
                        droppable=False,
                    )
                    return conn_player_id
                allowed_mega, _mega_cat = self.moderator.check_text(clean_text, scope="global")
                if not allowed_mega:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": "广播内容包含不适宜词汇，未扣金币"}),
                        droppable=False,
                    )
                    return conn_player_id
                if self.megaphone_cooldown_sec > 0 and (now - session.last_megaphone_at) < self.megaphone_cooldown_sec:
                    remain = max(0.1, round(self.megaphone_cooldown_sec - (now - session.last_megaphone_at), 1))
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": f"大喇叭冷却中，{remain:g}秒后再发"}),
                        droppable=False,
                    )
                    return conn_player_id
                session.coins -= cost
                session.last_megaphone_at = now
                sender_name = session.nickname or "匿名同学"
                pending_broadcast = ("megaphone", sender_name, clean_text, None, False)
                result_msg = "全服大喇叭已发射!"

            elif item_id == "place_bounty":
                target_id = str(msg.get("target_id", "")).strip()
                target = self.players.get(target_id)
                if target is None or not target.nickname or target_id == session.player_id:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": "请选择一位榜单上的其他对手"}),
                        droppable=False,
                    )
                    return conn_player_id
                reward = int(item.get("reward", 40))
                session.coins -= cost
                target.bounty_coins += reward
                sender_name = session.nickname or "匿名同学"
                pending_broadcast = (
                    "bounty",
                    sender_name,
                    f"{sender_name} 悬赏 +{reward} 金币通缉 {target.nickname}（当前赏金 {target.bounty_coins}）",
                    {"target_id": target_id, "bounty_coins": target.bounty_coins},
                    True,
                )
                result_msg = f"已为 {target.nickname} 挂上 +{reward} 金币悬赏!"

            elif cat == "buff":
                buff_key = str(item["buff_key"])
                if buff_key in session.next_match_buffs:
                    self._enqueue(
                        session,
                        _json_dumps({"type": "shop_result", "ok": False, "item_id": item_id, "coins": session.coins, "message": f"[{item['name']}] 已在备战队列中"}),
                        droppable=False,
                    )
                    return conn_player_id
                session.coins -= cost
                session.next_match_buffs.append(buff_key)
                result_msg = f"已购入下局加成 [{item['name']}]"

            elif cat == "card":
                target_cid = str(item["card_id"])
                active_mode = str(msg.get("active_mode", "auto")).strip()
                if active_mode not in ("auto", "merge", "replace"):
                    active_mode = "auto"
                same_card = (session.active_card == target_cid and session.active_stock > 0)
                effective_mode = "merge" if (same_card or active_mode == "merge") else active_mode

                if effective_mode == "merge" and session.active_card and session.active_stock > 0:
                    if not same_card and self._card_tier_rank(target_cid) < self._card_tier_rank(session.active_card):
                        self._enqueue(
                            session,
                            _json_dumps(
                                {
                                    "type": "shop_result",
                                    "ok": False,
                                    "item_id": item_id,
                                    "coins": session.coins,
                                    "active_card": session.active_card,
                                    "active_stock": session.active_stock,
                                    "message": "低级主动卡不能叠加到高级卡，只能替换",
                                }
                            ),
                            droppable=False,
                        )
                        return conn_player_id
                    if session.active_stock >= MAX_ACTIVE_STOCK:
                        self._enqueue(
                            session,
                            _json_dumps(
                                {
                                    "type": "shop_result",
                                    "ok": False,
                                    "item_id": item_id,
                                    "coins": session.coins,
                                    "active_card": session.active_card,
                                    "active_stock": session.active_stock,
                                    "message": f"当前主动卡库存已满（上限 {MAX_ACTIVE_STOCK} 个）",
                                }
                            ),
                            droppable=False,
                        )
                        return conn_player_id

                session.coins -= cost
                _, new_stock, action = self._grant_active_card(session, target_cid, mode=effective_mode)
                cur_card_name = self.cards_by_id.get(session.active_card or "", {}).get("name", item["name"])
                if action == "stack_same":
                    result_msg = f"[{item['name']}] 囤货 +1（当前库存 x{new_stock}/{MAX_ACTIVE_STOCK}）"
                elif action == "merge_same_tier":
                    result_msg = f"[{item['name']}] 同级合并叠加至 [{cur_card_name}]（库存 x{new_stock}/{MAX_ACTIVE_STOCK}）"
                elif action == "merge_downgrade":
                    result_msg = f"[{item['name']}] 降级叠加至 [{cur_card_name}]（库存 x{new_stock}/{MAX_ACTIVE_STOCK}）"
                else:
                    result_msg = f"已直购并装备 [{item['name']}]（库存 x{new_stock}）"

            self._enqueue(
                session,
                _json_dumps(
                    {
                        "type": "shop_result",
                        "ok": True,
                        "item_id": item_id,
                        "coins": session.coins,
                        "bounty_coins": session.bounty_coins,
                        "active_card": session.active_card,
                        "active_stock": session.active_stock,
                        "next_match_buffs": list(session.next_match_buffs),
                        "message": result_msg,
                    }
                ),
                droppable=False,
            )
            if pending_broadcast is not None:
                kind, s_name, txt, extra, push_lobby = pending_broadcast
                self._broadcast_announcement(kind, s_name, txt, extra=extra)
                if push_lobby:
                    self._mark_leaderboard_dirty()
                    self._broadcast_lobby_snapshot()
            return conn_player_id

        return conn_player_id

    async def handle_player_ws(
        self,
        ws: WebSocket,
        *,
        max_frame_bytes: int = DEFAULT_MAX_WS_FRAME_BYTES,
    ) -> None:
        await self.ensure_started()
        if self._human_online_count() >= MAX_PLAYER_WS:
            await ws.accept()
            await self._safe_close_ws(ws, code=1013)
            return
        await ws.accept()
        conn_id = "conn_" + uuid.uuid4().hex[:10]
        session = PlayerSession(
            player_id=conn_id,
            invite_code="",
            ws=ws,
            last_seen_at=time.monotonic(),
        )
        self._set_player_invite_code(session, self._allocate_invite_code())
        self.players[conn_id] = session
        self._connected_humans.add(conn_id)
        self._start_writer(session)
        self.peak_online = max(self.peak_online, self._online_count())

        active_id = conn_id
        try:
            while True:
                raw_text = await ws.receive_text()
                if len(raw_text) > max_frame_bytes:
                    await self._safe_close_ws(ws, code=1009)
                    break
                raw_bytes = _utf8_len(raw_text)
                if raw_bytes > max_frame_bytes:
                    await self._safe_close_ws(ws, code=1009)
                    break
                active_id = await self.handle_message(active_id, raw_text, raw_bytes=raw_bytes)
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            await self._disconnect_player(active_id, expected_ws=ws)

    async def _disconnect_player(self, player_id: str, expected_ws: Any | None = None) -> None:
        session = self.players.get(player_id)
        if session is None:
            return
        if expected_ws is not None and session.ws is not expected_ws:
            return
        if session.writer_task and not session.writer_task.done():
            session.writer_task.cancel()
        session.writer_task = None
        session.ws = None
        self._connected_humans.discard(player_id)
        now = time.monotonic()
        session.last_seen_at = now
        if player_id in self.match_queue:
            self.match_queue.remove(player_id)
        self._leave_spectate(session)
        self.pending_challenges.pop(player_id, None)
        if session.room_id and session.room_id in self.rooms:
            session.disconnected_at = now
            session.status = "offline"
        else:
            session.status = "offline"
            if player_id.startswith("conn_") and not session.nickname and not session.is_bot:
                self.players.pop(player_id, None)
                self._unindex_player(player_id, session)
        if self.warmup_triggered and not session.is_bot:
            self._update_warmup_lifecycle(now)
        self._mark_leaderboard_dirty()

    async def handle_screen_ws(
        self,
        ws: WebSocket,
        *,
        max_frame_bytes: int = DEFAULT_MAX_WS_FRAME_BYTES,
    ) -> None:
        await self.ensure_started()
        if len(self.screens) >= MAX_SCREEN_WS:
            await ws.accept()
            await self._safe_close_ws(ws, code=1013)
            return
        await ws.accept()
        cid = "scr_" + uuid.uuid4().hex[:8]
        screen = ScreenClient(client_id=cid, ws=ws)
        self.screens[cid] = screen
        self._start_writer(screen)
        self._enqueue(screen, _pack_frame(self._build_screen_snapshot_payload(time.monotonic())), droppable=False)
        try:
            while True:
                raw_text = await ws.receive_text()
                if len(raw_text) > max_frame_bytes or _utf8_len(raw_text) > max_frame_bytes:
                    await self._safe_close_ws(ws, code=1009)
                    break
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            self.screens.pop(cid, None)
            if screen.writer_task and not screen.writer_task.done():
                screen.writer_task.cancel()

    def get_stats(self) -> dict[str, Any]:
        durs = list(self._tick_durations_ms)
        drifts = list(self._tick_drifts_ms)
        return {
            "online_players": self._online_count(),
            "human_online": self._human_online_count(),
            "bot_online": self._bot_online_count(),
            "bot_total": len(self.bots),
            "registered_players": len(self.players),
            "active_rooms": len(self.rooms),
            "queue_size": len(self.match_queue),
            "screen_clients": len(self.screens),
            "peak_online": self.peak_online,
            "peak_rooms": self.peak_rooms,
            "completed_matches": self.completed_matches,
            "tick_count": self._tick_count,
            "tick_avg_ms": round(sum(durs) / len(durs), 3) if durs else 0.0,
            "tick_p95_ms": round(_percentile(durs, 95.0), 3),
            "tick_max_ms": round(max(durs), 3) if durs else 0.0,
            "tick_drift_p95_ms": round(_percentile(drifts, 95.0), 3),
            "tick_drift_max_ms": round(max(drifts), 3) if drifts else 0.0,
            "messages_in": self.messages_in,
            "messages_out": self.messages_out,
            "bytes_in": self.bytes_in,
            "bytes_out": self.bytes_out,
            "dropped_frames": self.dropped_frames,
            "boss_damage": self.boss_damage,
            "superlatives": self.superlatives,
            "leaderboard_top10": self._build_leaderboard(10),
        }

    # ------------------------------------------------------------------
    # Admin control-plane APIs (bots, leaderboard, live config & sim)
    # ------------------------------------------------------------------

    def _bot_to_dict(self, bot: BotProfile) -> dict[str, Any]:
        sess = self.players.get(bot.bot_id)
        return {
            "bot_id": bot.bot_id,
            "invite_code": sess.invite_code if sess else "",
            "nickname": bot.nickname,
            "role_pref": bot.role_pref,
            "skill_cps": round(bot.skill_cps, 2),
            "typo_rate": round(bot.typo_rate, 3),
            "persona": bot.persona,
            "auto_queue": bot.auto_queue,
            "enabled": bot.enabled,
            "is_warmup": bot.is_warmup,
            "warmup_pinned": bot.warmup_pinned,
            "warmup_retiring": bot.warmup_retiring,
            "status": sess.status if (sess and bot.enabled) else "offline",
            "score": sess.score if sess else 100,
            "coins": sess.coins if sess else 40,
            "bounty_coins": sess.bounty_coins if sess else 0,
            "wins": sess.wins if sess else 0,
            "losses": sess.losses if sess else 0,
            "win_streak": sess.win_streak if sess else 0,
            "room_id": sess.room_id if sess else None,
            "passives": dict(sess.passives) if sess else {},
            "active_card": sess.active_card if sess else None,
            "active_stock": sess.active_stock if sess else 0,
            "next_match_buffs": list(sess.next_match_buffs) if sess else [],
        }

    def list_bots(self) -> list[dict[str, Any]]:
        return [self._bot_to_dict(bot) for bot in self.bots.values()]

    def create_bots(
        self,
        *,
        nickname: str = "",
        role_pref: str = "auto",
        skill_cps: float = 5.5,
        typo_rate: float = 0.06,
        persona: str = "balanced",
        auto_queue: bool = True,
        count: int = 1,
    ) -> list[dict[str, Any]]:
        qty = max(1, min(20, int(count)))
        clean_role = role_pref if role_pref in ("auto", "police", "thief") else "auto"
        cps = max(2.0, min(10.0, float(skill_cps)))
        typo = max(0.0, min(0.25, float(typo_rate)))
        clean_persona = persona if persona in ("chill", "balanced", "sweaty", "chaos", "custom") else "balanced"
        preset_names = ["Hydrogen", "林子涵", "陈思远", "王嘉豪", "赵雨桐", "周明轩", "李想", "吴浩然", "张宇", "刘欣怡"]
        base_name = sanitize_text("" if nickname is None else str(nickname), 12)

        created: list[dict[str, Any]] = []
        now = time.monotonic()
        for idx in range(qty):
            bot_id = "bot_" + uuid.uuid4().hex[:6]
            if base_name:
                bot_name = base_name if qty == 1 else f"{base_name[:10]}-{idx + 1}"
            else:
                pick_idx = (len(self.bots) + idx) % len(preset_names)
                suffix = (len(self.bots) + idx) // len(preset_names)
                bot_name = preset_names[pick_idx] if suffix == 0 else f"{preset_names[pick_idx]}{suffix + 1}"

            bot = BotProfile(
                bot_id=bot_id,
                nickname=bot_name,
                role_pref=clean_role,
                skill_cps=cps,
                typo_rate=typo,
                persona=clean_persona,
                auto_queue=bool(auto_queue),
                enabled=True,
                next_action_at=now + self._bot_rng.uniform(0.3, 1.5),
            )
            sess = PlayerSession(
                player_id=bot_id,
                nickname=bot_name,
                invite_code="",
                role_pref=clean_role,
                status="idle",
                is_bot=True,
                bot_enabled=True,
            )
            self._set_player_invite_code(sess, self._allocate_invite_code())
            self.bots[bot_id] = bot
            self.players[bot_id] = sess
            created.append(self._bot_to_dict(bot))
        self._mark_leaderboard_dirty()
        self.peak_online = max(self.peak_online, self._online_count())
        return created

    def update_bot(self, bot_id: str, updates: dict[str, Any]) -> dict[str, Any] | None:
        if not isinstance(updates, dict):
            raise ValueError("updates must be a dict")
        bot = self.bots.get(bot_id)
        sess = self.players.get(bot_id)
        if bot is None or sess is None:
            return None
        if "nickname" in updates and updates["nickname"] is not None:
            clean = sanitize_text("" if updates["nickname"] is None else str(updates["nickname"]), 16)
            if clean:
                bot.nickname = clean
                sess.nickname = clean
        if "role_pref" in updates and updates["role_pref"] in ("auto", "police", "thief"):
            bot.role_pref = str(updates["role_pref"])
            sess.role_pref = bot.role_pref
        if "skill_cps" in updates and updates["skill_cps"] is not None:
            bot.skill_cps = max(2.0, min(10.0, _finite_float(updates["skill_cps"], "skill_cps")))
        if "typo_rate" in updates and updates["typo_rate"] is not None:
            bot.typo_rate = max(0.0, min(0.25, _finite_float(updates["typo_rate"], "typo_rate")))
        if "persona" in updates and updates["persona"] in ("chill", "balanced", "sweaty", "chaos", "custom"):
            bot.persona = str(updates["persona"])
        if "auto_queue" in updates and updates["auto_queue"] is not None:
            bot.auto_queue = bool(updates["auto_queue"])
        if "enabled" in updates and updates["enabled"] is not None:
            bot.enabled = bool(updates["enabled"])
            sess.bot_enabled = bot.enabled
            if not bot.enabled:
                if bot_id in self.match_queue:
                    self.match_queue.remove(bot_id)
                if sess.status == "matching":
                    sess.status = "idle"
        if "score" in updates and updates["score"] is not None:
            sess.score = max(0, _strict_int(updates["score"], "score"))
        if "coins" in updates and updates["coins"] is not None:
            sess.coins = max(0, _strict_int(updates["coins"], "coins"))
        if "bounty_coins" in updates and updates["bounty_coins"] is not None:
            sess.bounty_coins = max(0, _strict_int(updates["bounty_coins"], "bounty_coins"))
        self._mark_leaderboard_dirty()
        return self._bot_to_dict(bot)

    def delete_bot(self, bot_id: str) -> bool:
        existed = bot_id in self.bots
        if not existed:
            return False
        self.bots.pop(bot_id, None)
        if bot_id in self.match_queue:
            self.match_queue.remove(bot_id)
        self.pending_challenges.pop(bot_id, None)
        sess = self.players.pop(bot_id, None)
        self._unindex_player(bot_id, sess)
        if sess is not None:
            self._leave_spectate(sess)
            if sess.room_id and sess.room_id in self.rooms:
                room = self.rooms[sess.room_id]
                if room.police_id == bot_id:
                    room.police_is_ghost = True
                if room.thief_id == bot_id:
                    room.thief_is_ghost = True
        self._mark_leaderboard_dirty()
        return True

    def clear_bots(self) -> int:
        ids = list(self.bots.keys())
        for bid in ids:
            self.delete_bot(bid)
        return len(ids)

    def get_admin_overview(self) -> dict[str, Any]:
        now = time.monotonic()
        rooms_list = [
            {
                "room_id": r.room_id,
                "police": r.police_name,
                "thief": r.thief_name,
                "police_pos": round(r.police_pos, 1),
                "thief_pos": round(r.thief_pos, 1),
                "remain_sec": round(max(0.0, r.duration_sec - (now - r.started_at)), 1),
                "spectators": len(r.spectators),
                "chaos_count": r.chaos_count,
            }
            for r in self.rooms.values()
        ]
        return {
            "stats": self.get_stats(),
            "leaderboard": self._build_leaderboard(200),
            "active_rooms": rooms_list,
            "announcements": list(reversed(list(self.announcements))),
            "megaphone_settings": {
                "muted": self.megaphone_muted,
                "cooldown_sec": self.megaphone_cooldown_sec,
            },
            "warmup": self.get_warmup_state(),
        }

    def get_warmup_state(self) -> dict[str, Any]:
        warmup_bots = [b for b in self.bots.values() if b.is_warmup]
        alive_bots = [b for b in warmup_bots if not b.warmup_retiring]
        alive_non_pinned = [b for b in alive_bots if not b.warmup_pinned]
        alive_pinned = [b for b in alive_bots if b.warmup_pinned]
        retiring_count = sum(1 for b in warmup_bots if b.warmup_retiring)
        return {
            "armed": self.warmup_armed,
            "triggered": self.warmup_triggered,
            "retire_step": self.warmup_retire_step,
            "peak_humans": self.warmup_peak_humans,
            "egg_trigger_humans": self.warmup_egg_trigger_humans,
            "egg_fired": self.warmup_egg_fired,
            "megaphone_text": self.warmup_megaphone_text,
            "alive_total": len(alive_bots),
            "alive_non_pinned": len(alive_non_pinned),
            "alive_pinned": len(alive_pinned),
            "retiring_count": retiring_count,
            "roster": [dict(entry) for entry in DEFAULT_WARMUP_ROSTER],
        }

    def update_warmup_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(updates, dict):
            raise ValueError("Warmup payload must be a dict")
        if "armed" in updates:
            val = updates["armed"]
            if not isinstance(val, bool):
                raise ValueError("armed must be a boolean")
            new_armed = val
        else:
            new_armed = self.warmup_armed

        new_retire_step = self.warmup_retire_step
        if "retire_step" in updates:
            val = updates["retire_step"]
            if not isinstance(val, int) or isinstance(val, bool) or not (1 <= val <= 20):
                raise ValueError("retire_step must be an integer between 1 and 20")
            new_retire_step = val

        new_egg_trigger = self.warmup_egg_trigger_humans
        if "egg_trigger_humans" in updates:
            val = updates["egg_trigger_humans"]
            if not isinstance(val, int) or isinstance(val, bool) or not (2 <= val <= 100):
                raise ValueError("egg_trigger_humans must be an integer between 2 and 100")
            new_egg_trigger = val

        new_mega_text = self.warmup_megaphone_text
        if "megaphone_text" in updates:
            val = updates["megaphone_text"]
            if not isinstance(val, str):
                raise ValueError("megaphone_text must be a string")
            if len(val.strip()) > 36:
                raise ValueError("megaphone_text must be 1..36 characters")
            clean = sanitize_text(val, 36)
            if not clean:
                raise ValueError("megaphone_text cannot be empty")
            new_mega_text = clean

        self.warmup_armed = new_armed
        self.warmup_retire_step = new_retire_step
        self.warmup_egg_trigger_humans = new_egg_trigger
        self.warmup_megaphone_text = new_mega_text
        return self.get_warmup_state()

    def trigger_warmup_now(self) -> dict[str, Any]:
        spawned = self._trigger_warmup(time.monotonic())
        return {"ok": True, "spawned": spawned, "warmup": self.get_warmup_state()}

    def clear_warmup(self) -> dict[str, Any]:
        now = time.monotonic()
        warmup_ids = [bid for bid, bot in self.bots.items() if bot.is_warmup]
        removed = 0
        for bid in warmup_ids:
            sess = self.players.get(bid)
            if sess is not None and sess.room_id and sess.room_id in self.rooms:
                room = self.rooms[sess.room_id]
                if self._is_bot_vs_bot_room(room):
                    self._teardown_bot_vs_bot_room(room, skip_bot_id=bid, now=now)
            if self.delete_bot(bid):
                removed += 1
        self.warmup_armed = False
        self.warmup_triggered = False
        self.warmup_peak_humans = 0
        self.warmup_egg_fired = False
        self.warmup_egg_bounty_due_at = None
        return {"ok": True, "removed": removed, "warmup": self.get_warmup_state()}

    def _broadcast_lobby_snapshot_now(self) -> None:
        self._mark_leaderboard_dirty()
        self._broadcast_lobby_snapshot()

    def preview_warmup_all_events(self) -> dict[str, Any]:
        now = time.monotonic()
        self.warmup_armed = True
        spawned = self._trigger_warmup(now)
        self.warmup_egg_fired = False
        self.warmup_egg_bounty_due_at = None
        self._fire_warmup_egg(now)
        self._broadcast_lobby_snapshot_now()
        return {"ok": True, "spawned": spawned, "warmup": self.get_warmup_state()}

    def reset_warmup_all(self) -> dict[str, Any]:
        cleared = self.clear_warmup()
        self.reset_arena_leaderboard(keep_bots=True)
        revoked = self.clear_announcements()
        self.warmup_armed = True
        self.warmup_triggered = False
        self.warmup_peak_humans = 0
        self.warmup_egg_fired = False
        self.warmup_egg_bounty_due_at = None
        self._broadcast_lobby_snapshot_now()
        return {
            "ok": True,
            "removed": cleared["removed"],
            "revoked_announcements": revoked,
            "warmup": self.get_warmup_state(),
        }

    def list_announcements(self) -> dict[str, Any]:
        return {
            "items": list(reversed(list(self.announcements))),
            "muted": self.megaphone_muted,
            "cooldown_sec": self.megaphone_cooldown_sec,
        }

    def admin_send_announcement(
        self,
        *,
        text: str,
        sender: str = "系统广播",
        kind: str = "megaphone",
    ) -> dict[str, Any]:
        clean_text = sanitize_text("" if text is None else str(text), 60)
        if not clean_text:
            raise ValueError("Announcement text cannot be empty")
        if kind not in ("megaphone", "bounty", "bounty_claimed"):
            raise ValueError("Invalid announcement kind")
        clean_sender = sanitize_text(str(sender or "系统广播"), 16) or "系统广播"
        self._broadcast_announcement(kind, clean_sender[:16], clean_text)
        return dict(self.announcements[-1])

    def delete_announcement(self, announcement_id: int) -> bool:
        found = False
        kept: list[dict[str, Any]] = []
        for item in self.announcements:
            if item.get("id") == announcement_id and not found:
                found = True
            else:
                kept.append(item)
        if not found:
            return False
        self.announcements.clear()
        self.announcements.extend(kept)
        frame = _pack_frame({"type": "announcement_revoke", "id": announcement_id})
        for pid in list(self._connected_humans):
            sess = self.players.get(pid)
            if sess is not None and sess.ws is not None:
                self._enqueue(sess, frame, droppable=False)
        for screen in list(self.screens.values()):
            self._enqueue(screen, frame, droppable=False)
        return True

    def clear_announcements(self) -> int:
        removed = len(self.announcements)
        self.announcements.clear()
        frame = _pack_frame({"type": "announcement_revoke", "clear_all": True})
        for pid in list(self._connected_humans):
            sess = self.players.get(pid)
            if sess is not None and sess.ws is not None:
                self._enqueue(sess, frame, droppable=False)
        for screen in list(self.screens.values()):
            self._enqueue(screen, frame, droppable=False)
        return removed

    def update_megaphone_settings(
        self,
        *,
        muted: bool | None = None,
        cooldown_sec: float | None = None,
    ) -> dict[str, Any]:
        if muted is not None:
            self.megaphone_muted = bool(muted)
        if cooldown_sec is not None:
            val = _finite_float(cooldown_sec, "cooldown_sec")
            self.megaphone_cooldown_sec = round(max(0.0, min(60.0, val)), 2)
        return {
            "muted": self.megaphone_muted,
            "cooldown_sec": self.megaphone_cooldown_sec,
        }

    def _push_player_profile_sync(self, sess: PlayerSession) -> None:
        self._mark_leaderboard_dirty()
        if sess.ws is not None:
            self._enqueue(
                sess,
                _json_dumps(
                    {
                        "type": "profile_sync",
                        "nickname": sess.nickname,
                        "score": sess.score,
                        "coins": sess.coins,
                        "bounty_coins": sess.bounty_coins,
                        "wins": sess.wins,
                        "losses": sess.losses,
                        "win_streak": sess.win_streak,
                        "passives": dict(sess.passives),
                        "active_card": sess.active_card,
                        "active_stock": sess.active_stock,
                        "next_match_buffs": list(sess.next_match_buffs),
                    }
                ),
                droppable=False,
            )
        self._broadcast_lobby_snapshot()

    def update_player(self, player_id: str, updates: dict[str, Any]) -> dict[str, Any] | None:
        sess = self.players.get(player_id)
        if sess is None:
            return None
        if "nickname" in updates and updates["nickname"] is not None:
            clean = sanitize_text("" if updates["nickname"] is None else str(updates["nickname"]), 16)
            if clean:
                sess.nickname = clean
                if player_id in self.bots:
                    self.bots[player_id].nickname = clean
        if "score" in updates and updates["score"] is not None:
            sess.score = max(0, int(updates["score"]))
        if "coins" in updates and updates["coins"] is not None:
            sess.coins = max(0, int(updates["coins"]))
        if "bounty_coins" in updates and updates["bounty_coins"] is not None:
            sess.bounty_coins = max(0, int(updates["bounty_coins"]))
        if "wins" in updates and updates["wins"] is not None:
            sess.wins = max(0, int(updates["wins"]))
        if "losses" in updates and updates["losses"] is not None:
            sess.losses = max(0, int(updates["losses"]))
        if "win_streak" in updates and updates["win_streak"] is not None:
            sess.win_streak = max(0, int(updates["win_streak"]))
        if updates.get("reset_deck"):
            sess.passives.clear()
            sess.speed_mul = 1.0
            sess.active_card = None
            sess.active_stock = 0
        if "passives" in updates and isinstance(updates["passives"], dict):
            max_slots = int(getattr(self, "max_passive_slots", 4))
            max_lv = int(getattr(self, "max_card_level", 3))
            new_passives: dict[str, int] = {}
            for raw_cid, raw_lv in updates["passives"].items():
                cid = str(raw_cid).strip()
                card = self.cards_by_id.get(cid)
                if not card or card.get("slot_type") != "passive":
                    continue
                try:
                    lv = int(raw_lv)
                except (TypeError, ValueError):
                    continue
                if lv <= 0:
                    continue
                new_passives[cid] = max(1, min(max_lv, lv))
                if len(new_passives) >= max_slots:
                    break
            sess.passives = new_passives
            self._refresh_speed_multiplier(sess)
        if "active_card" in updates:
            raw_active = updates["active_card"]
            cid = str(raw_active).strip() if raw_active is not None else ""
            if not cid:
                sess.active_card = None
                sess.active_stock = 0
            else:
                card = self.cards_by_id.get(cid)
                if card and card.get("slot_type") == "active":
                    sess.active_card = cid
                    if "active_stock" not in updates and sess.active_stock <= 0:
                        sess.active_stock = 1
        if "active_stock" in updates and updates["active_stock"] is not None:
            try:
                stock_val = max(0, min(MAX_ACTIVE_STOCK, int(updates["active_stock"])))
            except (TypeError, ValueError):
                stock_val = sess.active_stock
            if stock_val <= 0 or sess.active_card is None:
                sess.active_card = None
                sess.active_stock = 0
            else:
                sess.active_stock = stock_val
        elif sess.active_card is None:
            sess.active_stock = 0
        if "next_match_buffs" in updates and isinstance(updates["next_match_buffs"], list):
            allowed_buffs = ("start_rocket", "full_charge", "first_shield")
            seen_buffs: set[str] = set()
            cleaned_buffs: list[str] = []
            for raw_b in updates["next_match_buffs"]:
                b = str(raw_b).strip()
                if b in allowed_buffs and b not in seen_buffs:
                    seen_buffs.add(b)
                    cleaned_buffs.append(b)
            sess.next_match_buffs = cleaned_buffs

        self._push_player_profile_sync(sess)
        rank_idx, _ = self._player_rank(player_id)
        return {
            "rank": rank_idx,
            "player_id": sess.player_id,
            "invite_code": sess.invite_code,
            "nickname": sess.nickname,
            "score": sess.score,
            "coins": sess.coins,
            "bounty_coins": sess.bounty_coins,
            "wins": sess.wins,
            "losses": sess.losses,
            "win_streak": sess.win_streak,
            "status": sess.status,
            "is_bot": sess.is_bot,
            "passives": dict(sess.passives),
            "active_card": sess.active_card,
            "active_stock": sess.active_stock,
            "next_match_buffs": list(sess.next_match_buffs),
        }

    def delete_player(self, player_id: str) -> bool:
        if player_id in self.bots:
            return self.delete_bot(player_id)
        sess = self.players.pop(player_id, None)
        if sess is None:
            return False
        self._unindex_player(player_id, sess)
        if player_id in self.match_queue:
            self.match_queue.remove(player_id)
        self._leave_spectate(sess)
        self.pending_challenges.pop(player_id, None)
        if sess.room_id and sess.room_id in self.rooms:
            room = self.rooms[sess.room_id]
            if room.police_id == player_id:
                room.police_is_ghost = True
            if room.thief_id == player_id:
                room.thief_is_ghost = True
        if sess.writer_task and not sess.writer_task.done():
            sess.writer_task.cancel()
        old_ws = sess.ws
        sess.ws = None
        if old_ws is not None:
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(self._safe_close_ws(old_ws))
            except RuntimeError:
                pass
        self._mark_leaderboard_dirty()
        return True

    def reset_arena_leaderboard(self, *, keep_bots: bool = True) -> dict[str, int]:
        self.boss_damage = 0
        self.completed_matches = 0
        self.superlatives = {
            "longest_chase_pair": None,
            "fastest_catch": None,
            "most_chaos_hits": None,
            "bounty_streak": None,
        }
        self.warmup_triggered = False
        self.warmup_peak_humans = 0
        self.warmup_egg_fired = False
        self.warmup_egg_bounty_due_at = None
        removed = 0
        if not keep_bots:
            removed += self.clear_bots()
        for pid in list(self.players.keys()):
            sess = self.players[pid]
            if sess.ws is None and not (keep_bots and sess.is_bot):
                self.players.pop(pid, None)
                self._unindex_player(pid, sess)
                self.pending_challenges.pop(pid, None)
                removed += 1
            else:
                sess.score = 100
                sess.coins = 40
                sess.bounty_coins = 0
                sess.next_match_buffs.clear()
                sess.wins = 0
                sess.losses = 0
                sess.win_streak = 0
                sess.lose_streak = 0
                sess.rounds_since_ssr = 0
                sess.passives.clear()
                sess.speed_mul = 1.0
                sess.active_card = None
                sess.active_stock = 0
                sess.pending_draft = None
                sess.draft_deadline = 0.0
                sess.starter_draft_claimed = False
                if sess.status == "drafting":
                    sess.status = "idle"
        self._mark_leaderboard_dirty()
        lobby_recipients: list[PlayerSession] = []
        for pid in list(self._connected_humans):
            sess = self.players.get(pid)
            if sess is not None and sess.ws is not None:
                self._enqueue(
                    sess,
                    _json_dumps(
                        {
                            "type": "profile_sync",
                            "nickname": sess.nickname,
                            "score": sess.score,
                            "coins": sess.coins,
                            "bounty_coins": sess.bounty_coins,
                            "wins": sess.wins,
                            "losses": sess.losses,
                            "win_streak": sess.win_streak,
                            "passives": dict(sess.passives),
                            "active_card": sess.active_card,
                            "active_stock": sess.active_stock,
                            "next_match_buffs": list(sess.next_match_buffs),
                        }
                    ),
                    droppable=False,
                )
                if sess.status in ("idle", "matching"):
                    lobby_recipients.append(sess)
        if lobby_recipients:
            lobby_frame = self._build_lobby_snapshot_frame()
            for sess in lobby_recipients:
                self._enqueue(sess, lobby_frame, droppable=True)
        return {"removed": removed, "remaining": len(self.players)}

    def get_config(self) -> dict[str, Any]:
        return {
            "rules": copy.deepcopy(self.rules),
            "cards": copy.deepcopy(self.cards),
            "drop_rates": copy.deepcopy(self.drop_rates),
        }

    def _persist_json(self, filename: str, payload: dict[str, Any]) -> bool:
        if not self.config_dir.is_dir():
            return False
        target = self.config_dir / filename
        content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{filename}.",
            suffix=".tmp",
            dir=str(self.config_dir),
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(content)
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        return True

    def update_drop_rates(self, new_drop_rates: dict[str, Any], *, persist: bool = False) -> dict[str, Any]:
        if not isinstance(new_drop_rates, dict) or not isinstance(new_drop_rates.get("pools"), dict):
            raise ValueError("drop_rates must contain a 'pools' dict")
        raw_tiers = new_drop_rates.get("tiers", ["A", "S", "SS", "SSR"])
        if not isinstance(raw_tiers, list) or not raw_tiers:
            raise ValueError("tiers must be a non-empty list")
        tiers = [str(t) for t in raw_tiers]
        if "rubber_banding" in new_drop_rates and not isinstance(new_drop_rates["rubber_banding"], dict):
            raise ValueError("rubber_banding must be a dict")
        if "rules" in new_drop_rates and not isinstance(new_drop_rates["rules"], dict):
            raise ValueError("rules must be a dict")
        pools = new_drop_rates["pools"]
        for pool_name in ("winner", "loser_revenge"):
            pool = pools.get(pool_name)
            if not isinstance(pool, dict) or not isinstance(pool.get("tier_probs"), dict):
                raise ValueError(f"Missing tier_probs dict for pool '{pool_name}'")
            probs = pool["tier_probs"]
            vals = [_finite_float(probs.get(t, -1), f"{pool_name}.tier_probs.{t}") for t in tiers]
            if any(v < 0 for v in vals):
                raise ValueError(f"Negative tier probability in pool '{pool_name}'")
            if abs(sum(vals) - 100.0) > 0.05:
                raise ValueError(f"Pool '{pool_name}' tier_probs must sum to 100 (got {sum(vals):.2f})")

        self.drop_rates = copy.deepcopy(new_drop_rates)
        persisted = self._persist_json("drop_rates.json", self.drop_rates) if persist else False
        return {"drop_rates": self.drop_rates, "persisted": persisted}

    def update_cards(self, cards_list: list[dict[str, Any]], *, persist: bool = False) -> dict[str, Any]:
        if not isinstance(cards_list, list) or not cards_list:
            raise ValueError("cards must be a non-empty list")
        seen_ids: set[str] = set()
        for card in cards_list:
            if not isinstance(card, dict):
                raise ValueError("Each card entry must be a dict")
            cid = str(card.get("id", "")).strip()
            if not cid or cid in seen_ids:
                raise ValueError(f"Duplicate or empty card id: {cid!r}")
            seen_ids.add(cid)
            if card.get("tier") not in ("A", "S", "SS", "SSR"):
                raise ValueError(f"Invalid tier for card {cid}: {card.get('tier')}")
            weight = _finite_float(card.get("weight", -1), f"card.{cid}.weight")
            if weight < 0:
                raise ValueError(f"Negative weight for card {cid}")
            if "levels" in card and not isinstance(card["levels"], dict):
                raise ValueError(f"levels for card {cid} must be a dict")
        self.cards = copy.deepcopy(cards_list)
        self.cards_by_id = {str(c["id"]): c for c in self.cards}
        self._refresh_cached_config_params()
        persisted = self._persist_json("cards.json", {"version": "1.0.0", "cards": self.cards}) if persist else False
        return {"cards": self.cards, "persisted": persisted}

    def update_rules(self, new_rules: dict[str, Any], *, persist: bool = False) -> dict[str, Any]:
        if not isinstance(new_rules, dict):
            raise ValueError("rules must be a dict")
        match_cfg = new_rules.get("match", {})
        sync_cfg = new_rules.get("sync", {})
        rogue_cfg = new_rules.get("roguelike", {})
        if not isinstance(match_cfg, dict) or not isinstance(sync_cfg, dict) or not isinstance(rogue_cfg, dict):
            raise ValueError("rules sections 'match', 'sync', 'roguelike' must be dicts")

        dur = _finite_float(match_cfg.get("round_duration_sec", self.round_duration_sec), "round_duration_sec")
        track = _finite_float(match_cfg.get("track_length_meters", self.track_length_meters), "track_length_meters")
        gap = _finite_float(match_cfg.get("initial_gap_meters", self.initial_gap_meters), "initial_gap_meters")
        ghost_sec = _finite_float(sync_cfg.get("ghost_fallback_sec", self.ghost_fallback_sec), "ghost_fallback_sec")
        max_pass = _strict_int(rogue_cfg.get("max_passive_slots", self.max_passive_slots), "max_passive_slots")
        max_lv = _strict_int(rogue_cfg.get("max_card_level", self.max_card_level), "max_card_level")
        speed_cap = _finite_float(rogue_cfg.get("speed_multiplier_cap", self.speed_multiplier_cap), "speed_multiplier_cap")

        if not (5.0 <= dur <= 120.0):
            raise ValueError("round_duration_sec must be within 5..120")
        if not (20.0 <= track <= 300.0):
            raise ValueError("track_length_meters must be within 20..300")
        if not (2.0 <= gap <= 50.0) or gap >= track:
            raise ValueError("initial_gap_meters must be within 2..50 and < track_length_meters")
        if not (1.0 <= ghost_sec <= 15.0):
            raise ValueError("ghost_fallback_sec must be within 1..15")
        if not (1 <= max_pass <= 8) or not (1 <= max_lv <= 5):
            raise ValueError("max_passive_slots (1..8) / max_card_level (1..5) out of range")
        if not (1.0 <= speed_cap <= 3.0):
            raise ValueError("speed_multiplier_cap must be within 1.0..3.0")

        self.rules = copy.deepcopy(new_rules)
        self._apply_rules_attrs()
        self._refresh_cached_config_params()
        persisted = self._persist_json("rules.json", self.rules) if persist else False
        return {"rules": self.rules, "persisted": persisted}

    def reset_config_defaults(self, *, persist: bool = False) -> dict[str, Any]:
        self.rules = copy.deepcopy(self._default_rules)
        self.cards = copy.deepcopy(self._default_cards)
        self.cards_by_id = {str(c["id"]): c for c in self.cards}
        self.drop_rates = copy.deepcopy(self._default_drop_rates)
        self._apply_rules_attrs()
        self._refresh_cached_config_params()
        persisted = False
        if persist:
            p1 = self._persist_json("rules.json", self.rules)
            p2 = self._persist_json("cards.json", {"version": "1.0.0", "cards": self.cards})
            p3 = self._persist_json("drop_rates.json", self.drop_rates)
            persisted = p1 and p2 and p3
        return {"rules": self.rules, "cards": self.cards, "drop_rates": self.drop_rates, "persisted": persisted}

    def simulate_draft(
        self,
        *,
        pool_name: str = "winner",
        iterations: int = 1000,
        in_bottom_half: bool = False,
        lose_streak: int = 0,
        win_streak: int = 0,
        rounds_since_ssr: int = 0,
    ) -> dict[str, Any]:
        iters = max(100, min(5000, int(iterations)))
        rng = random.Random(20261209)
        tier_counts = {"A": 0, "S": 0, "SS": 0, "SSR": 0}
        category_counts = {"ime_assist": 0, "chaos": 0}
        card_counts: dict[str, int] = {}
        total_drawn = 0

        for _ in range(iters):
            picks = roll_draft(
                cards=self.cards,
                drop_rates=self.drop_rates,
                pool_name=pool_name,
                passives={},
                in_bottom_half=in_bottom_half,
                lose_streak=lose_streak,
                win_streak=win_streak,
                rounds_since_ssr=rounds_since_ssr,
                max_passive_slots=self.max_passive_slots,
                max_card_level=self.max_card_level,
                rng=rng,
            )
            for item in picks:
                total_drawn += 1
                t = str(item.get("tier", "A"))
                tier_counts[t] = tier_counts.get(t, 0) + 1
                cat = str(item.get("category", "ime_assist"))
                category_counts[cat] = category_counts.get(cat, 0) + 1
                cid = str(item["id"])
                card_counts[cid] = card_counts.get(cid, 0) + 1

        denom = max(1, total_drawn)
        top_cards = [
            {
                "id": cid,
                "name": self.cards_by_id.get(cid, {}).get("name", cid),
                "tier": self.cards_by_id.get(cid, {}).get("tier", "A"),
                "count": cnt,
                "pct": round(cnt * 100.0 / denom, 2),
            }
            for cid, cnt in sorted(card_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:8]
        ]
        return {
            "iterations": iters,
            "pool_name": pool_name,
            "total_cards_drawn": total_drawn,
            "tier_counts": tier_counts,
            "tier_pcts": {k: round(v * 100.0 / denom, 2) for k, v in tier_counts.items()},
            "category_counts": category_counts,
            "category_pcts": {k: round(v * 100.0 / denom, 2) for k, v in category_counts.items()},
            "top_cards": top_cards,
        }
