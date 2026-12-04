"""model.ime_server 双层路由与门控单元测试（不加载 Qwen3-0.6B GPU 模型）。"""

from __future__ import annotations

import ctypes
import json
import socket
import sys
import threading
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import model.ime_server as ime_server
from model.ime_server import (
    INPUT,
    IMEInferenceEngine,
    dispatch_request,
    handle_client,
    notify_weasel_async_refresh,
)
from model.ranker import FusedRerankResult, fuse_ranker_scores


class _FakeRanker:
    def __init__(self, scores: list[float]):
        self.scores = scores

    def score_candidates(self, context: str, candidates: list[str]) -> list[float]:
        return self.scores[: len(candidates)]


class _FakeEngine:
    def __init__(self, scores: list[float], tier3_cands: list[str] | None = None):
        self.ranker = _FakeRanker(scores)
        self.tier3_cands = tier3_cands or ["一下", "一些"]
        self.prewarmed: list[tuple[str, str]] = []
        self.predicted: list[tuple[str, str]] = []

    def rerank_candidates(
        self,
        ctx: str,
        candidates: list[str],
        keys: str = "",
        prewarm: bool = True,
        fragmented: bool = False,
    ) -> tuple[FusedRerankResult, float, bool]:
        fused = fuse_ranker_scores(
            candidates,
            self.ranker.score_candidates(ctx, candidates),
            has_context=bool(ctx.strip()),
        )
        did_prewarm = False
        if prewarm and keys and (fused.low_conf or fragmented):
            self.prewarmed.append((ctx, keys))
            did_prewarm = True
        return fused, 1.5, did_prewarm

    def predict(self, ctx: str, keys: str) -> tuple[list[str], float]:
        self.predicted.append((ctx, keys))
        return self.tier3_cands, 12.0


def test_fuse_ranker_scores_promotes_only_above_margin() -> None:
    # Strong context win overcomes rank penalty and promotes candidate 1 to top
    res = fuse_ranker_scores(
        ["闪一下", "删一下", "山一下"],
        [-6.0, -4.4, -6.5],
        has_context=True,
    )
    assert res.promoted is True
    assert res.cands[0] == "删一下"
    assert res.low_conf is False

    # Marginal difference stays conservative and preserves original Rime Top-1
    res_tie = fuse_ranker_scores(
        ["连打", "脸大"],
        [-5.5, -5.2],
        has_context=True,
    )
    assert res_tie.promoted is False
    assert res_tie.cands[0] == "连打"


def test_fuse_ranker_scores_flags_low_confidence() -> None:
    res = fuse_ranker_scores(
        ["胰腺癌", "以先"],
        [-7.2, -8.1],
        has_context=True,
    )
    assert res.low_conf is True


def test_dispatch_rerank_triggers_prewarm_on_low_conf() -> None:
    eng = _FakeEngine(scores=[-7.5, -8.2])
    resp = dispatch_request(
        eng,
        {
            "mode": "rerank",
            "ctx": "我测试",
            "keys": "yixa",
            "cands": ["胰腺癌", "以先"],
            "prewarm": True,
            "fragmented": False,
        },
    )
    assert resp["low_conf"] is True
    assert resp["prewarmed"] is True
    assert eng.prewarmed == [("我测试", "yixa")]


def test_dispatch_tier3_mode() -> None:
    eng = _FakeEngine(scores=[-4.0], tier3_cands=["一下", "一些"])
    resp = dispatch_request(eng, {"mode": "tier3", "ctx": "我测试", "keys": "yixa"})
    assert resp["cands"] == ["一下", "一些"]
    assert eng.predicted == [("我测试", "yixa")]


def test_handle_client_keepalive_multiple_requests() -> None:
    eng = _FakeEngine(scores=[-6.1, -4.2], tier3_cands=["删一下"])
    s_client, s_server = socket.socketpair()
    t = threading.Thread(target=handle_client, args=(s_server, eng), daemon=True)
    t.start()
    try:
        req1 = json.dumps({"mode": "rerank", "ctx": "把脏库", "keys": "shanyixia", "cands": ["闪一下", "删一下"]})
        req2 = json.dumps({"mode": "tier3", "ctx": "把脏库", "keys": "shanyxia"})
        s_client.sendall((req1 + "\n" + req2 + "\n").encode("utf-8"))

        buf = b""
        while buf.count(b"\n") < 2:
            chunk = s_client.recv(4096)
            if not chunk:
                break
            buf += chunk
        lines = [json.loads(line) for line in buf.decode("utf-8").splitlines() if line.strip()]
        assert len(lines) == 2
        assert lines[0]["cands"][0] == "删一下"
        assert lines[1]["cands"] == ["删一下"]
    finally:
        s_client.close()
        t.join(timeout=2.0)


def test_fuse_ranker_scores_checks_chosen_top1_and_no_ctx_threshold() -> None:
    # Candidate 1 (-6.4 - 0.35*ln(2) = -6.6426) leads candidate 0 (-6.8) by +0.1574 < 0.45,
    # so chosen Top-1 remains candidate 0 (-6.8 < -6.5) -> low_conf must be True.
    res = fuse_ranker_scores(
        ["原首选", "弱领先"],
        [-6.8, -6.4],
        has_context=True,
    )
    assert res.promoted is False
    assert res.cands[0] == "原首选"
    assert res.low_conf is True

    # Without context, -7.0 stays above default no_ctx_low_conf_threshold (-7.5)
    res_no_ctx = fuse_ranker_scores(
        ["测试", "侧室"],
        [-7.0, -7.8],
        has_context=False,
    )
    assert res_no_ctx.low_conf is False


def test_real_engine_ranker_only_lazy_imports_and_prewarm_return(tmp_path: Path) -> None:
    eng = IMEInferenceEngine(load_tier3=False, ranker_dir=tmp_path / "missing_ranker")
    assert "torch" not in sys.modules

    # Empty candidates / missing ranker must accurately report prewarmed=False when model is None
    res_empty, _, pre_empty = eng.rerank_candidates("我", [], keys="yixa", prewarm=True, fragmented=True)
    assert res_empty.cands == []
    assert pre_empty is False

    res_pass, _, pre_pass = eng.rerank_candidates("我", ["一下"], keys="yixa", prewarm=True, fragmented=True)
    assert res_pass.cands == ["一下"]
    assert pre_pass is False

    # With a dummy Tier 3 model, missing-ranker fragmented queries report prewarmed=True
    eng.model = object()
    eng.prewarm_tier3 = lambda ctx, keys: True  # type: ignore[method-assign]
    _, _, pre_enabled = eng.rerank_candidates("我", ["一下"], keys="yixa", prewarm=True, fragmented=True)
    assert pre_enabled is True

    # cache_only tier3 query reads resp_cache without blocking
    eng.resp_cache[("我", "yixa")] = ["一下", "一些"]
    resp = dispatch_request(eng, {"mode": "tier3", "ctx": "我", "keys": "yixa", "cache_only": True})
    assert resp["cands"] == ["一下", "一些"]
    assert resp["cached"] is True


def test_prewarm_tier3_single_slot_latest_wins(tmp_path: Path) -> None:
    eng = IMEInferenceEngine(load_tier3=False, ranker_dir=tmp_path / "missing_ranker")
    eng.model = object()

    calls: list[str] = []
    started_first = threading.Event()
    release_first = threading.Event()
    done_latest = threading.Event()

    def _fake_predict(ctx: str, keys: str) -> tuple[list[str], float]:
        calls.append(keys)
        if keys == "aaa":
            started_first.set()
            assert release_first.wait(timeout=2.0)
        if keys == "ccc":
            done_latest.set()
        return [keys], 1.0

    eng.predict = _fake_predict  # type: ignore[method-assign]

    assert eng.prewarm_tier3("ctx", "aaa") is True
    assert started_first.wait(timeout=2.0)

    # Queue superseded prefix "bbb" then latest prefix "ccc" while "aaa" is still running
    assert eng.prewarm_tier3("ctx", "bbb") is True
    assert eng.prewarm_tier3("ctx", "ccc") is True

    release_first.set()
    assert done_latest.wait(timeout=2.0)
    assert calls == ["aaa", "ccc"]


def test_handle_client_disconnects_on_oversized_line() -> None:
    eng = _FakeEngine(scores=[-4.0])
    s_client, s_server = socket.socketpair()
    t = threading.Thread(target=handle_client, args=(s_server, eng), daemon=True)
    t.start()
    try:
        s_client.sendall(b"x" * 70000)
        t.join(timeout=2.0)
        assert not t.is_alive()
    finally:
        s_client.close()


def test_async_rerank_fires_callback_only_for_latest_req_id(tmp_path: Path) -> None:
    events: list[tuple[int, str, str, list[str]]] = []
    done_latest = threading.Event()
    started_first = threading.Event()
    release_first = threading.Event()
    calls: list[str] = []

    def _on_ready(req_id: int, ctx: str, keys: str, cands: list[str]) -> None:
        events.append((req_id, ctx, keys, cands))
        if req_id == 3:
            done_latest.set()

    eng = IMEInferenceEngine(
        load_tier3=False,
        ranker_dir=tmp_path / "missing_ranker",
        notify_mode="none",
        on_async_ready=_on_ready,
    )
    eng.model = object()

    def _fake_predict(ctx: str, keys: str) -> tuple[list[str], float]:
        calls.append(keys)
        if keys == "aaa":
            started_first.set()
            assert release_first.wait(timeout=2.0)
        return [f"cand_{keys}"], 1.0

    eng.predict = _fake_predict  # type: ignore[method-assign]

    r1 = dispatch_request(
        eng, {"mode": "rerank", "ctx": "ctx", "keys": "aaa", "cands": ["a"], "fragmented": True}
    )
    assert r1["req_id"] == 1
    assert r1["pending"] is True
    assert r1["tier3_ready"] is False
    assert started_first.wait(timeout=2.0)

    r2 = dispatch_request(
        eng, {"mode": "rerank", "ctx": "ctx", "keys": "bbb", "cands": ["b"], "fragmented": True}
    )
    r3 = dispatch_request(
        eng, {"mode": "rerank", "ctx": "ctx", "keys": "ccc", "cands": ["c"], "fragmented": True}
    )
    assert r2["req_id"] == 2
    assert r3["req_id"] == 3

    release_first.set()
    assert done_latest.wait(timeout=2.0)
    assert calls == ["aaa", "ccc"]
    assert events == [(3, "ctx", "ccc", ["cand_ccc"])]


def test_async_rerank_inline_tier3_ready_on_cache_hit(tmp_path: Path) -> None:
    eng = IMEInferenceEngine(
        load_tier3=False,
        ranker_dir=tmp_path / "missing_ranker",
        notify_mode="none",
    )
    eng.model = object()
    eng.resp_cache[("我", "yixa")] = ["一下", "一些"]

    resp = dispatch_request(
        eng,
        {
            "mode": "rerank",
            "ctx": "我",
            "keys": "yixa",
            "cands": ["以先"],
            "fragmented": True,
        },
    )
    assert resp["pending"] is False
    assert resp["tier3_ready"] is True
    assert resp["tier3_cands"] == ["一下", "一些"]
    assert resp["req_id"] >= 1
    assert resp["prewarmed"] is True


def test_notify_weasel_async_refresh_none_mode_and_input_struct_size() -> None:
    assert notify_weasel_async_refresh(1, mode="none") is False
    if sys.platform == "win32":
        assert ctypes.sizeof(INPUT) == (40 if ctypes.sizeof(ctypes.c_void_p) == 8 else 28)


def test_notify_weasel_async_refresh_modes(monkeypatch) -> None:
    calls: list[tuple[str, int | None]] = []

    monkeypatch.setattr(ime_server.sys, "platform", "win32")

    def fake_post(req_id: int) -> bool:
        calls.append(("weasel_msg", req_id))
        return req_id == 7

    def fake_select() -> bool:
        calls.append(("select", None))
        return True

    def fake_f24() -> bool:
        calls.append(("f24", None))
        return True

    monkeypatch.setattr(ime_server, "_post_weasel_panel_message", fake_post)
    monkeypatch.setattr(ime_server, "_send_select_keystroke", fake_select)
    monkeypatch.setattr(ime_server, "_send_f24_keystroke", fake_f24)

    assert notify_weasel_async_refresh(7, mode="none") is False
    assert calls == []

    assert notify_weasel_async_refresh(7, mode="select") is True
    assert calls == [("select", None)]
    calls.clear()

    assert notify_weasel_async_refresh(7, mode="weasel_msg") is True
    assert notify_weasel_async_refresh(8, mode="weasel_msg") is False
    assert calls == [("weasel_msg", 7), ("weasel_msg", 8)]
    calls.clear()

    # auto succeeds on weasel_msg without touching SendInput
    assert notify_weasel_async_refresh(7, mode="auto") is True
    assert calls == [("weasel_msg", 7)]
    calls.clear()

    # auto falls back to VK_SELECT when no visible WeaselPanel window responds
    assert notify_weasel_async_refresh(8, mode="auto") is True
    assert calls == [("weasel_msg", 8), ("select", None)]
    calls.clear()

    assert notify_weasel_async_refresh(9, mode="f24") is True
    assert calls == [("f24", None)]
    assert "torch" not in sys.modules


def test_mobile_engine_predict_routing_caching_and_dedup(tmp_path: Path) -> None:
    class _FakeMobileEngine:
        def __init__(self) -> None:
            self.calls: list[tuple[str, str]] = []
            self.started = threading.Event()
            self.release = threading.Event()
            self.lock = threading.Lock()

        def predict(self, ctx_trim: str, keys: str) -> tuple[list[str], float]:
            with self.lock:
                self.calls.append((ctx_trim, keys))
            if keys == "dedup":
                self.started.set()
                assert self.release.wait(timeout=2.0)
                return ["并发", "并法"], 14.5
            return ["我们一起吃饭", "我们去吃饭"], 18.2

    # Missing mobile_29m checkpoint gracefully skips Tier 3 without importing torch
    eng_missing = IMEInferenceEngine(
        load_tier3=True,
        tier3_backend="mobile29m",
        mobile_dir=tmp_path / "missing_mobile",
        ranker_dir=tmp_path / "missing_ranker",
    )
    assert eng_missing.tier3_backend == "mobile29m"
    assert eng_missing.mobile_engine is None
    assert eng_missing.predict("你好", "wmxqcf") == ([], 0.0)
    assert "torch" not in sys.modules

    eng = IMEInferenceEngine(
        load_tier3=False,
        ranker_dir=tmp_path / "missing_ranker",
    )
    fake_mobile = _FakeMobileEngine()
    eng.mobile_engine = fake_mobile
    eng.model = fake_mobile

    long_ctx = "0123456789abcdefghijklmnopqrstuvwxyz"
    cands1, ms1 = eng.predict(long_ctx, " WMXQCF ")
    assert cands1 == ["我们一起吃饭", "我们去吃饭"]
    assert ms1 == 18.2
    assert fake_mobile.calls == [(long_ctx[-28:], "wmxqcf")]

    # Second call hits resp_cache without re-invoking mobile_engine
    cands2, ms2 = eng.predict(long_ctx, "wmxqcf")
    assert cands2 == ["我们一起吃饭", "我们去吃饭"]
    assert ms2 == 0.1
    assert len(fake_mobile.calls) == 1

    # Concurrent identical requests deduplicate via inflight Event
    results: list[tuple[list[str], float]] = []
    res_lock = threading.Lock()

    def _worker() -> None:
        res = eng.predict("测试上下文", "dedup")
        with res_lock:
            results.append(res)

    t1 = threading.Thread(target=_worker)
    t2 = threading.Thread(target=_worker)
    t1.start()
    assert fake_mobile.started.wait(timeout=2.0)
    t2.start()
    # Give t2 a moment to register on wait_event before releasing
    threading.Event().wait(timeout=0.05)
    fake_mobile.release.set()
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)

    assert len(results) == 2
    assert all(c == ["并发", "并法"] for c, _ in results)
    assert fake_mobile.calls.count(("测试上下文", "dedup")) == 1
    assert "torch" not in sys.modules
