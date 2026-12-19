"""Unit tests for the Arena Admin Console backend APIs and static routes."""

from __future__ import annotations

import copy
import json
from pathlib import Path
import shutil

from fastapi.testclient import TestClient

from web.server.app import create_app

WEB_STATIC_DIR = Path(__file__).resolve().parents[1] / "web" / "static"
SRC_CONFIG_DIR = WEB_STATIC_DIR / "arena" / "config"


def _make_isolated_app(tmp_path: Path):
    static_dir = tmp_path / "static"
    cfg_dir = static_dir / "arena" / "config"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    for fname in ("rules.json", "cards.json", "drop_rates.json"):
        shutil.copy2(SRC_CONFIG_DIR / fname, cfg_dir / fname)
    return create_app(db_path=tmp_path / "admin_test.db", static_dir=static_dir), cfg_dir


def test_admin_auth_enforcement(tmp_path: Path, monkeypatch) -> None:
    app, _ = _make_isolated_app(tmp_path)
    monkeypatch.delenv("ADMIN_TOKEN", raising=False)
    with TestClient(app) as client:
        assert client.get("/api/arena/admin/auth").status_code == 503

    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    with TestClient(app) as client:
        assert client.get("/api/arena/admin/auth").status_code == 401
        assert client.get("/api/arena/admin/auth", headers={"X-Admin-Token": "wrong"}).status_code == 403
        ok = client.get("/api/arena/admin/auth", headers={"X-Admin-Token": "test-secret"})
        assert ok.status_code == 200
        assert ok.json() == {"ok": True}


def test_admin_bot_crud_and_leaderboard_management(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    headers = {"X-Admin-Token": "test-secret"}
    app, _ = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        # Create single + batch bots
        r1 = client.post(
            "/api/arena/admin/bots",
            headers=headers,
            json={"nickname": "Hydrogen", "role_pref": "police", "skill_cps": 7.2, "typo_rate": 0.04, "persona": "sweaty"},
        )
        assert r1.status_code == 200
        bot_id = r1.json()["created"][0]["bot_id"]

        r2 = client.post(
            "/api/arena/admin/bots",
            headers=headers,
            json={"nickname": "陪跑同学", "role_pref": "auto", "skill_cps": 4.8, "count": 3},
        )
        assert r2.status_code == 200
        assert len(r2.json()["created"]) == 3
        assert len(client.get("/api/arena/admin/bots", headers=headers).json()["bots"]) == 4

        # Patch bot & verify
        patch_res = client.patch(
            f"/api/arena/admin/bots/{bot_id}",
            headers=headers,
            json={"enabled": False, "skill_cps": 6.4, "score": 250},
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["bot"]["enabled"] is False
        assert patch_res.json()["bot"]["skill_cps"] == 6.4
        assert patch_res.json()["bot"]["score"] == 250

        # Seed legacy leaderboard entry + overview check
        app.state.storage.add_record(nickname="OldUser", cpm=180.0, accuracy=96.0, score=172.8)
        ov = client.get("/api/arena/admin/overview", headers=headers)
        assert ov.status_code == 200
        ov_data = ov.json()
        assert "stats" in ov_data
        assert "active_rooms" in ov_data
        assert len(ov_data["leaderboard"]) == 4
        assert ov_data["legacy_leaderboard"]["total"] == 1

        # Update player & reset deck
        p_upd = client.patch(
            f"/api/arena/admin/players/{bot_id}",
            headers=headers,
            json={"score": 320, "wins": 5, "reset_deck": True},
        )
        assert p_upd.status_code == 200
        assert p_upd.json()["player"]["score"] == 320
        assert p_upd.json()["player"]["wins"] == 5

        # Reset arena keeping bots, then resetting legacy, then all
        res_keep = client.post(
            "/api/arena/admin/leaderboard/reset",
            headers=headers,
            json={"target": "arena", "keep_bots": True},
        )
        assert res_keep.status_code == 200
        assert len(client.get("/api/arena/admin/bots", headers=headers).json()["bots"]) == 4

        res_legacy = client.post(
            "/api/arena/admin/leaderboard/reset",
            headers=headers,
            json={"target": "legacy"},
        )
        assert res_legacy.status_code == 200
        assert res_legacy.json()["legacy_deleted"] == 1

        # Delete single bot, then clear remaining
        assert client.delete(f"/api/arena/admin/bots/{bot_id}", headers=headers).status_code == 200
        assert len(client.get("/api/arena/admin/bots", headers=headers).json()["bots"]) == 3
        clr = client.post("/api/arena/admin/bots/clear", headers=headers)
        assert clr.status_code == 200
        assert clr.json()["removed"] == 3


def test_admin_config_validation_persistence_and_simulator(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    headers = {"X-Admin-Token": "test-secret"}
    app, cfg_dir = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        cfg = client.get("/api/arena/admin/config", headers=headers).json()
        assert cfg["rules"]["match"]["round_duration_sec"] == 60
        assert len(cfg["cards"]) == 14

        # Invalid drop rates (sum != 100) -> 422
        bad_rates = copy.deepcopy(cfg["drop_rates"])
        bad_rates["pools"]["winner"]["tier_probs"]["SSR"] = 50
        assert (
            client.put(
                "/api/arena/admin/config/drop-rates",
                headers=headers,
                json={"drop_rates": bad_rates, "persist": True},
            ).status_code
            == 422
        )

        # Valid drop rates -> 200 & persisted to tmp_path
        good_rates = copy.deepcopy(cfg["drop_rates"])
        good_rates["pools"]["winner"]["tier_probs"] = {"A": 40, "S": 35, "SS": 15, "SSR": 10}
        ok_rates = client.put(
            "/api/arena/admin/config/drop-rates",
            headers=headers,
            json={"drop_rates": good_rates, "persist": True},
        )
        assert ok_rates.status_code == 200
        assert ok_rates.json()["persisted"] is True
        disk_rates = json.loads((cfg_dir / "drop_rates.json").read_text(encoding="utf-8"))
        assert disk_rates["pools"]["winner"]["tier_probs"]["SSR"] == 10

        # Cards validation & update
        bad_cards = copy.deepcopy(cfg["cards"])
        bad_cards[0]["weight"] = -5
        assert (
            client.put(
                "/api/arena/admin/config/cards",
                headers=headers,
                json={"cards": bad_cards, "persist": True},
            ).status_code
            == 422
        )
        good_cards = copy.deepcopy(cfg["cards"])
        good_cards[0]["weight"] = 150
        assert (
            client.put(
                "/api/arena/admin/config/cards",
                headers=headers,
                json={"cards": good_cards, "persist": True},
            ).status_code
            == 200
        )

        # Rules validation & update
        bad_rules = copy.deepcopy(cfg["rules"])
        bad_rules["match"]["round_duration_sec"] = 2
        assert (
            client.put(
                "/api/arena/admin/config/rules",
                headers=headers,
                json={"rules": bad_rules, "persist": True},
            ).status_code
            == 422
        )
        good_rules = copy.deepcopy(cfg["rules"])
        good_rules["match"]["round_duration_sec"] = 25
        assert (
            client.put(
                "/api/arena/admin/config/rules",
                headers=headers,
                json={"rules": good_rules, "persist": True},
            ).status_code
            == 200
        )

        # Monte Carlo simulator
        sim = client.post(
            "/api/arena/admin/config/simulate-draft",
            headers=headers,
            json={"pool_name": "winner", "iterations": 200, "in_bottom_half": True},
        )
        assert sim.status_code == 200
        sim_data = sim.json()
        assert sim_data["iterations"] == 200
        assert abs(sum(sim_data["tier_pcts"].values()) - 100.0) < 0.2
        assert len(sim_data["top_cards"]) > 0

        # Reset defaults
        rst = client.post("/api/arena/admin/config/reset-defaults", headers=headers, json={"persist": True})
        assert rst.status_code == 200
        assert rst.json()["rules"]["match"]["round_duration_sec"] == 60


def test_arena_admin_routes_and_no_unicode_emojis(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "static_admin.db")
    with TestClient(app) as client:
        for route in ("/arena-admin", "/admin"):
            resp = client.get(route)
            assert resp.status_code == 200
            assert "arena_admin.js" in resp.text

    for rel in ("arena.html", "js/arena_entry.js", "arena_admin.html", "css/arena_admin.css", "js/arena_admin.js"):
        text = (WEB_STATIC_DIR / rel).read_text(encoding="utf-8")
        for ch in text:
            code = ord(ch)
            assert not (code >= 0x1F000 or 0x2600 <= code <= 0x27BF), (
                f"Disallowed Unicode emoji {ch!r} in {rel}"
            )


def _recv_until_type(ws, target_types: set[str], max_reads: int = 16) -> dict:
    for _ in range(max_reads):
        msg = ws.receive_json()
        if msg.get("type") in target_types:
            return msg
    raise AssertionError(f"Did not receive any of {target_types} within {max_reads} messages")


def test_admin_announcements_mute_revoke_and_clear(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    headers = {"X-Admin-Token": "test-secret"}
    app, _ = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        # Auth protection on new announcement routes
        assert client.get("/api/arena/admin/announcements").status_code == 401
        assert client.post("/api/arena/admin/announcements", json={"text": "hi"}).status_code == 401

        # Empty text rejected with 400
        empty_res = client.post(
            "/api/arena/admin/announcements",
            headers=headers,
            json={"text": "   \n  "},
        )
        assert empty_res.status_code == 400

        # Missing announcement delete -> 404
        assert client.delete("/api/arena/admin/announcements/999", headers=headers).status_code == 404

        with (
            client.websocket_connect("/ws/arena") as ws_player,
            client.websocket_connect("/ws/arena/screen") as ws_screen,
        ):
            ws_player.send_json({"type": "join", "player_id": "p_ann_1", "nickname": "Tester"})
            joined = _recv_until_type(ws_player, {"joined"})
            assert joined["coins"] == 40
            _recv_until_type(ws_screen, {"screen_snapshot"})

            # Mute megaphone & clamp cooldown_sec
            set_mute = client.put(
                "/api/arena/admin/announcements/settings",
                headers=headers,
                json={"muted": True, "cooldown_sec": 120.0},
            )
            assert set_mute.status_code == 200
            assert set_mute.json()["muted"] is True
            assert set_mute.json()["cooldown_sec"] == 60.0

            # Player tries to buy megaphone while muted -> rejected without deducting coins
            ws_player.send_json({"type": "shop_buy", "item_id": "megaphone", "text": "测试喊话"})
            shop_res = _recv_until_type(ws_player, {"shop_result"})
            assert shop_res["ok"] is False
            assert shop_res["message"] == "当前全服大喇叭已被管理员禁言"
            assert shop_res["coins"] == 40

            # Unmute & set cooldown to 0
            set_unmute = client.put(
                "/api/arena/admin/announcements/settings",
                headers=headers,
                json={"muted": False, "cooldown_sec": -5.0},
            )
            assert set_unmute.status_code == 200
            assert set_unmute.json()["muted"] is False
            assert set_unmute.json()["cooldown_sec"] == 0.0

            # Admin sends announcement
            send_res = client.post(
                "/api/arena/admin/announcements",
                headers=headers,
                json={"text": "欢迎来到   厚德大道", "sender": "赛场裁判", "kind": "megaphone"},
            )
            assert send_res.status_code == 200
            ann = send_res.json()["item"]
            ann_id = ann["id"]
            assert ann["text"] == "欢迎来到 厚德大道"
            assert ann["sender"] == "赛场裁判"

            ws_ann = _recv_until_type(ws_player, {"global_announcement"})
            scr_ann = _recv_until_type(ws_screen, {"global_announcement"})
            assert ws_ann["id"] == ann_id
            assert scr_ann["id"] == ann_id

            # Overview & list reflect announcements and settings
            listed = client.get("/api/arena/admin/announcements", headers=headers).json()
            assert len(listed["items"]) == 1
            assert listed["muted"] is False
            assert listed["cooldown_sec"] == 0.0

            ov = client.get("/api/arena/admin/overview", headers=headers).json()
            assert len(ov["announcements"]) == 1
            assert ov["megaphone_settings"] == {"muted": False, "cooldown_sec": 0.0}

            # Single delete broadcasts announcement_revoke to player and screen
            del_res = client.delete(f"/api/arena/admin/announcements/{ann_id}", headers=headers)
            assert del_res.status_code == 200
            assert len(del_res.json()["items"]) == 0
            rev_p = _recv_until_type(ws_player, {"announcement_revoke"})
            rev_s = _recv_until_type(ws_screen, {"announcement_revoke"})
            assert rev_p["id"] == ann_id
            assert rev_s["id"] == ann_id

            # Send two more, then clear all -> broadcasts clear_all
            client.post("/api/arena/admin/announcements", headers=headers, json={"text": "第一条"})
            client.post("/api/arena/admin/announcements", headers=headers, json={"text": "第二条", "kind": "bounty"})
            clr_res = client.post("/api/arena/admin/announcements/clear", headers=headers)
            assert clr_res.status_code == 200
            assert clr_res.json()["removed"] == 2
            rev_all_p = _recv_until_type(ws_player, {"announcement_revoke"})
            rev_all_s = _recv_until_type(ws_screen, {"announcement_revoke"})
            assert rev_all_p.get("clear_all") is True
            assert rev_all_s.get("clear_all") is True


def test_admin_player_slots_buffs_coins_and_ws_profile_sync(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    headers = {"X-Admin-Token": "test-secret"}
    app, _ = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        with client.websocket_connect("/ws/arena") as ws_player:
            ws_player.send_json({"type": "join", "player_id": "p_sync_1", "nickname": "SyncUser"})
            _recv_until_type(ws_player, {"joined"})

            # Update coins, bounty, passives (with invalid & overflow), active_card, active_stock, next_match_buffs
            upd = client.patch(
                "/api/arena/admin/players/p_sync_1",
                headers=headers,
                json={
                    "coins": 350,
                    "bounty_coins": 80,
                    "passives": {
                        "zone_left": 2,
                        "zone_right": 5,
                        "banana_peel": 2,
                        "zone_vowels": 0,
                        "fuzzy_pinyin": 1,
                        "debounce_shield": 3,
                        "forgive_vowel": 2,
                    },
                    "active_card": "banana_peel",
                    "active_stock": 3,
                    "next_match_buffs": ["start_rocket", "invalid_buff", "first_shield", "start_rocket"],
                },
            )
            assert upd.status_code == 200
            player = upd.json()["player"]
            assert player["coins"] == 350
            assert player["bounty_coins"] == 80
            assert player["passives"] == {
                "zone_left": 2,
                "zone_right": 3,
                "fuzzy_pinyin": 1,
                "debounce_shield": 3,
            }
            assert player["active_card"] == "banana_peel"
            assert player["active_stock"] == 3
            assert player["next_match_buffs"] == ["start_rocket", "first_shield"]

            sync_msg = _recv_until_type(ws_player, {"profile_sync"})
            assert sync_msg["coins"] == 350
            assert sync_msg["bounty_coins"] == 80
            assert sync_msg["passives"] == player["passives"]
            assert sync_msg["active_card"] == "banana_peel"
            assert sync_msg["active_stock"] == 3
            assert sync_msg["next_match_buffs"] == ["start_rocket", "first_shield"]

            # Overview leaderboard includes next_match_buffs
            ov = client.get("/api/arena/admin/overview", headers=headers).json()
            lb_row = next(r for r in ov["leaderboard"] if r["player_id"] == "p_sync_1")
            assert lb_row["coins"] == 350
            assert lb_row["bounty_coins"] == 80
            assert lb_row["next_match_buffs"] == ["start_rocket", "first_shield"]

            # Explicit active_card: null clears both active_card and active_stock
            clr = client.patch(
                "/api/arena/admin/players/p_sync_1",
                headers=headers,
                json={"active_card": None},
            )
            assert clr.status_code == 200
            assert clr.json()["player"]["active_card"] is None
            assert clr.json()["player"]["active_stock"] == 0

            sync_clr = _recv_until_type(ws_player, {"profile_sync"})
            assert sync_clr["active_card"] is None
            assert sync_clr["active_stock"] == 0


def test_admin_config_rejects_bad_types_and_non_finite(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    headers = {"X-Admin-Token": "test-secret"}
    app, _ = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        cfg = client.get("/api/arena/admin/config", headers=headers).json()

        bad_rates = copy.deepcopy(cfg["drop_rates"])
        bad_rates["pools"]["winner"]["tier_probs"] = ["not", "a", "dict"]
        assert (
            client.put(
                "/api/arena/admin/config/drop-rates",
                headers=headers,
                json={"drop_rates": bad_rates, "persist": False},
            ).status_code
            == 422
        )

        bad_cards = copy.deepcopy(cfg["cards"])
        bad_cards[0]["weight"] = "inf"
        assert (
            client.put(
                "/api/arena/admin/config/cards",
                headers=headers,
                json={"cards": bad_cards, "persist": False},
            ).status_code
            == 422
        )

        bad_rules = copy.deepcopy(cfg["rules"])
        bad_rules["match"] = "not-a-dict"
        assert (
            client.put(
                "/api/arena/admin/config/rules",
                headers=headers,
                json={"rules": bad_rules, "persist": False},
            ).status_code
            == 422
        )

        bot_resp = client.post(
            "/api/arena/admin/bots",
            headers=headers,
            json={"nickname": "ValBot"},
        )
        bot_id = bot_resp.json()["created"][0]["bot_id"]
        assert (
            client.patch(
                f"/api/arena/admin/bots/{bot_id}",
                headers=headers,
                json={"skill_cps": "nan"},
            ).status_code
            == 422
        )

        assert (
            client.put(
                "/api/arena/admin/announcements/settings",
                headers=headers,
                json={"cooldown_sec": "inf"},
            ).status_code
            == 422
        )


def test_admin_reset_leaderboard_clears_drafting_and_syncs(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    headers = {"X-Admin-Token": "test-secret"}
    app, _ = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        with client.websocket_connect("/ws/arena") as ws:
            ws.send_json({"type": "join", "player_id": "p_rst", "nickname": "ResetMe"})
            _recv_until_type(ws, {"joined"})
            sess = app.state.arena_hub.players["p_rst"]
            sess.status = "drafting"
            sess.pending_draft = [{"id": "zone_left", "tier": "A", "slot_type": "passive"}]
            sess.score = 250

            res = client.post(
                "/api/arena/admin/leaderboard/reset",
                headers=headers,
                json={"target": "arena", "keep_bots": True},
            )
            assert res.status_code == 200
            assert sess.status == "idle"
            assert sess.pending_draft is None
            assert sess.score == 100
            ps = _recv_until_type(ws, {"profile_sync"})
            assert ps["score"] == 100


def test_docs_disabled_analyze_hardening_and_admin_rate_limit(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app, _ = _make_isolated_app(tmp_path)

    with TestClient(app) as client:
        for route in ("/docs", "/redoc", "/openapi.json"):
            assert client.get(route).status_code == 404

        # Oversized nickname / target_text / typed_input rejected
        r_long_nick = client.post(
            "/api/analyze",
            json={
                "nickname": "n" * 33,
                "target_text": "你好",
                "typed_input": "ni hao",
                "duration_sec": 2.0,
            },
        )
        assert r_long_nick.status_code == 422

        r_long_text = client.post(
            "/api/analyze",
            json={
                "nickname": "Alice",
                "target_text": "字" * 257,
                "typed_input": "zi",
                "duration_sec": 2.0,
            },
        )
        assert r_long_text.status_code == 422

        r_long_typed = client.post(
            "/api/analyze",
            json={
                "nickname": "Alice",
                "target_text": "你好",
                "typed_input": "a" * 257,
                "duration_sec": 2.0,
            },
        )
        assert r_long_typed.status_code == 422

        # Non-finite JSON numbers (Infinity / NaN) rejected
        r_inf = client.post(
            "/api/analyze",
            content='{"nickname":"Alice","target_text":"你好","typed_input":"ni hao","duration_sec":2.0,"cpm":Infinity}',
            headers={"Content-Type": "application/json"},
        )
        assert r_inf.status_code == 422

        r_nan = client.post(
            "/api/analyze",
            content='{"nickname":"Alice","target_text":"你好","typed_input":"ni hao","duration_sec":2.0,"score":NaN}',
            headers={"Content-Type": "application/json"},
        )
        assert r_nan.status_code == 422

        # Admin brute-force protection: 10 failed attempts -> 11th returns 429
        for _ in range(10):
            resp = client.get("/api/arena/admin/auth", headers={"X-Admin-Token": "wrong-token"})
            assert resp.status_code == 403
        blocked = client.get("/api/arena/admin/auth", headers={"X-Admin-Token": "test-secret"})
        assert blocked.status_code == 429
