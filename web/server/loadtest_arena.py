"""End-to-end realistic classroom load test for Houde Avenue Arena."""

from __future__ import annotations

import argparse
import asyncio
import gzip
import json
import math
from pathlib import Path
import random
import secrets
import signal
import ssl
import subprocess
import sys
import time
from typing import Any

import aiohttp
import psutil
import websockets

STATIC_PATHS = [
    "/",
    "/static/css/arena.css?v=12",
    "/static/js/arena_entry.js?v=21",
    "/static/arena/config/endpoints.json?v=1",
    "/static/arena/config/rules.json?v=3",
    "/static/arena/config/cards.json?v=2",
    "/static/arena/config/map_houde.json?v=2",
    "/static/arena/config/theme.json?v=4",
    "/static/arena/art/map_adapter.js?v=4",
    "/static/arena/art/track_renderer.js?v=7",
    "/static/arena/art/landmarks.js?v=3",
    "/static/arena/art/characters.js?v=3",
    "/static/arena/art/props.js?v=2",
    "/static/arena/art/primitives.js?v=2",
    "/static/arena/art/spline.js?v=2",
]

MEGAPHONE_PHRASES = [
    "厚德大道压测冲冲冲",
    "谁能抓到我",
    "前方注意弯道",
    "键盘手感很不错",
    "大家稳住节奏别手滑",
    "这局谁能先冲线",
]

SHOP_CARD_ITEMS = ("buy_banana_peel", "buy_faulty_key")
CHARGE_THRESHOLD = 8
CAST_COOLDOWN_SEC = 6.5


def _pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((p / 100.0) * len(ordered))) - 1))
    return float(ordered[idx])


def _make_ssl_context(url: str, verify_ssl: bool) -> ssl.SSLContext | None:
    lower = url.lower()
    if not (lower.startswith("https://") or lower.startswith("wss://")):
        return None
    if verify_ssl:
        return ssl.create_default_context()
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _http_to_ws(http_base: str) -> str:
    base = http_base.rstrip("/")
    if base.startswith("https://"):
        return "wss://" + base[len("https://") :]
    if base.startswith("http://"):
        return "ws://" + base[len("http://") :]
    return base


def _parse_steps(raw: str) -> list[int]:
    steps: list[int] = []
    for part in raw.split(","):
        text = part.strip()
        if not text:
            continue
        val = int(text)
        if val <= 0:
            raise ValueError(f"Step user count must be positive, got {val}")
        steps.append(val)
    if not steps:
        raise ValueError("No valid step counts found in --steps")
    return steps


def _pick_draft_card_id(options: list[dict[str, Any]], rng: random.Random) -> str:
    valid = [opt for opt in options if isinstance(opt, dict) and opt.get("id")]
    if not valid:
        return "skip"
    actives = [opt for opt in valid if opt.get("slot_type") == "active"]
    if actives and rng.random() < 0.65:
        return str(rng.choice(actives)["id"])
    return str(rng.choice(valid)["id"])


class ServerProcess:
    """Spawn and monitor an isolated single-worker uvicorn instance."""

    def __init__(self, port: int, cwd: Path) -> None:
        self.port = port
        self.cwd = cwd
        self.proc: subprocess.Popen[bytes] | None = None
        self.ps_proc: psutil.Process | None = None
        self._cpu_samples: list[float] = []
        self._rss_samples_mb: list[float] = []
        self._sampling = False
        self._sample_task: asyncio.Task[None] | None = None

    @property
    def http_base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def ws_base(self) -> str:
        return f"ws://127.0.0.1:{self.port}"

    async def start(self) -> None:
        cmd = [
            sys.executable,
            "-m",
            "uvicorn",
            "web.server.app:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "--workers",
            "1",
            "--log-level",
            "warning",
        ]
        self.proc = subprocess.Popen(
            cmd,
            cwd=str(self.cwd),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        self.ps_proc = psutil.Process(self.proc.pid)
        self.ps_proc.cpu_percent(interval=None)

        deadline = time.monotonic() + 20.0
        async with aiohttp.ClientSession() as sess:
            while time.monotonic() < deadline:
                if self.proc.poll() is not None:
                    err = self.proc.stderr.read().decode("utf-8", errors="replace") if self.proc.stderr else ""
                    raise RuntimeError(f"uvicorn exited prematurely ({self.proc.returncode}): {err}")
                try:
                    async with sess.get(f"{self.http_base}/api/health", timeout=aiohttp.ClientTimeout(total=1.5)) as resp:
                        if resp.status == 200:
                            break
                except Exception:
                    pass
                await asyncio.sleep(0.25)
            else:
                raise TimeoutError("Timed out waiting for spawned uvicorn /api/health")

        self._sampling = True
        self._sample_task = asyncio.create_task(self._sample_loop())

    async def _sample_loop(self) -> None:
        try:
            while self._sampling and self.ps_proc is not None:
                try:
                    cpu = float(self.ps_proc.cpu_percent(interval=None))
                    rss_mb = self.ps_proc.memory_info().rss / (1024.0 * 1024.0)
                    self._cpu_samples.append(cpu)
                    self._rss_samples_mb.append(rss_mb)
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    break
                await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            raise

    def reset_samples(self) -> None:
        self._cpu_samples.clear()
        self._rss_samples_mb.clear()
        if self.ps_proc is not None:
            try:
                self.ps_proc.cpu_percent(interval=None)
            except psutil.Error:
                pass

    def read_resource_summary(self) -> dict[str, float]:
        cpus = list(self._cpu_samples)
        rss = list(self._rss_samples_mb)
        return {
            "cpu_avg_pct": round(sum(cpus) / len(cpus), 1) if cpus else 0.0,
            "cpu_peak_pct": round(max(cpus), 1) if cpus else 0.0,
            "rss_avg_mb": round(sum(rss) / len(rss), 1) if rss else 0.0,
            "rss_peak_mb": round(max(rss), 1) if rss else 0.0,
            "samples": len(cpus),
        }

    async def stop(self) -> None:
        self._sampling = False
        if self._sample_task and not self._sample_task.done():
            self._sample_task.cancel()
            try:
                await self._sample_task
            except asyncio.CancelledError:
                pass
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                await asyncio.to_thread(self.proc.wait, 5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                await asyncio.to_thread(self.proc.wait, 3)


async def run_static_stampede(
    http_base: str,
    users: int,
    *,
    verify_ssl: bool = True,
) -> dict[str, Any]:
    ssl_ctx = _make_ssl_context(http_base, verify_ssl)
    connector = aiohttp.TCPConnector(limit=max(20, users * 2), ssl=ssl_ctx)
    timeout = aiohttp.ClientTimeout(total=20.0)
    page_latencies_ms: list[float] = []
    req_count = 0
    ok_count = 0
    err_count = 0
    wire_bytes = 0
    raw_bytes = 0

    t0 = time.perf_counter()
    async with aiohttp.ClientSession(connector=connector, timeout=timeout, auto_decompress=False) as session:
        sem = asyncio.Semaphore(users)

        async def _one_phone(idx: int) -> None:
            nonlocal req_count, ok_count, err_count, wire_bytes, raw_bytes
            async with sem:
                p_start = time.perf_counter()
                phone_ok = True
                for path in STATIC_PATHS:
                    req_count += 1
                    try:
                        async with session.get(
                            f"{http_base}{path}",
                            headers={"Accept-Encoding": "gzip"},
                        ) as resp:
                            body = await resp.read()
                            if resp.status == 200:
                                ok_count += 1
                                wire_bytes += len(body)
                                enc = resp.headers.get("Content-Encoding", "").lower()
                                if "gzip" in enc:
                                    try:
                                        raw_bytes += len(gzip.decompress(body))
                                    except Exception:
                                        raw_bytes += len(body)
                                else:
                                    raw_bytes += len(body)
                            else:
                                err_count += 1
                                phone_ok = False
                    except Exception:
                        err_count += 1
                        phone_ok = False
                if phone_ok:
                    page_latencies_ms.append((time.perf_counter() - p_start) * 1000.0)

        await asyncio.gather(*[_one_phone(i) for i in range(users)])
    wall_sec = max(0.001, time.perf_counter() - t0)
    throughput_mbps = (wire_bytes * 8.0) / (wall_sec * 1_000_000.0)
    projected_100mbps_sec = (wire_bytes * 8.0) / 100_000_000.0

    return {
        "target_url": http_base,
        "users": users,
        "files_per_user": len(STATIC_PATHS),
        "total_requests": req_count,
        "ok_requests": ok_count,
        "error_requests": err_count,
        "wall_sec": round(wall_sec, 3),
        "wire_mb": round(wire_bytes / (1024.0 * 1024.0), 3),
        "raw_mb": round(raw_bytes / (1024.0 * 1024.0), 3),
        "gzip_ratio": round(wire_bytes / max(1, raw_bytes), 3),
        "wire_per_phone_kb": round((wire_bytes / max(1, users)) / 1024.0, 1),
        "raw_per_phone_kb": round((raw_bytes / max(1, users)) / 1024.0, 1),
        "throughput_mbps": round(throughput_mbps, 2),
        "projected_100mbps_wire_sec": round(projected_100mbps_sec, 3),
        "page_load_p50_ms": round(_pct(page_latencies_ms, 50.0), 1),
        "page_load_p95_ms": round(_pct(page_latencies_ms, 95.0), 1),
        "page_load_p99_ms": round(_pct(page_latencies_ms, 99.0), 1),
    }


async def run_ws_stage(
    http_base: str,
    ws_base: str,
    *,
    users: int,
    match_sec: float,
    screen_count: int = 1,
    ramp_sec: float = 5.0,
    realistic: bool = True,
    verify_ssl: bool = True,
    run_tag: str = "",
    stop_event: asyncio.Event | None = None,
) -> dict[str, Any]:
    if not run_tag:
        run_tag = secrets.token_hex(3)
    local_stop = stop_event if stop_event is not None else asyncio.Event()
    http_ssl = _make_ssl_context(http_base, verify_ssl)
    ws_ssl = _make_ssl_context(ws_base, verify_ssl)

    ping_rtts_ms: list[float] = []
    ack_rtts_ms: list[float] = []
    connect_failures = 0
    connected_count = 0
    starter_drafts_completed = 0
    shop_buys_ok = 0
    matched_count = 0
    match_end_count = 0
    draft_confirmed_count = 0
    room_ticks_received = 0
    screen_snapshots_received = 0
    chaos_sent = 0
    chaos_events_received = 0
    megaphones_sent = 0
    announcements_received = 0

    phase_lock = asyncio.Lock()

    if realistic:
        racer_count = sum(1 for i in range(users) if (i % 20) < 16)
        spectator_count = sum(1 for i in range(users) if 16 <= (i % 20) < 19)
        lobby_count = sum(1 for i in range(users) if (i % 20) == 19)
        mega_target = min(10, round(users * 0.04))
        if users >= 10 and mega_target == 0:
            mega_target = 1
        pick_rng = random.Random(f"mega_{run_tag}_{users}")
        megaphone_indices = set(pick_rng.sample(range(users), k=min(users, mega_target))) if mega_target > 0 else set()
    else:
        racer_count = users
        spectator_count = 0
        lobby_count = 0
        megaphone_indices = set()

    async def _fetch_stats() -> dict[str, Any]:
        connector = aiohttp.TCPConnector(limit=4, ssl=http_ssl)
        try:
            async with aiohttp.ClientSession(connector=connector) as sess:
                async with sess.get(
                    f"{http_base}/api/arena/stats",
                    timeout=aiohttp.ClientTimeout(total=6.0),
                ) as resp:
                    if resp.status == 200:
                        data = await resp.json()
                        if isinstance(data, dict):
                            return data
        except Exception:
            pass
        return {}

    stats_before = await _fetch_stats()
    stage_start = time.perf_counter()

    async def _safe_send(ws: Any, payload: dict[str, Any]) -> bool:
        try:
            await ws.send(json.dumps(payload, ensure_ascii=False))
            return True
        except Exception:
            return False

    async def _screen_worker(_idx: int) -> None:
        nonlocal screen_snapshots_received
        try:
            async with websockets.connect(
                f"{ws_base}/ws/arena/screen",
                open_timeout=12.0,
                ping_interval=None,
                ssl=ws_ssl,
                proxy=None,
            ) as ws:
                while not local_stop.is_set():
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.6)
                    except asyncio.TimeoutError:
                        continue
                    except Exception:
                        break
                    try:
                        msg = json.loads(raw)
                    except Exception:
                        continue
                    if msg.get("type") == "screen_snapshot":
                        screen_snapshots_received += 1
        except (asyncio.CancelledError, KeyboardInterrupt):
            return
        except Exception:
            return

    async def _player_worker(idx: int) -> None:
        nonlocal connect_failures, connected_count, starter_drafts_completed, shop_buys_ok
        nonlocal matched_count, match_end_count, draft_confirmed_count
        nonlocal room_ticks_received, chaos_sent, chaos_events_received
        nonlocal megaphones_sent, announcements_received

        rng = random.Random(f"{run_tag}_{idx}")
        if ramp_sec > 0.0 and users > 1:
            delay = (idx / max(1, users)) * ramp_sec
            try:
                await asyncio.wait_for(local_stop.wait(), timeout=delay)
                return
            except asyncio.TimeoutError:
                pass
        if local_stop.is_set():
            return

        pid = f"lt_sim_{run_tag}_{idx:03d}" if realistic else f"lt_u_{idx:03d}"
        nick = f"压测选手{idx:03d}" if realistic else f"压测{idx:03d}"
        pref = "police" if (idx % 2 == 0) else "thief"

        if realistic:
            bucket = idx % 20
            if bucket < 16:
                role_kind = "racer"
            elif bucket < 19:
                role_kind = "spectator"
            else:
                role_kind = "lobby"
        else:
            role_kind = "racer"

        wants_starter_draft = realistic and (rng.random() < 0.70)
        wants_card_buy = realistic and role_kind == "racer" and (rng.random() < 0.35)
        wants_megaphone = realistic and (idx in megaphone_indices)
        mega_window_start = min(ramp_sec, max(0.5, match_sec * 0.2))
        mega_window_end = max(mega_window_start + 0.5, match_sec * 0.85)
        megaphone_due_at = stage_start + rng.uniform(mega_window_start, mega_window_end)
        megaphone_text = rng.choice(MEGAPHONE_PHRASES)

        keys_pool = "abcdefghijklmnopqrstuvwxyz"

        # Mutable per-player state synchronized between _recv_loop and _send_loop
        session_token = ""
        joined_received = False
        in_room_on_join = False
        starter_claimed_on_join = False
        coins = 40
        active_card: str | None = None
        active_stock = 0
        charge = 0
        my_role = ""
        in_match = False
        queued = False
        drafting = False
        in_starter_draft = False
        starter_step_done = not wants_starter_draft
        starter_requested = False
        starter_deadline_at = 0.0
        card_buy_inflight = False
        card_buy_done = False
        megaphone_done = not wants_megaphone
        pending_draft_opts: list[dict[str, Any]] | None = None
        draft_pick_due_at = 0.0
        draft_wait_deadline_at = 0.0
        requeue_due_at = 0.0
        last_cast_at = -100.0
        lobby_rooms: list[dict[str, Any]] = []
        spectate_room_id: str | None = None
        spectate_switch_at = 0.0
        spectate_retry_at = 0.0
        seq = 0
        hits_since_word = 0
        next_word_len = rng.randint(4, 6)

        try:
            async with websockets.connect(
                f"{ws_base}/ws/arena",
                open_timeout=12.0,
                ping_interval=None,
                max_queue=64,
                ssl=ws_ssl,
                proxy=None,
            ) as ws:
                async with phase_lock:
                    connected_count += 1

                if not await _safe_send(
                    ws,
                    {"type": "join", "player_id": pid, "nickname": nick, "role_pref": pref},
                ):
                    return

                if not realistic:
                    queued = True
                    await _safe_send(ws, {"type": "queue", "role_pref": pref})

                async def _recv_loop() -> None:
                    nonlocal session_token, joined_received, in_room_on_join, starter_claimed_on_join
                    nonlocal coins, active_card, active_stock, charge, my_role
                    nonlocal in_match, queued, drafting, in_starter_draft, starter_step_done
                    nonlocal card_buy_inflight, card_buy_done, pending_draft_opts
                    nonlocal draft_pick_due_at, draft_wait_deadline_at, requeue_due_at, last_cast_at
                    nonlocal lobby_rooms, spectate_room_id, spectate_switch_at, spectate_retry_at
                    nonlocal starter_drafts_completed, shop_buys_ok, matched_count
                    nonlocal match_end_count, draft_confirmed_count, room_ticks_received
                    nonlocal chaos_events_received, announcements_received

                    while not local_stop.is_set():
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.5)
                        except asyncio.TimeoutError:
                            continue
                        except Exception:
                            break
                        try:
                            msg = json.loads(raw)
                        except Exception:
                            continue
                        if not isinstance(msg, dict):
                            continue
                        mtype = msg.get("type")
                        now_perf = time.perf_counter()

                        if mtype == "joined":
                            joined_received = True
                            if msg.get("session_token"):
                                session_token = str(msg["session_token"])
                            if msg.get("coins") is not None:
                                coins = int(msg["coins"])
                            active_card = msg.get("active_card")
                            active_stock = int(msg.get("active_stock") or 0)
                            starter_claimed_on_join = bool(msg.get("starter_draft_claimed"))
                            in_room_on_join = bool(msg.get("in_room"))
                            if in_room_on_join or starter_claimed_on_join:
                                starter_step_done = True
                            if not realistic:
                                continue

                        elif mtype == "starter_draft_ready":
                            opts = msg.get("draft_options") or []
                            if opts:
                                drafting = True
                                in_starter_draft = True
                                pending_draft_opts = opts
                                draft_pick_due_at = now_perf + rng.uniform(0.15, 0.50)
                                draft_wait_deadline_at = now_perf + 6.0
                            else:
                                starter_step_done = True

                        elif mtype == "lobby_snapshot":
                            rooms = msg.get("rooms")
                            if isinstance(rooms, list):
                                lobby_rooms = rooms

                        elif mtype == "match_found":
                            in_match = True
                            queued = False
                            drafting = False
                            in_starter_draft = False
                            starter_step_done = True
                            pending_draft_opts = None
                            spectate_room_id = None
                            matched_count += 1
                            my_role = str(msg.get("role", ""))
                            charge = CHARGE_THRESHOLD if msg.get("start_full_charge") else 0
                            if msg.get("active_stock") is not None:
                                active_stock = int(msg["active_stock"])
                                if active_stock <= 0:
                                    active_card = None
                            last_cast_at = -100.0

                        elif mtype == "room_sync":
                            in_match = True
                            queued = False
                            drafting = False
                            in_starter_draft = False
                            starter_step_done = True
                            my_role = str(msg.get("role", my_role))
                            if "active_card" in msg:
                                active_card = msg.get("active_card")
                            if "active_stock" in msg:
                                active_stock = int(msg.get("active_stock") or 0)
                            if "charge" in msg:
                                charge = int(msg.get("charge") or 0)

                        elif mtype == "room_tick":
                            room_ticks_received += 1

                        elif mtype == "pong" and msg.get("client_ts") is not None:
                            try:
                                ping_rtts_ms.append((now_perf - float(msg["client_ts"])) * 1000.0)
                            except (TypeError, ValueError):
                                pass

                        elif mtype == "ack":
                            if "charge" in msg and msg["charge"] is not None:
                                charge = int(msg["charge"])
                            if msg.get("client_ts") is not None:
                                try:
                                    ack_rtts_ms.append((now_perf - float(msg["client_ts"])) * 1000.0)
                                except (TypeError, ValueError):
                                    pass

                        elif mtype == "chaos_event":
                            chaos_events_received += 1
                            if my_role and msg.get("by") == my_role:
                                if "caster_active_card" in msg:
                                    active_card = msg.get("caster_active_card")
                                if "caster_active_stock" in msg:
                                    active_stock = int(msg.get("caster_active_stock") or 0)
                                charge = 0

                        elif mtype == "deck_sync":
                            if "active_card" in msg:
                                active_card = msg.get("active_card")
                            if "active_stock" in msg:
                                active_stock = int(msg.get("active_stock") or 0)
                            if "charge" in msg and msg["charge"] is not None:
                                charge = int(msg["charge"])

                        elif mtype == "shop_result":
                            item_id = str(msg.get("item_id", ""))
                            if msg.get("coins") is not None:
                                coins = int(msg["coins"])
                            if "active_card" in msg:
                                active_card = msg.get("active_card")
                            if "active_stock" in msg:
                                active_stock = int(msg.get("active_stock") or 0)
                            if item_id in SHOP_CARD_ITEMS:
                                card_buy_inflight = False
                                if msg.get("ok"):
                                    shop_buys_ok += 1
                                    card_buy_done = True
                                else:
                                    card_buy_done = True

                        elif mtype == "global_announcement":
                            announcements_received += 1

                        elif mtype == "spectate_joined":
                            spectate_room_id = str(msg.get("room_id", "")) or spectate_room_id
                            spectate_switch_at = now_perf + rng.uniform(12.0, 20.0)

                        elif mtype == "spectate_end":
                            spectate_room_id = None
                            spectate_retry_at = now_perf + rng.uniform(0.5, 1.5)

                        elif mtype == "match_end":
                            in_match = False
                            match_end_count += 1
                            charge = 0
                            if msg.get("coins") is not None:
                                coins = int(msg["coins"])
                            if "active_card" in msg:
                                active_card = msg.get("active_card")
                            if "active_stock" in msg:
                                active_stock = int(msg.get("active_stock") or 0)
                            opts = msg.get("draft_options") or []
                            if opts:
                                drafting = True
                                in_starter_draft = False
                                pending_draft_opts = opts
                                if realistic:
                                    draft_pick_due_at = now_perf + rng.uniform(0.20, 0.65)
                                else:
                                    draft_pick_due_at = now_perf + rng.uniform(0.05, 0.25)
                                draft_wait_deadline_at = now_perf + 6.0
                            else:
                                drafting = False
                                requeue_due_at = now_perf + rng.uniform(1.0, 2.0)

                        elif mtype == "draft_confirmed":
                            draft_confirmed_count += 1
                            if "active_card" in msg:
                                active_card = msg.get("active_card")
                            if "active_stock" in msg:
                                active_stock = int(msg.get("active_stock") or 0)
                            if msg.get("coins") is not None:
                                coins = int(msg["coins"])
                            if in_starter_draft:
                                starter_drafts_completed += 1
                                in_starter_draft = False
                                starter_step_done = True
                            drafting = False
                            pending_draft_opts = None
                            if role_kind == "racer":
                                requeue_due_at = now_perf + (rng.uniform(1.0, 2.0) if realistic else 0.0)

                        elif mtype == "error":
                            code = str(msg.get("code", ""))
                            if code == "charge_not_ready":
                                if "charge" in msg and msg["charge"] is not None:
                                    charge = int(msg["charge"])
                                if "active_card" in msg:
                                    active_card = msg.get("active_card")
                                if "active_stock" in msg:
                                    active_stock = int(msg.get("active_stock") or 0)
                            elif code in ("starter_already_claimed", "invalid_state") and not starter_step_done:
                                starter_step_done = True
                                drafting = False
                                in_starter_draft = False
                                pending_draft_opts = None
                            elif code == "active_stock_full" and drafting:
                                await _safe_send(ws, {"type": "draft_pick", "card_id": "skip", "active_mode": "auto"})
                            elif code == "invalid_draft" and drafting:
                                if in_starter_draft:
                                    starter_step_done = True
                                    in_starter_draft = False
                                drafting = False
                                pending_draft_opts = None
                                if role_kind == "racer":
                                    requeue_due_at = now_perf + rng.uniform(0.8, 1.5)

                async def _send_loop() -> None:
                    nonlocal seq, hits_since_word, next_word_len, chaos_sent, charge
                    nonlocal starter_requested, starter_deadline_at, starter_step_done
                    nonlocal drafting, in_starter_draft, pending_draft_opts, queued
                    nonlocal card_buy_inflight, card_buy_done, megaphone_done, megaphones_sent
                    nonlocal last_cast_at, spectate_room_id, spectate_retry_at, requeue_due_at

                    last_ping = time.perf_counter()
                    while not local_stop.is_set():
                        now_perf = time.perf_counter()

                        if (now_perf - last_ping) >= 2.0:
                            last_ping = now_perf
                            if not await _safe_send(ws, {"type": "ping", "client_ts": now_perf}):
                                break

                        # Handle pending draft pick (starter or post-match)
                        if drafting and pending_draft_opts is not None and now_perf >= draft_pick_due_at:
                            pick_id = _pick_draft_card_id(pending_draft_opts, rng) if realistic else str(
                                pending_draft_opts[0]["id"] if pending_draft_opts else "skip"
                            )
                            pending_draft_opts = None
                            await _safe_send(ws, {"type": "draft_pick", "card_id": pick_id, "active_mode": "auto"})
                            draft_wait_deadline_at = now_perf + 5.0
                        elif drafting and pending_draft_opts is None and draft_wait_deadline_at > 0 and now_perf >= draft_wait_deadline_at:
                            if in_starter_draft:
                                starter_step_done = True
                                in_starter_draft = False
                            drafting = False
                            if role_kind == "racer":
                                requeue_due_at = now_perf + rng.uniform(0.8, 1.5)

                        # Realistic starter draft flow before racing/spectating
                        if realistic and joined_received and not starter_step_done:
                            if not starter_requested:
                                starter_requested = True
                                starter_deadline_at = now_perf + 3.0
                                await _safe_send(ws, {"type": "claim_starter_draft"})
                            elif not drafting and now_perf >= starter_deadline_at:
                                starter_step_done = True

                        # Staggered benign megaphone test (up to 10 players across run)
                        if (
                            realistic
                            and joined_received
                            and starter_step_done
                            and not megaphone_done
                            and now_perf >= megaphone_due_at
                        ):
                            if coins >= 20:
                                megaphone_done = True
                                megaphones_sent += 1
                                await _safe_send(
                                    ws,
                                    {
                                        "type": "shop_buy",
                                        "item_id": "megaphone",
                                        "text": megaphone_text,
                                    },
                                )
                            elif now_perf >= megaphone_due_at + 10.0:
                                megaphone_done = True

                        # Role behaviors once starter draft phase is settled
                        if realistic and joined_received and starter_step_done and not drafting:
                            if role_kind == "racer":
                                if (
                                    not in_match
                                    and not queued
                                    and wants_card_buy
                                    and not card_buy_done
                                    and not card_buy_inflight
                                    and not active_card
                                    and coins >= 35
                                    and not (wants_megaphone and not megaphone_done)
                                ):
                                    card_buy_inflight = True
                                    item_id = rng.choice(SHOP_CARD_ITEMS)
                                    await _safe_send(
                                        ws,
                                        {"type": "shop_buy", "item_id": item_id, "active_mode": "auto"},
                                    )
                                    await asyncio.sleep(0.08)
                                    continue

                                if not in_match and not queued and now_perf >= requeue_due_at:
                                    queued = True
                                    await _safe_send(ws, {"type": "queue", "role_pref": pref})

                            elif role_kind == "spectator":
                                active_ids = [str(r.get("room_id", "")) for r in lobby_rooms if r.get("room_id")]
                                if spectate_room_id and (
                                    now_perf >= spectate_switch_at
                                    or (active_ids and spectate_room_id not in active_ids)
                                ):
                                    other_ids = [rid for rid in active_ids if rid != spectate_room_id]
                                    if other_ids:
                                        chosen = rng.choice(other_ids)
                                        spectate_room_id = chosen
                                        spectate_switch_at = now_perf + rng.uniform(12.0, 20.0)
                                        await _safe_send(ws, {"type": "spectate", "room_id": chosen})
                                    elif active_ids and spectate_room_id not in active_ids:
                                        chosen = rng.choice(active_ids)
                                        spectate_room_id = chosen
                                        spectate_switch_at = now_perf + rng.uniform(12.0, 20.0)
                                        await _safe_send(ws, {"type": "spectate", "room_id": chosen})
                                elif not spectate_room_id and active_ids and now_perf >= spectate_retry_at:
                                    chosen = rng.choice(active_ids)
                                    spectate_room_id = chosen
                                    spectate_switch_at = now_perf + rng.uniform(12.0, 20.0)
                                    await _safe_send(ws, {"type": "spectate", "room_id": chosen})

                        if in_match:
                            seq += 1
                            key = keys_pool[seq % len(keys_pool)]
                            if realistic:
                                hit = rng.random() > 0.06
                                word_done = False
                                if hit:
                                    hits_since_word += 1
                                    if hits_since_word >= next_word_len:
                                        word_done = True
                                        hits_since_word = 0
                                        next_word_len = rng.randint(4, 6)
                                payload: dict[str, Any] = {
                                    "type": "input",
                                    "key": key,
                                    "hit": hit,
                                    "word_done": word_done,
                                    "seq": seq,
                                }
                                if (seq % 4) == 0:
                                    payload["client_ts"] = time.perf_counter()
                                if not await _safe_send(ws, payload):
                                    break
                                if (
                                    active_card
                                    and active_stock > 0
                                    and charge >= CHARGE_THRESHOLD
                                    and (now_perf - last_cast_at) >= CAST_COOLDOWN_SEC
                                ):
                                    last_cast_at = now_perf
                                    charge = 0
                                    chaos_sent += 1
                                    await _safe_send(ws, {"type": "cast_active", "card_id": active_card})
                                await asyncio.sleep(rng.uniform(0.125, 0.22))
                            else:
                                payload = {
                                    "type": "input",
                                    "key": key,
                                    "hit": rng.random() > 0.05,
                                    "word_done": (seq % 5 == 0),
                                    "seq": seq,
                                }
                                if (seq % 4) == 0:
                                    payload["client_ts"] = time.perf_counter()
                                if not await _safe_send(ws, payload):
                                    break
                                if seq == 35 and (idx % 5 == 0):
                                    chaos_sent += 1
                                    await _safe_send(ws, {"type": "cast_active", "card_id": "banana_peel"})
                                await asyncio.sleep(rng.uniform(0.14, 0.20))
                        else:
                            await asyncio.sleep(0.15)

                await asyncio.gather(_recv_loop(), _send_loop())
        except (asyncio.CancelledError, KeyboardInterrupt):
            return
        except Exception:
            async with phase_lock:
                connect_failures += 1

    screen_tasks = [asyncio.create_task(_screen_worker(i)) for i in range(max(0, screen_count))]
    player_tasks = [asyncio.create_task(_player_worker(i)) for i in range(users)]

    wait_sec = ramp_sec + match_sec + (1.0 if realistic else 2.5)
    progress_delay = min(wait_sec, ramp_sec + 2.0)
    try:
        await asyncio.wait_for(local_stop.wait(), timeout=progress_delay)
    except asyncio.TimeoutError:
        print(
            f"[progress] connected={connected_count}/{users} fail={connect_failures} "
            f"matched={matched_count} drafts={starter_drafts_completed}",
            flush=True,
        )
        remain_sec = max(0.0, wait_sec - progress_delay)
        if remain_sec > 0.0:
            try:
                await asyncio.wait_for(local_stop.wait(), timeout=remain_sec)
            except asyncio.TimeoutError:
                pass
    except (asyncio.CancelledError, KeyboardInterrupt):
        local_stop.set()

    stats_mid = await _fetch_stats()
    local_stop.set()
    await asyncio.gather(*player_tasks, *screen_tasks, return_exceptions=True)
    await asyncio.sleep(0.3)
    stats_after = await _fetch_stats()
    wall_sec = max(0.001, time.perf_counter() - stage_start)

    def _stat_int(src: dict[str, Any], key: str) -> int:
        try:
            return int(src.get(key, 0) or 0)
        except (TypeError, ValueError):
            return 0

    def _stat_float(src: dict[str, Any], key: str) -> float:
        try:
            return float(src.get(key, 0.0) or 0.0)
        except (TypeError, ValueError):
            return 0.0

    msgs_in_delta = max(0, _stat_int(stats_after, "messages_in") - _stat_int(stats_before, "messages_in"))
    msgs_out_delta = max(0, _stat_int(stats_after, "messages_out") - _stat_int(stats_before, "messages_out"))
    bytes_in_delta = max(0, _stat_int(stats_after, "bytes_in") - _stat_int(stats_before, "bytes_in"))
    bytes_out_delta = max(0, _stat_int(stats_after, "bytes_out") - _stat_int(stats_before, "bytes_out"))
    dropped_delta = max(0, _stat_int(stats_after, "dropped_frames") - _stat_int(stats_before, "dropped_frames"))
    completed_delta = max(0, _stat_int(stats_after, "completed_matches") - _stat_int(stats_before, "completed_matches"))

    tick_src = stats_mid if stats_mid else stats_after

    return {
        "run_tag": run_tag,
        "realistic": realistic,
        "target_http": http_base,
        "target_ws": ws_base,
        "users": users,
        "roles": {
            "racers": racer_count,
            "spectators": spectator_count,
            "lobby": lobby_count,
            "megaphone_assigned": len(megaphone_indices),
        },
        "screens": max(0, screen_count),
        "wall_sec": round(wall_sec, 2),
        "connected_count": connected_count,
        "connect_failures": connect_failures,
        "starter_drafts_completed": starter_drafts_completed,
        "shop_buys_ok": shop_buys_ok,
        "matched_count": matched_count,
        "match_end_count": match_end_count,
        "draft_confirmed_count": draft_confirmed_count,
        "peak_online_server": _stat_int(stats_after, "peak_online"),
        "peak_rooms_server": _stat_int(stats_after, "peak_rooms"),
        "completed_matches_delta": completed_delta,
        "room_ticks_received": room_ticks_received,
        "screen_snapshots_received": screen_snapshots_received,
        "chaos_sent": chaos_sent,
        "chaos_events_received": chaos_events_received,
        "megaphones_sent": megaphones_sent,
        "announcements_received": announcements_received,
        "ping_samples": len(ping_rtts_ms),
        "ping_p50_ms": round(_pct(ping_rtts_ms, 50.0), 2),
        "ping_p95_ms": round(_pct(ping_rtts_ms, 95.0), 2),
        "ping_p99_ms": round(_pct(ping_rtts_ms, 99.0), 2),
        "ping_max_ms": round(max(ping_rtts_ms), 2) if ping_rtts_ms else 0.0,
        "ack_samples": len(ack_rtts_ms),
        "ack_p50_ms": round(_pct(ack_rtts_ms, 50.0), 2),
        "ack_p95_ms": round(_pct(ack_rtts_ms, 95.0), 2),
        "ack_p99_ms": round(_pct(ack_rtts_ms, 99.0), 2),
        "msgs_in_per_sec": round(msgs_in_delta / wall_sec, 1),
        "msgs_out_per_sec": round(msgs_out_delta / wall_sec, 1),
        "inbound_mbps": round((bytes_in_delta * 8.0) / (wall_sec * 1_000_000.0), 3),
        "outbound_mbps": round((bytes_out_delta * 8.0) / (wall_sec * 1_000_000.0), 3),
        "dropped_frames_delta": dropped_delta,
        "server_tick_avg_ms": _stat_float(tick_src, "tick_avg_ms"),
        "server_tick_p95_ms": _stat_float(tick_src, "tick_p95_ms"),
        "server_tick_max_ms": _stat_float(tick_src, "tick_max_ms"),
        "server_tick_drift_p95_ms": _stat_float(tick_src, "tick_drift_p95_ms"),
        "server_tick_drift_max_ms": _stat_float(tick_src, "tick_drift_max_ms"),
    }


def _print_summary_table(report: dict[str, Any]) -> None:
    lines: list[str] = []
    if "stage1_static_stampede" in report:
        s1 = report["stage1_static_stampede"]
        lines.append("=== Static Stampede Summary ===")
        lines.append(
            f"users={s1['users']} files={s1['files_per_user']} "
            f"ok={s1['ok_requests']}/{s1['total_requests']} err={s1['error_requests']} "
            f"wire={s1['wire_mb']}MB ({s1['wire_per_phone_kb']}KB/phone) "
            f"load_p50={s1['page_load_p50_ms']}ms p95={s1['page_load_p95_ms']}ms p99={s1['page_load_p99_ms']}ms"
        )

    ws_rows: list[tuple[str, dict[str, Any]]] = []
    if "stepped_ws" in report and isinstance(report["stepped_ws"], list):
        for entry in report["stepped_ws"]:
            ws_rows.append((f"step_{entry.get('users', '?')}", entry))
    else:
        for key in ("stage2_ws_200", "stage3_ws_headroom"):
            if key in report and isinstance(report[key], dict):
                ws_rows.append((key, report[key]))

    if ws_rows:
        lines.append("=== Arena WS Load Summary ===")
        header = (
            f"{'Stage':<18} {'Users':>5} {'Conn':>5} {'Fail':>4} {'Draft':>5} {'Shop':>4} "
            f"{'Match':>5} {'End':>4} {'Chaos(s/r)':>10} {'Mega(s/r)':>9} "
            f"{'Ping50/95/99/Max':>22} {'Ack95':>6} {'Tick95':>6} {'Drift95':>7} {'Drop':>5} {'In/OutMbps':>11}"
        )
        lines.append(header)
        lines.append("-" * len(header))
        for name, row in ws_rows:
            chaos_sr = f"{row.get('chaos_sent', 0)}/{row.get('chaos_events_received', 0)}"
            mega_sr = f"{row.get('megaphones_sent', 0)}/{row.get('announcements_received', 0)}"
            ping_str = (
                f"{row.get('ping_p50_ms', 0):.0f}/{row.get('ping_p95_ms', 0):.0f}/"
                f"{row.get('ping_p99_ms', 0):.0f}/{row.get('ping_max_ms', 0):.0f}"
            )
            mbps_str = f"{row.get('inbound_mbps', 0):.2f}/{row.get('outbound_mbps', 0):.2f}"
            lines.append(
                f"{name:<18} {row.get('users', 0):>5} {row.get('connected_count', 0):>5} "
                f"{row.get('connect_failures', 0):>4} {row.get('starter_drafts_completed', 0):>5} "
                f"{row.get('shop_buys_ok', 0):>4} {row.get('matched_count', 0):>5} "
                f"{row.get('match_end_count', 0):>4} {chaos_sr:>10} {mega_sr:>9} "
                f"{ping_str:>22} {row.get('ack_p95_ms', 0):>6.1f} {row.get('server_tick_p95_ms', 0):>6.2f} "
                f"{row.get('server_tick_drift_p95_ms', 0):>7.2f} {row.get('dropped_frames_delta', 0):>5} "
                f"{mbps_str:>11}"
            )
    if lines:
        print("\n".join(lines))
        print()


async def main_async(args: argparse.Namespace) -> dict[str, Any]:
    repo_root = Path(__file__).resolve().parents[2]
    verify_ssl = not bool(args.no_verify_ssl)
    run_duration = float(args.duration) if float(args.duration) > 0.0 else float(args.match_sec)
    steps = _parse_steps(args.steps) if args.steps.strip() else []

    static_target = (args.static_url or args.base_url).rstrip("/")
    api_target = (args.api_url or args.base_url).rstrip("/")

    report: dict[str, Any] = {
        "logical_cpus": psutil.cpu_count(logical=True),
        "physical_cpus": psutil.cpu_count(logical=False),
        "total_ram_gb": round(psutil.virtual_memory().total / (1024.0 ** 3), 2),
        "workers": 1,
        "realistic": bool(args.realistic),
        "verify_ssl": verify_ssl,
    }

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    try:
        loop.add_signal_handler(signal.SIGINT, stop_event.set)
    except (NotImplementedError, RuntimeError):
        pass

    async def _run_with_target(fn, *, explicit_http: str) -> Any:
        if explicit_http:
            http_base = explicit_http.rstrip("/")
            ws_base = _http_to_ws(http_base)
            return await fn(http_base, ws_base, None)

        srv = ServerProcess(port=args.port, cwd=repo_root)
        await srv.start()
        try:
            await asyncio.sleep(0.3)
            srv.reset_samples()
            return await fn(srv.http_base, srv.ws_base, srv)
        finally:
            await srv.stop()

    async def _stage1(http_base: str, _ws_base: str, srv: ServerProcess | None) -> dict[str, Any]:
        print(f"[Stage 1] Running {args.users}-user static stampede ({len(STATIC_PATHS)} files/user) -> {http_base}...", flush=True)
        data = await run_static_stampede(http_base, args.users, verify_ssl=verify_ssl)
        if srv is not None:
            data["server_resources"] = srv.read_resource_summary()
        return data

    def _make_ws_stage_fn(label: str, user_count: int, duration_sec: float, ramp: float):
        async def _stage(http_base: str, ws_base: str, srv: ServerProcess | None) -> dict[str, Any]:
            mode_label = "realistic" if args.realistic else "legacy"
            print(
                f"[{label}] Running {user_count}-player {duration_sec:.1f}s WS soak "
                f"({mode_label}, ramp={ramp:.1f}s, screens={args.screens}) -> {ws_base}...",
                flush=True,
            )
            data = await run_ws_stage(
                http_base,
                ws_base,
                users=user_count,
                match_sec=duration_sec,
                screen_count=args.screens,
                ramp_sec=ramp,
                realistic=bool(args.realistic),
                verify_ssl=verify_ssl,
                stop_event=stop_event,
            )
            if srv is not None:
                data["server_resources"] = srv.read_resource_summary()
            return data

        return _stage

    if not args.skip_static:
        report["stage1_static_stampede"] = await _run_with_target(_stage1, explicit_http=static_target)

    if steps:
        stepped_results: list[dict[str, Any]] = []
        for idx, count in enumerate(steps):
            if stop_event.is_set():
                break
            res = await _run_with_target(
                _make_ws_stage_fn(f"Step {idx + 1}/{len(steps)}", count, run_duration, args.ramp_sec),
                explicit_http=api_target,
            )
            stepped_results.append(res)
            if idx + 1 < len(steps) and not stop_event.is_set() and api_target:
                await asyncio.sleep(2.0)
        report["stepped_ws"] = stepped_results
    else:
        if not stop_event.is_set():
            report["stage2_ws_200"] = await _run_with_target(
                _make_ws_stage_fn("Stage 2", args.users, run_duration, args.ramp_sec),
                explicit_http=api_target,
            )
        if not args.skip_headroom and not stop_event.is_set():
            headroom_sec = float(args.duration) if float(args.duration) > 0.0 else 12.0
            report["stage3_ws_headroom"] = await _run_with_target(
                _make_ws_stage_fn("Stage 3", args.headroom_users, headroom_sec, max(args.ramp_sec, 2.5)),
                explicit_http=api_target,
            )

    return report


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Arena realistic classroom concurrency load test.")
    parser.add_argument("--spawn", action="store_true", default=True, help="Spawn isolated local uvicorn.")
    parser.add_argument("--base-url", type=str, default="", help="Target existing server instead of spawning.")
    parser.add_argument("--static-url", type=str, default="", help="Static host URL (defaults to --base-url or spawned).")
    parser.add_argument("--api-url", type=str, default="", help="API/WS host URL (defaults to --base-url or spawned).")
    parser.add_argument("--port", type=int, default=18765, help="Port for isolated spawned uvicorn.")
    parser.add_argument("--users", type=int, default=200, help="Primary concurrent player count.")
    parser.add_argument("--headroom-users", type=int, default=300, help="Headroom test player count.")
    parser.add_argument("--match-sec", type=float, default=20.0, help="Primary WS match duration seconds.")
    parser.add_argument("--duration", type=float, default=0.0, help="Sustained WS soak duration override seconds.")
    parser.add_argument("--ramp-sec", type=float, default=5.0, help="Staggered WS connection ramp seconds.")
    parser.add_argument("--screens", type=int, default=1, help="Number of /ws/arena/screen observers.")
    parser.add_argument("--steps", type=str, default="", help="Comma-separated stepped WS user counts, e.g. 100,200,300.")
    parser.add_argument("--skip-static", action="store_true", help="Skip Stage 1 static stampede.")
    parser.add_argument("--skip-headroom", action="store_true", help="Skip Stage 3 headroom run.")
    parser.add_argument("--no-verify-ssl", action="store_true", help="Disable TLS certificate verification.")
    parser.add_argument("--realistic", dest="realistic", action="store_true", default=True, help="Enable realistic classroom player mix (default).")
    parser.add_argument("--legacy-mode", dest="realistic", action="store_false", help="Use legacy all-racer mode without starter draft/shop.")
    parser.add_argument("--out", type=str, default="", help="Optional path to write JSON report.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    try:
        report = asyncio.run(main_async(args))
    except KeyboardInterrupt:
        print("\nLoad test interrupted cleanly.")
        return
    _print_summary_table(report)
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
