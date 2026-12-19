"""FastAPI application for the personal-ime live typing race leaderboard."""

from __future__ import annotations

import asyncio
from collections import deque
from contextlib import asynccontextmanager
from difflib import SequenceMatcher
import math
import os
import secrets
import time
from pathlib import Path
from typing import Any

from fastapi import Body, Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from profiler.rules_schema import export_catalog
from web.server.arena_hub import ArenaHub
from web.server.deepseek_client import analyze_typing_style_async, close_async_client
from web.server.moderation import sanitize_text
from web.server.storage import LeaderboardStorage

DEFAULT_STATIC_DIR = Path(__file__).resolve().parents[1] / "static"
MAX_WS_FRAME_BYTES = 4096
ADMIN_FAIL_MAX = 10
ADMIN_FAIL_WINDOW_SEC = 60.0


class CachedStaticFiles(StaticFiles):
    """StaticFiles subclass applying immutable caching for versioned assets."""

    async def get_response(self, path: str, scope: Any) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code in (200, 206, 304):
            qs = scope.get("query_string", b"")
            has_v = False
            if qs:
                for part in qs.split(b"&"):
                    if part.startswith(b"v=") or part == b"v":
                        has_v = True
                        break
            if has_v:
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            else:
                norm_path = path.replace("\\", "/").lstrip("/")
                if norm_path.startswith("arena/config/") and norm_path.endswith(".json"):
                    response.headers["Cache-Control"] = "no-cache"
                else:
                    response.headers["Cache-Control"] = "public, max-age=300"
        return response


class AnalyzeRequest(BaseModel):
    """Request payload for POST /api/analyze."""

    nickname: str = Field(..., min_length=1, max_length=32)
    target_text: str = Field(..., min_length=1, max_length=256)
    typed_input: str = Field(..., max_length=256)
    duration_sec: float = Field(..., gt=0, le=3600, allow_inf_nan=False)
    target_pinyin: str = Field(default="", max_length=512)
    backspaces: int = Field(default=0, ge=0, le=10000)
    cpm: float | None = Field(default=None, ge=0.0, le=2000.0, allow_inf_nan=False)
    # Keep upper bound clamped in _compute_metrics to preserve legacy tests/test_web_analyze.py behavior (accuracy=120 -> 100)
    accuracy: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    score: float | None = Field(default=None, ge=0.0, le=10000.0, allow_inf_nan=False)
    elapsed_sec: float | None = Field(default=None, ge=0.0, le=3600.0, allow_inf_nan=False)


def _compute_metrics(payload: AnalyzeRequest) -> tuple[float, float, float]:
    """Compute or clamp cpm, accuracy, and composite score."""
    if payload.cpm is not None:
        cpm = round(min(2000.0, max(0.0, float(payload.cpm))), 1)
    else:
        char_count = len(payload.target_text.strip()) or len(payload.typed_input.strip())
        cpm = round(min(2000.0, char_count / (max(float(payload.duration_sec), 0.1) / 60.0)), 1)

    if payload.accuracy is not None:
        accuracy = round(min(100.0, max(0.0, float(payload.accuracy))), 1)
    else:
        reference = payload.target_pinyin.strip().lower() or payload.target_text.strip().lower()
        typed = payload.typed_input.strip().lower()
        ratio = SequenceMatcher(None, reference, typed).ratio() if reference else 0.0
        accuracy = round(min(100.0, max(0.0, ratio * 100.0)), 1)

    if payload.score is not None:
        score = round(min(10000.0, max(0.0, float(payload.score))), 1)
    else:
        score = round(min(10000.0, cpm * (accuracy / 100.0)), 1)
    return cpm, accuracy, score


def _parse_cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "*").strip()
    if not raw or raw == "*":
        return ["*"]
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


def _verify_admin_token(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> None:
    expected_token = os.getenv("ADMIN_TOKEN", "").strip()
    if not expected_token:
        raise HTTPException(
            status_code=503,
            detail="ADMIN_TOKEN is not configured on the server.",
        )

    failures: dict[str, deque[float]] = getattr(request.app.state, "admin_failures", None)
    if failures is None:
        failures = {}
        request.app.state.admin_failures = failures
    client_ip = request.client.host if request.client and request.client.host else "unknown"
    now = time.monotonic()
    bucket = failures.get(client_ip)
    if bucket is not None:
        while bucket and (now - bucket[0]) >= ADMIN_FAIL_WINDOW_SEC:
            bucket.popleft()
        if not bucket:
            failures.pop(client_ip, None)
            bucket = None
        elif len(bucket) >= ADMIN_FAIL_MAX:
            raise HTTPException(
                status_code=429,
                detail="Too many invalid admin attempts",
            )

    def _record_failure() -> None:
        b = failures.setdefault(client_ip, deque())
        b.append(now)

    if not x_admin_token:
        _record_failure()
        raise HTTPException(
            status_code=401,
            detail="Missing X-Admin-Token header.",
        )
    if not secrets.compare_digest(x_admin_token, expected_token):
        _record_failure()
        raise HTTPException(
            status_code=403,
            detail="Invalid admin token.",
        )
    failures.pop(client_ip, None)


class CreateBotRequest(BaseModel):
    nickname: str = Field(default="", max_length=16)
    role_pref: str = "auto"
    skill_cps: float = Field(default=5.5, ge=2.0, le=10.0)
    typo_rate: float = Field(default=0.06, ge=0.0, le=0.25)
    persona: str = "balanced"
    auto_queue: bool = True
    count: int = Field(default=1, ge=1, le=20)


class SimulateDraftRequest(BaseModel):
    pool_name: str = "winner"
    iterations: int = Field(default=1000, ge=100, le=5000)
    in_bottom_half: bool = False
    lose_streak: int = Field(default=0, ge=0)
    win_streak: int = Field(default=0, ge=0)
    rounds_since_ssr: int = Field(default=0, ge=0)


class AdminPlayerUpdateRequest(BaseModel):
    nickname: str | None = None
    score: int | None = None
    coins: int | None = None
    bounty_coins: int | None = None
    wins: int | None = None
    losses: int | None = None
    win_streak: int | None = None
    reset_deck: bool | None = None
    passives: dict[str, int] | None = None
    active_card: str | None = None
    active_stock: int | None = None
    next_match_buffs: list[str] | None = None


class AdminAnnouncementRequest(BaseModel):
    text: str = ""
    sender: str = "系统广播"
    kind: str = "megaphone"


class MegaphoneSettingsRequest(BaseModel):
    muted: bool | None = None
    cooldown_sec: float | None = None


def create_app(
    *,
    db_path: str | Path | None = None,
    static_dir: str | Path | None = None,
) -> FastAPI:
    """Create and configure the FastAPI leaderboard application."""

    resolved_static = Path(static_dir) if static_dir is not None else DEFAULT_STATIC_DIR
    arena_hub = ArenaHub(config_dir=resolved_static / "arena" / "config")

    @asynccontextmanager
    async def _lifespan(_app: FastAPI):  # noqa: ANN202
        await arena_hub.start()
        try:
            yield
        finally:
            await arena_hub.stop()
            await close_async_client()

    app = FastAPI(
        title="Personal-IME Leaderboard API",
        version="0.2.0",
        description="Realtime typing race leaderboard and static hosting backend.",
        lifespan=_lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    if os.environ.get("DISABLE_APP_GZIP", "").strip().lower() not in ("1", "true", "yes"):
        app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=5)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_parse_cors_origins(),
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    storage = LeaderboardStorage(db_path=db_path)
    app.state.storage = storage
    app.state.static_dir = resolved_static
    app.state.arena_hub = arena_hub
    app.state.admin_failures = {}

    def _sanitize_json_value(val: Any) -> Any:
        if isinstance(val, float) and not math.isfinite(val):
            return str(val)
        if isinstance(val, dict):
            return {k: _sanitize_json_value(v) for k, v in val.items()}
        if isinstance(val, list):
            return [_sanitize_json_value(v) for v in val]
        if isinstance(val, tuple):
            return [_sanitize_json_value(v) for v in val]
        return val

    @app.exception_handler(RequestValidationError)
    async def _validation_exception_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": _sanitize_json_value(exc.errors())})

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/arena/stats")
    async def get_arena_stats() -> dict[str, Any]:
        return arena_hub.get_stats()

    @app.get("/api/arena/public-config")
    async def get_arena_public_config() -> Response:
        return Response(
            content=arena_hub.get_public_config_bytes(),
            media_type="application/json",
            headers={"Cache-Control": "no-cache"},
        )

    @app.websocket("/ws/arena")
    async def ws_arena_player(websocket: WebSocket) -> None:
        await arena_hub.handle_player_ws(websocket, max_frame_bytes=MAX_WS_FRAME_BYTES)

    @app.websocket("/ws/arena/screen")
    async def ws_arena_screen(websocket: WebSocket) -> None:
        await arena_hub.handle_screen_ws(websocket, max_frame_bytes=MAX_WS_FRAME_BYTES)

    @app.get("/api/leaderboard")
    async def get_leaderboard(
        limit: int = Query(default=30, ge=1, le=200),
    ) -> dict[str, Any]:
        return await asyncio.to_thread(storage.get_leaderboard, limit=limit, recent_limit=10)

    @app.get("/api/rules/catalog")
    async def get_rules_catalog() -> list[dict[str, Any]]:
        return export_catalog()

    @app.post("/api/analyze")
    async def analyze_race(payload: AnalyzeRequest) -> dict[str, Any]:
        clean_nick = sanitize_text(payload.nickname, 32)
        if not clean_nick:
            raise HTTPException(status_code=422, detail="Nickname cannot be empty.")
        allowed_nick, _nick_cat = arena_hub.moderator.check_text(clean_nick, scope="nickname")
        if not allowed_nick:
            raise HTTPException(status_code=400, detail="Nickname contains disallowed content.")
        cpm, accuracy, score = _compute_metrics(payload)
        analysis = await analyze_typing_style_async(
            target_text=payload.target_text,
            target_pinyin=payload.target_pinyin,
            typed_input=payload.typed_input,
            duration_sec=payload.duration_sec,
            cpm=cpm,
            accuracy=accuracy,
            backspaces=payload.backspaces,
        )
        record = await asyncio.to_thread(
            storage.add_record,
            nickname=clean_nick,
            cpm=cpm,
            accuracy=accuracy,
            score=score,
            title=analysis.title,
            comment=analysis.comment,
            rules=analysis.rules,
        )
        return {
            "record": record,
            "rank": int(record.get("rank", 1)),
            "rime_yaml": analysis.rime_yaml,
            "rule_reasons": analysis.rule_reasons,
            "fallback": analysis.fallback,
        }

    @app.post("/api/reset", dependencies=[Depends(_verify_admin_token)])
    async def reset_leaderboard() -> dict[str, Any]:
        deleted = await asyncio.to_thread(storage.reset)
        return {"ok": True, "deleted": deleted}

    @app.get("/api/arena/admin/auth", dependencies=[Depends(_verify_admin_token)])
    async def admin_auth_check() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/api/arena/admin/overview", dependencies=[Depends(_verify_admin_token)])
    async def admin_overview() -> dict[str, Any]:
        overview = arena_hub.get_admin_overview()
        overview["legacy_leaderboard"] = await asyncio.to_thread(
            storage.get_leaderboard, limit=50, recent_limit=15
        )
        return overview

    @app.get("/api/arena/admin/bots", dependencies=[Depends(_verify_admin_token)])
    async def admin_list_bots() -> dict[str, Any]:
        return {"bots": arena_hub.list_bots()}

    @app.post("/api/arena/admin/bots", dependencies=[Depends(_verify_admin_token)])
    async def admin_create_bots(payload: CreateBotRequest) -> dict[str, Any]:
        created = arena_hub.create_bots(
            nickname=payload.nickname,
            role_pref=payload.role_pref,
            skill_cps=payload.skill_cps,
            typo_rate=payload.typo_rate,
            persona=payload.persona,
            auto_queue=payload.auto_queue,
            count=payload.count,
        )
        return {"ok": True, "created": created, "bots": arena_hub.list_bots()}

    @app.patch("/api/arena/admin/bots/{bot_id}", dependencies=[Depends(_verify_admin_token)])
    async def admin_update_bot(bot_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        try:
            updated = arena_hub.update_bot(bot_id, payload)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Bot {bot_id} not found.")
        return {"ok": True, "bot": updated}

    @app.delete("/api/arena/admin/bots/{bot_id}", dependencies=[Depends(_verify_admin_token)])
    async def admin_delete_bot(bot_id: str) -> dict[str, Any]:
        if not arena_hub.delete_bot(bot_id):
            raise HTTPException(status_code=404, detail=f"Bot {bot_id} not found.")
        return {"ok": True}

    @app.post("/api/arena/admin/bots/clear", dependencies=[Depends(_verify_admin_token)])
    async def admin_clear_bots() -> dict[str, Any]:
        removed = arena_hub.clear_bots()
        return {"ok": True, "removed": removed}

    @app.put("/api/arena/admin/warmup", dependencies=[Depends(_verify_admin_token)])
    async def admin_update_warmup(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        try:
            state = arena_hub.update_warmup_settings(payload)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"ok": True, "warmup": state}

    @app.post("/api/arena/admin/warmup/trigger", dependencies=[Depends(_verify_admin_token)])
    async def admin_trigger_warmup() -> dict[str, Any]:
        return arena_hub.trigger_warmup_now()

    @app.post("/api/arena/admin/warmup/clear", dependencies=[Depends(_verify_admin_token)])
    async def admin_clear_warmup() -> dict[str, Any]:
        return arena_hub.clear_warmup()

    @app.post("/api/arena/admin/warmup/preview-all", dependencies=[Depends(_verify_admin_token)])
    async def admin_preview_warmup_all() -> dict[str, Any]:
        return arena_hub.preview_warmup_all_events()

    @app.post("/api/arena/admin/warmup/reset-all", dependencies=[Depends(_verify_admin_token)])
    async def admin_reset_warmup_all() -> dict[str, Any]:
        return arena_hub.reset_warmup_all()

    @app.patch("/api/arena/admin/players/{player_id}", dependencies=[Depends(_verify_admin_token)])
    async def admin_update_player(player_id: str, payload: AdminPlayerUpdateRequest) -> dict[str, Any]:
        updated = arena_hub.update_player(player_id, payload.model_dump(exclude_unset=True))
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Player {player_id} not found.")
        return {"ok": True, "player": updated}

    @app.delete("/api/arena/admin/players/{player_id}", dependencies=[Depends(_verify_admin_token)])
    async def admin_delete_player(player_id: str) -> dict[str, Any]:
        if not arena_hub.delete_player(player_id):
            raise HTTPException(status_code=404, detail=f"Player {player_id} not found.")
        return {"ok": True}

    @app.get("/api/arena/admin/announcements", dependencies=[Depends(_verify_admin_token)])
    async def admin_list_announcements() -> dict[str, Any]:
        return arena_hub.list_announcements()

    @app.post("/api/arena/admin/announcements", dependencies=[Depends(_verify_admin_token)])
    async def admin_send_announcement(payload: AdminAnnouncementRequest) -> dict[str, Any]:
        try:
            item = arena_hub.admin_send_announcement(
                text=payload.text,
                sender=payload.sender,
                kind=payload.kind,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "item": item, **arena_hub.list_announcements()}

    @app.post("/api/arena/admin/announcements/clear", dependencies=[Depends(_verify_admin_token)])
    async def admin_clear_announcements() -> dict[str, Any]:
        removed = arena_hub.clear_announcements()
        return {"ok": True, "removed": removed, **arena_hub.list_announcements()}

    @app.put("/api/arena/admin/announcements/settings", dependencies=[Depends(_verify_admin_token)])
    async def admin_update_megaphone_settings(payload: MegaphoneSettingsRequest) -> dict[str, Any]:
        try:
            settings = arena_hub.update_megaphone_settings(
                muted=payload.muted,
                cooldown_sec=payload.cooldown_sec,
            )
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"ok": True, **settings}

    @app.delete("/api/arena/admin/announcements/{announcement_id}", dependencies=[Depends(_verify_admin_token)])
    async def admin_delete_announcement(announcement_id: int) -> dict[str, Any]:
        if not arena_hub.delete_announcement(announcement_id):
            raise HTTPException(status_code=404, detail=f"Announcement {announcement_id} not found.")
        return {"ok": True, **arena_hub.list_announcements()}

    @app.post("/api/arena/admin/leaderboard/reset", dependencies=[Depends(_verify_admin_token)])
    async def admin_reset_leaderboard(payload: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
        target = str(payload.get("target", "arena"))
        if target not in ("arena", "legacy", "all"):
            raise HTTPException(status_code=422, detail="target must be 'arena', 'legacy', or 'all'.")
        keep_bots = bool(payload.get("keep_bots", True))
        res: dict[str, Any] = {"ok": True, "target": target}
        if target in ("arena", "all"):
            res["arena"] = arena_hub.reset_arena_leaderboard(keep_bots=keep_bots)
        if target in ("legacy", "all"):
            res["legacy_deleted"] = await asyncio.to_thread(storage.reset)
        return res

    @app.get("/api/arena/admin/config", dependencies=[Depends(_verify_admin_token)])
    async def admin_get_config() -> dict[str, Any]:
        return arena_hub.get_config()

    @app.put("/api/arena/admin/config/drop-rates", dependencies=[Depends(_verify_admin_token)])
    async def admin_put_drop_rates(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        data = payload.get("drop_rates", payload)
        persist = bool(payload.get("persist", True))
        try:
            res = arena_hub.update_drop_rates(data, persist=persist)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"ok": True, **res}

    @app.put("/api/arena/admin/config/cards", dependencies=[Depends(_verify_admin_token)])
    async def admin_put_cards(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        data = payload.get("cards", [])
        persist = bool(payload.get("persist", True))
        try:
            res = arena_hub.update_cards(data, persist=persist)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"ok": True, **res}

    @app.put("/api/arena/admin/config/rules", dependencies=[Depends(_verify_admin_token)])
    async def admin_put_rules(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        data = payload.get("rules", payload)
        persist = bool(payload.get("persist", True))
        try:
            res = arena_hub.update_rules(data, persist=persist)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"ok": True, **res}

    @app.post("/api/arena/admin/config/simulate-draft", dependencies=[Depends(_verify_admin_token)])
    async def admin_simulate_draft(payload: SimulateDraftRequest) -> dict[str, Any]:
        return await asyncio.to_thread(
            arena_hub.simulate_draft,
            pool_name=payload.pool_name,
            iterations=payload.iterations,
            in_bottom_half=payload.in_bottom_half,
            lose_streak=payload.lose_streak,
            win_streak=payload.win_streak,
            rounds_since_ssr=payload.rounds_since_ssr,
        )

    @app.post("/api/arena/admin/config/reset-defaults", dependencies=[Depends(_verify_admin_token)])
    async def admin_reset_defaults(payload: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
        persist = bool((payload or {}).get("persist", True))
        res = arena_hub.reset_config_defaults(persist=persist)
        return {"ok": True, **res}

    def _serve_static_page(filename: str, route: str) -> Any:
        if not resolved_static.is_dir():
            return JSONResponse(
                status_code=200,
                content={
                    "status": "pending_frontend",
                    "message": "web/static directory is not present yet.",
                    "route": route,
                },
            )
        target = resolved_static / filename
        if not target.is_file():
            return JSONResponse(
                status_code=404,
                content={
                    "detail": f"{filename} not found in web/static.",
                    "route": route,
                },
            )
        return FileResponse(target, headers={"Cache-Control": "no-cache"})

    @app.get("/")
    async def serve_root_arena() -> Any:
        return _serve_static_page("arena.html", "/")

    # Deprecated legacy single-player typing diagnosis route; kept hidden for backward-compatible API/page fallback.
    @app.get("/play")
    async def serve_play() -> Any:
        return _serve_static_page("play.html", "/play")

    @app.get("/board")
    async def serve_board() -> Any:
        return _serve_static_page("board.html", "/board")

    @app.get("/present")
    async def serve_present() -> Any:
        return _serve_static_page("index.html", "/present")

    @app.get("/stage")
    async def serve_stage_alias() -> Any:
        return _serve_static_page("index.html", "/stage")

    @app.get("/arena")
    async def serve_arena_alias() -> Any:
        return _serve_static_page("arena.html", "/arena")

    @app.get("/arena-admin")
    async def serve_arena_admin() -> Any:
        return _serve_static_page("arena_admin.html", "/arena-admin")

    @app.get("/admin")
    async def serve_admin_alias() -> Any:
        return _serve_static_page("arena_admin.html", "/admin")

    if resolved_static.is_dir():
        app.mount(
            "/static",
            CachedStaticFiles(directory=str(resolved_static)),
            name="static",
        )

    return app


app = create_app()
