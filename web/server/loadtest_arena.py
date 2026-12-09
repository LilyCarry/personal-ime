"""End-to-end 200-player (+300 headroom) load test for Houde Avenue Arena."""

from __future__ import annotations

import argparse
import asyncio
import gzip
import json
import math
from pathlib import Path
import random
import subprocess
import sys
import time
from typing import Any

import aiohttp
import psutil
import websockets

STATIC_PATHS = [
    "/arena",
    "/static/css/arena.css",
    "/static/js/arena_entry.js",
    "/static/arena/art/map_adapter.js",
    "/static/arena/art/track_renderer.js",
    "/static/arena/art/primitives.js",
    "/static/arena/art/spline.js",
    "/static/arena/art/landmarks.js",
    "/static/arena/art/characters.js",
    "/static/arena/art/props.js",
    "/static/arena/art/card_vfx.js",
    "/static/arena/logic/draft_roller.js",
    "/static/arena/logic/human_ai.js",
    "/static/arena/config/rules.json",
    "/static/arena/config/cards.json",
    "/static/arena/config/drop_rates.json",
    "/static/arena/config/map_houde.json",
    "/static/arena/config/theme.json",
]


def _pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((p / 100.0) * len(ordered))) - 1))
    return float(ordered[idx])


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


async def run_static_stampede(http_base: str, users: int) -> dict[str, Any]:
    connector = aiohttp.TCPConnector(limit=users * 2)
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
    screen_count: int = 2,
    ramp_sec: float = 2.0,
) -> dict[str, Any]:
    ping_rtts_ms: list[float] = []
    ack_rtts_ms: list[float] = []
    connect_failures = 0
    connected_count = 0
    matched_count = 0
    match_end_count = 0
    draft_confirmed_count = 0
    room_ticks_received = 0
    screen_snapshots_received = 0
    chaos_sent = 0

    stop_event = asyncio.Event()
    phase_lock = asyncio.Lock()

    async def _fetch_stats() -> dict[str, Any]:
        async with aiohttp.ClientSession() as sess:
            async with sess.get(f"{http_base}/api/arena/stats", timeout=aiohttp.ClientTimeout(total=5.0)) as resp:
                return await resp.json()

    stats_before = await _fetch_stats()

    async def _screen_worker(idx: int) -> None:
        nonlocal screen_snapshots_received
        try:
            async with websockets.connect(f"{ws_base}/ws/arena/screen", open_timeout=10.0) as ws:
                while not stop_event.is_set():
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.6)
                        msg = json.loads(raw)
                        if msg.get("type") == "screen_snapshot":
                            screen_snapshots_received += 1
                    except asyncio.TimeoutError:
                        continue
        except Exception:
            return

    async def _player_worker(idx: int) -> None:
        nonlocal connect_failures, connected_count, matched_count, match_end_count, draft_confirmed_count
        nonlocal room_ticks_received, chaos_sent
        rng = random.Random(1000 + idx)
        # Stagger joins smoothly across ramp_sec
        await asyncio.sleep((idx / max(1, users)) * ramp_sec)
        pid = f"lt_u_{idx:03d}"
        nick = f"压测{idx:03d}"
        pref = "police" if (idx % 2 == 0) else "thief"
        in_match = False
        draft_sent = False
        keys_pool = "abcdefghijklmnopqrstuvwxyz"

        try:
            async with websockets.connect(
                f"{ws_base}/ws/arena",
                open_timeout=12.0,
                ping_interval=None,
                max_queue=64,
            ) as ws:
                async with phase_lock:
                    connected_count += 1

                await ws.send(json.dumps({"type": "join", "player_id": pid, "nickname": nick, "role_pref": pref}))
                await ws.send(json.dumps({"type": "queue", "role_pref": pref}))

                async def _recv_loop() -> None:
                    nonlocal matched_count, match_end_count, draft_confirmed_count
                    nonlocal room_ticks_received, in_match, draft_sent
                    while not stop_event.is_set():
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.5)
                        except asyncio.TimeoutError:
                            continue
                        except Exception:
                            break
                        msg = json.loads(raw)
                        mtype = msg.get("type")
                        now_perf = time.perf_counter()
                        if mtype == "match_found":
                            in_match = True
                            draft_sent = False
                            matched_count += 1
                        elif mtype == "room_tick":
                            room_ticks_received += 1
                        elif mtype == "pong" and msg.get("client_ts") is not None:
                            ping_rtts_ms.append((now_perf - float(msg["client_ts"])) * 1000.0)
                        elif mtype == "ack" and msg.get("client_ts") is not None:
                            ack_rtts_ms.append((now_perf - float(msg["client_ts"])) * 1000.0)
                        elif mtype == "match_end":
                            in_match = False
                            match_end_count += 1
                            opts = msg.get("draft_options") or []
                            if not draft_sent:
                                draft_sent = True
                                pick_id = opts[0]["id"] if opts else "skip"
                                await asyncio.sleep(rng.uniform(0.05, 0.25))
                                await ws.send(json.dumps({"type": "draft_pick", "card_id": pick_id}))
                        elif mtype == "draft_confirmed":
                            draft_confirmed_count += 1

                async def _send_loop() -> None:
                    nonlocal chaos_sent
                    seq = 0
                    last_ping = time.perf_counter()
                    while not stop_event.is_set():
                        now_perf = time.perf_counter()
                        if (now_perf - last_ping) >= 2.0:
                            last_ping = now_perf
                            await ws.send(json.dumps({"type": "ping", "client_ts": now_perf}))
                        if in_match:
                            seq += 1
                            key = keys_pool[seq % len(keys_pool)]
                            payload: dict[str, Any] = {
                                "type": "input",
                                "key": key,
                                "hit": rng.random() > 0.05,
                                "word_done": (seq % 5 == 0),
                                "seq": seq,
                            }
                            if (seq % 4) == 0:
                                payload["client_ts"] = time.perf_counter()
                            await ws.send(json.dumps(payload))
                            if seq == 35 and (idx % 5 == 0):
                                chaos_sent += 1
                                await ws.send(json.dumps({"type": "cast_active", "card_id": "banana_peel"}))
                            await asyncio.sleep(rng.uniform(0.14, 0.20))
                        else:
                            await asyncio.sleep(0.15)

                await asyncio.gather(_recv_loop(), _send_loop())
        except Exception:
            async with phase_lock:
                connect_failures += 1

    t0 = time.perf_counter()
    screen_tasks = [asyncio.create_task(_screen_worker(i)) for i in range(screen_count)]
    player_tasks = [asyncio.create_task(_player_worker(i)) for i in range(users)]

    # Wait through ramp + full match duration + short draft window
    await asyncio.sleep(ramp_sec + match_sec + 2.5)
    stats_mid = await _fetch_stats()
    stop_event.set()
    await asyncio.gather(*player_tasks, *screen_tasks, return_exceptions=True)
    await asyncio.sleep(0.3)
    stats_after = await _fetch_stats()
    wall_sec = max(0.001, time.perf_counter() - t0)

    msgs_in_delta = max(0, int(stats_after["messages_in"]) - int(stats_before["messages_in"]))
    msgs_out_delta = max(0, int(stats_after["messages_out"]) - int(stats_before["messages_out"]))
    bytes_in_delta = max(0, int(stats_after["bytes_in"]) - int(stats_before["bytes_in"]))
    bytes_out_delta = max(0, int(stats_after["bytes_out"]) - int(stats_before["bytes_out"]))
    dropped_delta = max(0, int(stats_after["dropped_frames"]) - int(stats_before["dropped_frames"]))

    return {
        "users": users,
        "screens": screen_count,
        "wall_sec": round(wall_sec, 2),
        "connected_count": connected_count,
        "connect_failures": connect_failures,
        "matched_count": matched_count,
        "match_end_count": match_end_count,
        "draft_confirmed_count": draft_confirmed_count,
        "peak_online_server": int(stats_after["peak_online"]),
        "peak_rooms_server": int(stats_after["peak_rooms"]),
        "completed_matches_delta": int(stats_after["completed_matches"]) - int(stats_before["completed_matches"]),
        "room_ticks_received": room_ticks_received,
        "screen_snapshots_received": screen_snapshots_received,
        "chaos_sent": chaos_sent,
        "ping_samples": len(ping_rtts_ms),
        "ping_p50_ms": round(_pct(ping_rtts_ms, 50.0), 2),
        "ping_p95_ms": round(_pct(ping_rtts_ms, 95.0), 2),
        "ping_p99_ms": round(_pct(ping_rtts_ms, 99.0), 2),
        "ping_max_ms": round(max(ping_rtts_ms), 2) if ping_rtts_ms else 0.0,
        "ack_p50_ms": round(_pct(ack_rtts_ms, 50.0), 2),
        "ack_p95_ms": round(_pct(ack_rtts_ms, 95.0), 2),
        "ack_p99_ms": round(_pct(ack_rtts_ms, 99.0), 2),
        "msgs_in_per_sec": round(msgs_in_delta / wall_sec, 1),
        "msgs_out_per_sec": round(msgs_out_delta / wall_sec, 1),
        "inbound_mbps": round((bytes_in_delta * 8.0) / (wall_sec * 1_000_000.0), 3),
        "outbound_mbps": round((bytes_out_delta * 8.0) / (wall_sec * 1_000_000.0), 3),
        "dropped_frames_delta": dropped_delta,
        "server_tick_avg_ms": float(stats_mid["tick_avg_ms"]),
        "server_tick_p95_ms": float(stats_mid["tick_p95_ms"]),
        "server_tick_max_ms": float(stats_mid["tick_max_ms"]),
        "server_tick_drift_p95_ms": float(stats_mid["tick_drift_p95_ms"]),
        "server_tick_drift_max_ms": float(stats_mid["tick_drift_max_ms"]),
    }


async def main_async(args: argparse.Namespace) -> dict[str, Any]:
    repo_root = Path(__file__).resolve().parents[2]
    report: dict[str, Any] = {
        "logical_cpus": psutil.cpu_count(logical=True),
        "physical_cpus": psutil.cpu_count(logical=False),
        "total_ram_gb": round(psutil.virtual_memory().total / (1024.0 ** 3), 2),
        "workers": 1,
    }

    async def _run_with_fresh_server(fn) -> Any:
        if args.base_url:
            http_base = args.base_url.rstrip("/")
            ws_base = http_base.replace("https://", "wss://").replace("http://", "ws://")
            res = await fn(http_base, ws_base, None)
            return res

        srv = ServerProcess(port=args.port, cwd=repo_root)
        await srv.start()
        try:
            await asyncio.sleep(0.3)
            srv.reset_samples()
            return await fn(srv.http_base, srv.ws_base, srv)
        finally:
            await srv.stop()

    async def _stage1(http_base: str, _ws_base: str, srv: ServerProcess | None) -> dict[str, Any]:
        print(f"[Stage 1] Running {args.users}-user static stampede ({len(STATIC_PATHS)} files/user)...")
        data = await run_static_stampede(http_base, args.users)
        if srv is not None:
            data["server_resources"] = srv.read_resource_summary()
        return data

    async def _stage2(http_base: str, ws_base: str, srv: ServerProcess | None) -> dict[str, Any]:
        print(f"[Stage 2] Running {args.users}-player full {args.match_sec}s WS match + draft...")
        data = await run_ws_stage(
            http_base,
            ws_base,
            users=args.users,
            match_sec=args.match_sec,
            screen_count=2,
            ramp_sec=2.0,
        )
        if srv is not None:
            data["server_resources"] = srv.read_resource_summary()
        return data

    async def _stage3(http_base: str, ws_base: str, srv: ServerProcess | None) -> dict[str, Any]:
        print(f"[Stage 3] Running {args.headroom_users}-player WS headroom test (12s sustained)...")
        data = await run_ws_stage(
            http_base,
            ws_base,
            users=args.headroom_users,
            match_sec=12.0,
            screen_count=2,
            ramp_sec=2.5,
        )
        if srv is not None:
            data["server_resources"] = srv.read_resource_summary()
        return data

    report["stage1_static_stampede"] = await _run_with_fresh_server(_stage1)
    report["stage2_ws_200"] = await _run_with_fresh_server(_stage2)
    if not args.skip_headroom:
        report["stage3_ws_headroom"] = await _run_with_fresh_server(_stage3)

    return report


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Arena 200-user concurrency load test.")
    parser.add_argument("--spawn", action="store_true", default=True, help="Spawn isolated local uvicorn.")
    parser.add_argument("--base-url", type=str, default="", help="Target existing server instead of spawning.")
    parser.add_argument("--port", type=int, default=18765, help="Port for isolated spawned uvicorn.")
    parser.add_argument("--users", type=int, default=200, help="Primary concurrent player count.")
    parser.add_argument("--headroom-users", type=int, default=300, help="Headroom test player count.")
    parser.add_argument("--match-sec", type=float, default=20.0, help="Primary WS match duration seconds.")
    parser.add_argument("--skip-headroom", action="store_true", help="Skip Stage 3 headroom run.")
    parser.add_argument("--out", type=str, default="", help="Optional path to write JSON report.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    report = asyncio.run(main_async(args))
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
