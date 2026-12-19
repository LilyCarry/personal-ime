"""Unit tests for the Arena multiplayer WebSocket hub and server draft roller."""

from __future__ import annotations

import asyncio
import json
import random
from pathlib import Path

from fastapi.testclient import TestClient

from web.server.app import create_app
from web.server.arena_hub import ArenaHub, roll_draft


def _charge_player(ws, hits: int = 8, start_seq: int = 100) -> dict:
    last_ack: dict = {}
    for idx in range(hits):
        ws.send_json({"type": "input", "key": "a", "hit": True, "word_done": False, "seq": start_seq + idx})
        last_ack = _recv_until_type(ws, {"ack"})
    return last_ack


def _recv_until_type(ws, target_types: set[str], max_reads: int = 12) -> dict:
    for _ in range(max_reads):
        msg = ws.receive_json()
        if msg.get("type") in target_types:
            return msg
    raise AssertionError(f"Did not receive any of {target_types} within {max_reads} messages")


def test_arena_stats_endpoint_schema(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "stats.db", static_dir=tmp_path / "missing_static")
    with TestClient(app) as client:
        resp = client.get("/api/arena/stats")
        assert resp.status_code == 200
        data = resp.json()
        for key in (
            "online_players",
            "active_rooms",
            "queue_size",
            "screen_clients",
            "tick_count",
            "tick_avg_ms",
            "tick_p95_ms",
            "messages_in",
            "messages_out",
            "dropped_frames",
        ):
            assert key in data


def test_arena_ws_two_player_spectator_and_screen(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "ws.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena/screen") as ws_screen,
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
            client.websocket_connect("/ws/arena") as ws_c,
        ):
            screen_init = _recv_until_type(ws_screen, {"screen_snapshot"})
            assert "active_rooms" in screen_init

            ws_a.send_json({"type": "join", "player_id": "p_alice", "nickname": "Alice", "role_pref": "police"})
            assert _recv_until_type(ws_a, {"joined"})["nickname"] == "Alice"

            ws_b.send_json({"type": "join", "player_id": "p_bob", "nickname": "Bob", "role_pref": "thief"})
            assert _recv_until_type(ws_b, {"joined"})["nickname"] == "Bob"

            ws_c.send_json({"type": "join", "player_id": "p_carol", "nickname": "Carol", "role_pref": "auto"})
            assert _recv_until_type(ws_c, {"joined"})["nickname"] == "Carol"

            # Bob equips a consumable banana_peel from starter 40 coins before queueing
            ws_b.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
            b_shop = _recv_until_type(ws_b, {"shop_result"})
            assert b_shop["ok"] is True
            assert b_shop["active_stock"] == 1

            ws_a.send_json({"type": "queue", "role_pref": "police"})
            ws_b.send_json({"type": "queue", "role_pref": "thief"})

            match_a = _recv_until_type(ws_a, {"match_found"})
            match_b = _recv_until_type(ws_b, {"match_found"})
            assert match_a["room_id"] == match_b["room_id"]
            assert {match_a["role"], match_b["role"]} == {"police", "thief"}
            room_id = match_a["room_id"]

            ws_a.send_json({"type": "ping", "client_ts": 123.45})
            pong = _recv_until_type(ws_a, {"pong"})
            assert pong["client_ts"] == 123.45

            ws_a.send_json({"type": "input", "key": "p", "hit": True, "word_done": True, "seq": 1, "client_ts": 1.0})
            word_evt = _recv_until_type(ws_a, {"word_event"})
            assert word_evt["by"] == match_a["role"]
            assert word_evt["police_hits"] >= 0
            assert word_evt["thief_hits"] >= 0
            ack = _recv_until_type(ws_a, {"ack"})
            assert ack["seq"] == 1

            ws_c.send_json({"type": "spectate", "room_id": room_id})
            spec_tick = _recv_until_type(ws_c, {"room_tick"})
            assert spec_tick["room_id"] == room_id

            ws_c.send_json({"type": "queue_challenge", "room_id": room_id})
            q_evt = _recv_until_type(ws_c, {"challenge_queued"})
            assert q_evt["position"] == 1

            ack_charge = _charge_player(ws_b, 8, start_seq=50)
            assert ack_charge["charge"] == 8
            ws_b.send_json({"type": "cast_active", "card_id": "banana_peel"})
            chaos_a = _recv_until_type(ws_a, {"chaos_event"})
            chaos_c = _recv_until_type(ws_c, {"chaos_event"})
            assert chaos_a["card_id"] == "banana_peel"
            assert chaos_a["caster_active_stock"] == 0
            assert chaos_a["caster_active_card"] is None
            assert chaos_c["card_id"] == "banana_peel"


def test_server_roll_draft_rules_and_rubber_banding() -> None:
    hub = ArenaHub()
    rng = random.Random(42)

    winner_opts = roll_draft(
        cards=hub.cards,
        drop_rates=hub.drop_rates,
        pool_name="winner",
        passives={},
        rng=rng,
    )
    assert len(winner_opts) == 3
    assert len({c["id"] for c in winner_opts}) == 3
    assert sum(1 for c in winner_opts if c["tier"] == "SSR") <= 1

    loser_opts = roll_draft(
        cards=hub.cards,
        drop_rates=hub.drop_rates,
        pool_name="loser_revenge",
        passives={"zone_left": 1},
        in_bottom_half=True,
        lose_streak=2,
        rng=rng,
    )
    assert len(loser_opts) == 2
    assert len({c["id"] for c in loser_opts}) == 2
    assert any(c["tier"] in ("S", "SS", "SSR") for c in loser_opts)


def test_arena_guest_join_bot_challenge_and_public_config(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app = create_app(db_path=tmp_path / "challenge.db")

    with TestClient(app) as client:
        pub = client.get("/api/arena/public-config")
        assert pub.status_code == 200
        pub_data = pub.json()
        assert "rules" in pub_data and len(pub_data["cards"]) == 14

        bot_resp = client.post(
            "/api/arena/admin/bots",
            headers={"X-Admin-Token": "test-secret"},
            json={"nickname": "Hydrogen", "role_pref": "thief", "skill_cps": 6.0},
        )
        assert bot_resp.status_code == 200
        bot_id = bot_resp.json()["created"][0]["bot_id"]

        with (
            client.websocket_connect("/ws/arena") as ws_guest,
            client.websocket_connect("/ws/arena") as ws_p1,
            client.websocket_connect("/ws/arena") as ws_p2,
        ):
            # Unnamed guest gets lobby_snapshot with only named entries (Hydrogen bot)
            ws_guest.send_json({"type": "join", "player_id": "p_guest", "nickname": ""})
            joined_g = _recv_until_type(ws_guest, {"joined"})
            assert joined_g["nickname"] == ""
            snap = _recv_until_type(ws_guest, {"lobby_snapshot"})
            names = [row["nickname"] for row in snap["leaderboard"]]
            assert "Hydrogen" in names
            assert all(row["player_id"] != "p_guest" for row in snap["leaderboard"])

            # Direct challenge to admin bot immediately starts a match
            ws_p1.send_json({"type": "join", "player_id": "p_one", "nickname": "One", "role_pref": "police"})
            _recv_until_type(ws_p1, {"joined"})
            ws_p1.send_json({"type": "challenge", "target_id": bot_id})
            bot_match = _recv_until_type(ws_p1, {"match_found"})
            assert bot_match["opponent_name"] == "Hydrogen"

            # Direct challenge between two humans: incoming_challenge -> accept_challenge
            ws_p1.send_json({"type": "quit_match"})
            _recv_until_type(ws_p1, {"match_end"})
            ws_p2.send_json({"type": "join", "player_id": "p_two", "nickname": "Two", "role_pref": "thief"})
            _recv_until_type(ws_p2, {"joined"})

            ws_p1.send_json({"type": "challenge", "target_id": "p_two"})
            inc = _recv_until_type(ws_p2, {"incoming_challenge"})
            assert inc["challenger_id"] == "p_one"
            assert inc["challenger_name"] == "One"

            ws_p2.send_json({"type": "accept_challenge", "challenger_id": "p_one"})
            m1 = _recv_until_type(ws_p1, {"match_found"})
            m2 = _recv_until_type(ws_p2, {"match_found"})
            assert m1["room_id"] == m2["room_id"]


def test_arena_shop_megaphone_bounty_buff_and_card_buy(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app = create_app(db_path=tmp_path / "shop.db")

    with TestClient(app) as client:
        pub = client.get("/api/arena/public-config").json()
        assert len(pub["shop"]) >= 10

        with (
            client.websocket_connect("/ws/arena") as ws_buyer,
            client.websocket_connect("/ws/arena") as ws_target,
        ):
            ws_buyer.send_json({"type": "join", "player_id": "p_buyer", "nickname": "Buyer", "role_pref": "police"})
            j1 = _recv_until_type(ws_buyer, {"joined"})
            assert j1["coins"] == 40

            ws_target.send_json({"type": "join", "player_id": "p_target", "nickname": "Target", "role_pref": "thief"})
            _recv_until_type(ws_target, {"joined"})

            # Insufficient coins rejected
            ws_buyer.send_json({"type": "shop_buy", "item_id": "buy_shared_fever"})
            fail_res = _recv_until_type(ws_buyer, {"shop_result"})
            assert fail_res["ok"] is False

            # Megaphone broadcasts global_announcement to all players with monotonic id & single-line text
            ws_buyer.send_json({"type": "shop_buy", "item_id": "megaphone", "text": "厚德大道\n  见真章"})
            mega_res = _recv_until_type(ws_buyer, {"shop_result"})
            assert mega_res["ok"] is True
            assert mega_res["coins"] == 20
            ann_b = _recv_until_type(ws_buyer, {"global_announcement"})
            ann_t = _recv_until_type(ws_target, {"global_announcement"})
            assert ann_b["kind"] == "megaphone"
            assert isinstance(ann_b["id"], int) and ann_b["id"] >= 1
            assert ann_t["text"] == "厚德大道 见真章"

            # Grant buyer more coins via admin to test bounty + direct card
            upd = client.patch(
                "/api/arena/admin/players/p_buyer",
                headers={"X-Admin-Token": "test-secret"},
                json={"coins": 200},
            )
            assert upd.status_code == 200

            ws_buyer.send_json({"type": "shop_buy", "item_id": "place_bounty", "target_id": "p_target"})
            bounty_res = _recv_until_type(ws_buyer, {"shop_result"})
            assert bounty_res["ok"] is True
            assert bounty_res["coins"] == 170
            bounty_ann = _recv_until_type(ws_target, {"global_announcement"})
            assert bounty_ann["kind"] == "bounty"
            assert bounty_ann["bounty_coins"] == 40

            # Target buys first_shield, buyer buys banana_peel
            ws_target.send_json({"type": "shop_buy", "item_id": "buff_shield"})
            sh_res = _recv_until_type(ws_target, {"shop_result"})
            assert sh_res["ok"] is True
            assert "first_shield" in sh_res["next_match_buffs"]

            ws_buyer.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
            card_res = _recv_until_type(ws_buyer, {"shop_result"})
            assert card_res["ok"] is True
            assert card_res["active_card"] == "banana_peel"

            # Challenge -> match -> first_shield blocks banana_peel -> quit claims bounty
            ws_buyer.send_json({"type": "challenge", "target_id": "p_target"})
            _recv_until_type(ws_target, {"incoming_challenge"})
            ws_target.send_json({"type": "accept_challenge", "challenger_id": "p_buyer"})
            m_b = _recv_until_type(ws_buyer, {"match_found"})
            m_t = _recv_until_type(ws_target, {"match_found"})
            assert m_t["has_first_shield"] is True

            _charge_player(ws_buyer, 8, start_seq=10)
            ws_buyer.send_json({"type": "cast_active", "card_id": "banana_peel"})
            ch_b = _recv_until_type(ws_buyer, {"chaos_event"})
            ch_t = _recv_until_type(ws_target, {"chaos_event"})
            assert ch_b["blocked_by_shield"] is True
            assert ch_t["blocked_by_shield"] is True

            ws_target.send_json({"type": "quit_match"})
            end_b = _recv_until_type(ws_buyer, {"match_end"})
            assert end_b["won"] is True
            assert end_b["bounty_claimed"] == 40
            claimed_ann = _recv_until_type(ws_target, {"global_announcement"})
            assert claimed_ann["kind"] == "bounty_claimed"


def test_arena_active_stockpile_shop_draft_and_cast(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app = create_app(db_path=tmp_path / "stockpile.db")

    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
        ):
            ws_a.send_json({"type": "join", "player_id": "p_stk_a", "nickname": "StockA", "role_pref": "police"})
            _recv_until_type(ws_a, {"joined"})
            ws_b.send_json({"type": "join", "player_id": "p_stk_b", "nickname": "StockB", "role_pref": "thief"})
            _recv_until_type(ws_b, {"joined"})

            # Grant plenty of coins via admin
            upd = client.patch(
                "/api/arena/admin/players/p_stk_a",
                headers={"X-Admin-Token": "test-secret"},
                json={"coins": 500},
            )
            assert upd.status_code == 200

            # Buy same active card 5 times -> stock 1..5
            for expected_stock in range(1, 6):
                ws_a.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
                res = _recv_until_type(ws_a, {"shop_result"})
                assert res["ok"] is True
                assert res["active_card"] == "banana_peel"
                assert res["active_stock"] == expected_stock
            coins_at_full = res["coins"]
            assert coins_at_full == 500 - 5 * 35

            # 6th purchase of same active card rejected without deducting coins
            ws_a.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
            res6 = _recv_until_type(ws_a, {"shop_result"})
            assert res6["ok"] is False
            assert res6["active_stock"] == 5
            assert res6["coins"] == coins_at_full

            # Buying a different active card switches slot & resets stock to 1
            ws_a.send_json({"type": "shop_buy", "item_id": "buy_faulty_key"})
            sw = _recv_until_type(ws_a, {"shop_result"})
            assert sw["ok"] is True
            assert sw["active_card"] == "faulty_key"
            assert sw["active_stock"] == 1

            # Buy faulty_key once more -> stock 2, then start match
            ws_a.send_json({"type": "shop_buy", "item_id": "buy_faulty_key"})
            sw2 = _recv_until_type(ws_a, {"shop_result"})
            assert sw2["active_stock"] == 2

            ws_a.send_json({"type": "challenge", "target_id": "p_stk_b"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_stk_a"})
            m_a = _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})
            assert m_a["active_stock"] == 2

            # Casting ALWAYS consumes 1 stock (2 -> 1) after charging 8 hits
            _charge_player(ws_a, 8, start_seq=1)
            ws_a.send_json({"type": "cast_active", "card_id": "faulty_key"})
            ch1 = _recv_until_type(ws_a, {"chaos_event"})
            assert ch1["caster_active_card"] == "faulty_key"
            assert ch1["caster_active_stock"] == 1

            # Immediate 2nd cast within 5.5s cooldown is rejected via deck_sync (stock remains 1)
            ws_a.send_json({"type": "cast_active", "card_id": "faulty_key"})
            ds = _recv_until_type(ws_a, {"deck_sync"})
            assert ds["active_card"] == "faulty_key"
            assert ds["active_stock"] == 1

            # End match, pick faulty_key in draft -> increments stock from 1 to 2
            ws_b.send_json({"type": "quit_match"})
            _recv_until_type(ws_a, {"match_end"})
            end_b1 = _recv_until_type(ws_b, {"match_end"})
            assert "draft_options" not in end_b1
            stk_a = app.state.arena_hub.players["p_stk_a"]
            stk_a.status = "drafting"
            stk_a.pending_draft = [{"id": "faulty_key", "tier": "S", "slot_type": "active"}]
            ws_a.send_json({"type": "draft_pick", "card_id": "faulty_key"})
            dc = _recv_until_type(ws_a, {"draft_confirmed"})
            assert dc["active_card"] == "faulty_key"
            assert dc["active_stock"] == 2

            # Match 2 -> forfeiter ws_b is already idle; winner ws_a can challenge again
            ws_a.send_json({"type": "challenge", "target_id": "p_stk_b"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_stk_a"})
            m2_a = _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})
            assert m2_a["active_stock"] == 2

            _charge_player(ws_a, 8, start_seq=20)
            ws_a.send_json({"type": "cast_active", "card_id": "faulty_key"})
            ch2 = _recv_until_type(ws_a, {"chaos_event"})
            assert ch2["caster_active_card"] == "faulty_key"
            assert ch2["caster_active_stock"] == 1

            # Match 3 -> final cast brings stock to 0 and clears active_card to None
            ws_b.send_json({"type": "quit_match"})
            _recv_until_type(ws_a, {"match_end"})
            end_b2 = _recv_until_type(ws_b, {"match_end"})
            assert "draft_options" not in end_b2
            ws_a.send_json({"type": "draft_pick", "card_id": "skip"})
            _recv_until_type(ws_a, {"draft_confirmed"})

            ws_a.send_json({"type": "challenge", "target_id": "p_stk_b"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_stk_a"})
            m3_a = _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})
            assert m3_a["active_stock"] == 1

            _charge_player(ws_a, 8, start_seq=40)
            ws_a.send_json({"type": "cast_active", "card_id": "faulty_key"})
            ch3 = _recv_until_type(ws_a, {"chaos_event"})
            assert ch3["caster_active_stock"] == 0
            assert ch3["caster_active_card"] is None

            # Subsequent cast with 0 stock is rejected cleanly via deck_sync
            ws_a.send_json({"type": "cast_active", "card_id": "faulty_key"})
            ds_empty = _recv_until_type(ws_a, {"deck_sync"})
            assert ds_empty["active_card"] is None
            assert ds_empty["active_stock"] == 0


def test_arena_bot_consumes_active_stock_and_obeys_cooldown() -> None:
    from web.server.arena_hub import BotProfile, MatchRoom, PlayerSession

    hub = ArenaHub()
    bot = BotProfile(bot_id="bot_1", nickname="BotOne", skill_cps=10.0, typo_rate=0.0)
    sess = PlayerSession(player_id="bot_1", nickname="BotOne", is_bot=True, bot_enabled=True, active_card="banana_peel", active_stock=2)
    room = MatchRoom(room_id="r_test", police_id="bot_1", thief_id="ghost_t", police_name="BotOne", thief_name="Ghost", started_at=10.0)

    class _AlwaysCastRng:
        def random(self) -> float:
            return 0.0

        def choice(self, seq):
            return seq[0]

    hub._bot_rng = _AlwaysCastRng()  # type: ignore[assignment]

    # At t=16.0 (>=5.0s after start), bot casts once: stock 2 -> 1
    hub._advance_bot_in_room(room, sess, bot, is_police=True, now=16.0)
    assert sess.active_stock == 1
    assert sess.active_card == "banana_peel"
    assert room.chaos_count == 1

    # Within BOT_CAST_COOLDOWN_SEC (t=18.0), bot cannot cast again
    hub._advance_bot_in_room(room, sess, bot, is_police=True, now=18.0)
    assert sess.active_stock == 1
    assert room.chaos_count == 1

    # After cooldown (t=24.0), bot casts last stack -> stock 0 & slot cleared
    hub._advance_bot_in_room(room, sess, bot, is_police=True, now=24.0)
    assert sess.active_stock == 0
    assert sess.active_card is None
    assert room.chaos_count == 2


def test_arena_active_tier_merge_downgrade_and_reject(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app = create_app(db_path=tmp_path / "tiermerge.db")

    with TestClient(app) as client:
        with client.websocket_connect("/ws/arena") as ws:
            ws.send_json({"type": "join", "player_id": "p_tier", "nickname": "TierTester"})
            _recv_until_type(ws, {"joined"})

            upd = client.patch(
                "/api/arena/admin/players/p_tier",
                headers={"X-Admin-Token": "test-secret"},
                json={"coins": 1000},
            )
            assert upd.status_code == 200

            # 1. Equip S-tier banana_peel (stock=1)
            ws.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
            r1 = _recv_until_type(ws, {"shop_result"})
            assert r1["ok"] is True
            assert r1["active_card"] == "banana_peel"
            assert r1["active_stock"] == 1

            # 2. Same-tier S (faulty_key) with active_mode="merge" -> keeps banana_peel, stock 2
            ws.send_json({"type": "shop_buy", "item_id": "buy_faulty_key", "active_mode": "merge"})
            r2 = _recv_until_type(ws, {"shop_result"})
            assert r2["ok"] is True
            assert r2["active_card"] == "banana_peel"
            assert r2["active_stock"] == 2

            # 3. Higher-tier SSR (blackout_caps) with active_mode="merge" -> downgrade-stacks onto S banana_peel, stock 3
            ws.send_json({"type": "shop_buy", "item_id": "buy_blackout_caps", "active_mode": "merge"})
            r3 = _recv_until_type(ws, {"shop_result"})
            assert r3["ok"] is True
            assert r3["active_card"] == "banana_peel"
            assert r3["active_stock"] == 3

            # 4. Same-tier draft_pick merge -> stock 4
            tier_sess = app.state.arena_hub.players["p_tier"]
            tier_sess.status = "drafting"
            tier_sess.pending_draft = [{"id": "faulty_key", "tier": "S", "slot_type": "active"}]
            ws.send_json({"type": "draft_pick", "card_id": "faulty_key", "active_mode": "merge"})
            d1 = _recv_until_type(ws, {"draft_confirmed"})
            assert d1["active_card"] == "banana_peel"
            assert d1["active_stock"] == 4

            # 5. Higher-tier draft_pick downgrade-merge -> stock 5 (max)
            tier_sess.status = "drafting"
            tier_sess.pending_draft = [{"id": "shared_fever", "tier": "SSR", "slot_type": "active"}]
            ws.send_json({"type": "draft_pick", "card_id": "shared_fever", "active_mode": "merge"})
            d2 = _recv_until_type(ws, {"draft_confirmed"})
            assert d2["active_card"] == "banana_peel"
            assert d2["active_stock"] == 5

            # 6. Full stack (5/5) different same/higher tier merge in shop is rejected without deducting coins
            coins_before = r3["coins"]
            ws.send_json({"type": "shop_buy", "item_id": "buy_key_swap", "active_mode": "merge"})
            r_full = _recv_until_type(ws, {"shop_result"})
            assert r_full["ok"] is False
            assert r_full["coins"] == coins_before
            assert r_full["active_stock"] == 5

            # 7. Replace with SSR blackout_caps (stock resets to 1)
            ws.send_json({"type": "shop_buy", "item_id": "buy_blackout_caps", "active_mode": "replace"})
            r4 = _recv_until_type(ws, {"shop_result"})
            assert r4["ok"] is True
            assert r4["active_card"] == "blackout_caps"
            assert r4["active_stock"] == 1
            coins_after_ssr = r4["coins"]

            # 8. Holding SSR: merging SS or S in shop MUST fail without deducting coins
            for low_item in ("buy_key_swap", "buy_banana_peel"):
                ws.send_json({"type": "shop_buy", "item_id": low_item, "active_mode": "merge"})
                r_rej = _recv_until_type(ws, {"shop_result"})
                assert r_rej["ok"] is False
                assert r_rej["coins"] == coins_after_ssr
                assert r_rej["active_card"] == "blackout_caps"
                assert r_rej["active_stock"] == 1

            # 9. Draft lower-tier with forged active_mode="merge" cannot increment SSR stock -> replaces cleanly
            tier_sess.status = "drafting"
            tier_sess.pending_draft = [{"id": "dialect_drop", "tier": "SS", "slot_type": "active"}]
            ws.send_json({"type": "draft_pick", "card_id": "dialect_drop", "active_mode": "merge"})
            d_low = _recv_until_type(ws, {"draft_confirmed"})
            assert d_low["active_card"] == "dialect_drop"
            assert d_low["active_stock"] == 1

            # 10. Shop replace from SSR/SS back to S works
            ws.send_json({"type": "shop_buy", "item_id": "buy_banana_peel", "active_mode": "replace"})
            r_rep = _recv_until_type(ws, {"shop_result"})
            assert r_rep["ok"] is True
            assert r_rep["active_card"] == "banana_peel"
            assert r_rep["active_stock"] == 1


def test_arena_thief_miss_penalty_lock_escalation_and_reset(tmp_path: Path, monkeypatch) -> None:
    import web.server.arena_hub as arena_hub_mod

    clock = {"t": 100.0}
    monkeypatch.setattr(arena_hub_mod.time, "monotonic", lambda: clock["t"])

    app = create_app(db_path=tmp_path / "miss_penalty.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_p,
            client.websocket_connect("/ws/arena") as ws_t,
            client.websocket_connect("/ws/arena") as ws_spec,
        ):
            ws_p.send_json({"type": "join", "player_id": "p_mp_police", "nickname": "Cop", "role_pref": "police"})
            _recv_until_type(ws_p, {"joined"})
            ws_t.send_json({"type": "join", "player_id": "p_mp_thief", "nickname": "Rob", "role_pref": "thief"})
            _recv_until_type(ws_t, {"joined"})
            ws_spec.send_json({"type": "join", "player_id": "p_mp_spec", "nickname": "Spec", "role_pref": "auto"})
            _recv_until_type(ws_spec, {"joined"})

            ws_p.send_json({"type": "queue", "role_pref": "police"})
            ws_t.send_json({"type": "queue", "role_pref": "thief"})
            m_p = _recv_until_type(ws_p, {"match_found"})
            m_t = _recv_until_type(ws_t, {"match_found"})
            assert m_p["role"] == "police"
            assert m_t["role"] == "thief"
            room_id = m_t["room_id"]

            ws_spec.send_json({"type": "spectate", "room_id": room_id})
            init_tick = _recv_until_type(ws_spec, {"room_tick"})
            assert init_tick["thief_stumble"] is False
            assert init_tick["thief_panic"] == 0

            # 1. Police wrong key does not lock by default (0.0s)
            ws_p.send_json({"type": "input", "key": "x", "hit": False, "seq": 10})
            ack_p_miss = _recv_until_type(ws_p, {"ack"})
            assert ack_p_miss["seq"] == 10
            assert ack_p_miss["miss_lock_sec"] == 0.0
            assert ack_p_miss["miss_streak"] == 1

            ws_p.send_json({"type": "input", "key": "a", "hit": True, "seq": 11})
            ack_p_hit = _recv_until_type(ws_p, {"ack"})
            assert ack_p_hit["police_hits"] == 1

            # 2. Thief 1st wrong key triggers 0.25s lock and blocks hits during lock window
            ws_t.send_json({"type": "input", "key": "q", "hit": False, "seq": 20})
            ack_t1 = _recv_until_type(ws_t, {"ack"})
            assert ack_t1["miss_streak"] == 1
            assert ack_t1["miss_lock_sec"] == 0.25
            pos_locked = ack_t1["thief_pos"]

            clock["t"] += 0.10
            ws_t.send_json({"type": "input", "key": "a", "hit": True, "seq": 21})
            ack_t_blocked = _recv_until_type(ws_t, {"ack"})
            assert ack_t_blocked["miss_locked"] is True
            assert ack_t_blocked["thief_hits"] == 0
            assert ack_t_blocked["thief_pos"] == pos_locked
            assert ack_t_blocked["miss_streak"] == 1

            # Double-tapping miss while locked does not increment streak
            ws_t.send_json({"type": "input", "key": "w", "hit": False, "seq": 22})
            ack_t_dbl = _recv_until_type(ws_t, {"ack"})
            assert ack_t_dbl["miss_locked"] is True
            assert ack_t_dbl["miss_streak"] == 1

            # Verify room_tick payload includes thief_stumble=True and thief_panic=1
            ws_spec.send_json({"type": "spectate", "room_id": room_id})
            locked_tick = _recv_until_type(ws_spec, {"room_tick"})
            for _ in range(10):
                if locked_tick.get("thief_stumble") is True:
                    break
                ws_spec.send_json({"type": "spectate", "room_id": room_id})
                locked_tick = _recv_until_type(ws_spec, {"room_tick"})
            assert locked_tick["thief_stumble"] is True
            assert locked_tick["thief_panic"] == 1
            assert locked_tick["police_stumble"] is False

            # 3. Escalation curve: 0.25 -> 0.335 -> 0.42 -> 0.50 cap
            expected_locks = [(2, 0.335), (3, 0.42), (4, 0.5), (5, 0.5)]
            seq = 30
            for exp_streak, exp_lock in expected_locks:
                clock["t"] += 0.60
                ws_t.send_json({"type": "input", "key": "z", "hit": False, "seq": seq})
                ack_esc = _recv_until_type(ws_t, {"ack"})
                assert ack_esc["miss_streak"] == exp_streak
                assert ack_esc["miss_lock_sec"] == exp_lock
                seq += 1

            # 4. Clean thief hit after lock expires resets thief_miss_streak to 0
            clock["t"] += 0.60
            ws_t.send_json({"type": "input", "key": "p", "hit": True, "seq": 40})
            ack_clean = _recv_until_type(ws_t, {"ack"})
            assert ack_clean["thief_hits"] == 1
            assert ack_clean["thief_pos"] > pos_locked

            ws_spec.send_json({"type": "spectate", "room_id": room_id})
            clean_tick = _recv_until_type(ws_spec, {"room_tick"})
            for _ in range(10):
                if clean_tick.get("thief_hits") == 1:
                    break
                ws_spec.send_json({"type": "spectate", "room_id": room_id})
                clean_tick = _recv_until_type(ws_spec, {"room_tick"})
            assert clean_tick["thief_hits"] == 1
            assert clean_tick["thief_stumble"] is False
            assert clean_tick["thief_panic"] == 0

            # Subsequent miss starts back at 0.25s (streak 1)
            ws_t.send_json({"type": "input", "key": "m", "hit": False, "seq": 41})
            ack_reset = _recv_until_type(ws_t, {"ack"})
            assert ack_reset["miss_streak"] == 1
            assert ack_reset["miss_lock_sec"] == 0.25


def test_arena_police_wrong_key_no_lock(tmp_path: Path, monkeypatch) -> None:
    import web.server.arena_hub as arena_hub_mod

    clock = {"t": 200.0}
    monkeypatch.setattr(arena_hub_mod.time, "monotonic", lambda: clock["t"])

    app = create_app(db_path=tmp_path / "police_nolock.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_p,
            client.websocket_connect("/ws/arena") as ws_t,
        ):
            ws_p.send_json({"type": "join", "player_id": "p_pol_1", "nickname": "Cop1", "role_pref": "police"})
            _recv_until_type(ws_p, {"joined"})
            ws_t.send_json({"type": "join", "player_id": "p_thf_1", "nickname": "Rob1", "role_pref": "thief"})
            _recv_until_type(ws_t, {"joined"})

            ws_p.send_json({"type": "queue", "role_pref": "police"})
            ws_t.send_json({"type": "queue", "role_pref": "thief"})
            _recv_until_type(ws_p, {"match_found"})
            _recv_until_type(ws_t, {"match_found"})

            # Repeated police misses never lock and never block immediate hit
            for seq in (1, 2, 3):
                ws_p.send_json({"type": "input", "key": "q", "hit": False, "seq": seq})
                ack_m = _recv_until_type(ws_p, {"ack"})
                assert ack_m["miss_lock_sec"] == 0.0
                assert ack_m["miss_streak"] == seq
                assert "miss_locked" not in ack_m

            clock["t"] += 0.01
            ws_p.send_json({"type": "input", "key": "a", "hit": True, "seq": 4})
            ack_h = _recv_until_type(ws_p, {"ack"})
            assert ack_h["police_hits"] == 1
            assert ack_h["police_pos"] > 0.0


def test_arena_miss_penalty_decay_and_bot_lock() -> None:
    from web.server.arena_hub import BotProfile, MatchRoom, PlayerSession

    hub = ArenaHub()
    room = MatchRoom(
        room_id="r_decay",
        police_id="ghost_p",
        thief_id="bot_t",
        police_name="GhostP",
        thief_name="BotT",
        started_at=10.0,
    )

    # Escalate to streak 2, then idle past decay_sec (3.0s) -> resets streak to 1
    s1, l1 = hub._register_miss(room, "thief", 20.0)
    assert (s1, l1) == (1, 0.25)
    s2, l2 = hub._register_miss(room, "thief", 20.5)
    assert (s2, l2) == (2, 0.335)
    s3, l3 = hub._register_miss(room, "thief", 24.0)
    assert (s3, l3) == (1, 0.25)

    # Bot thief typo triggers lock and skips movement during lock window
    bot = BotProfile(bot_id="bot_t", nickname="BotT", skill_cps=10.0, typo_rate=0.5)
    sess = PlayerSession(player_id="bot_t", nickname="BotT", is_bot=True, bot_enabled=True)

    class _TypoFirstRng:
        def __init__(self) -> None:
            self.calls = 0

        def random(self) -> float:
            self.calls += 1
            # First random() is typo check for 1st hit -> typo (< 0.5)
            return 0.1

        def choice(self, seq):
            return seq[0]

    hub._bot_rng = _TypoFirstRng()  # type: ignore[assignment]
    room2 = MatchRoom(
        room_id="r_bot_lock",
        police_id="ghost_p",
        thief_id="bot_t",
        police_name="GhostP",
        thief_name="BotT",
        started_at=10.0,
    )
    start_pos = room2.thief_pos
    hub._advance_bot_in_room(room2, sess, bot, is_police=False, now=30.0)
    assert room2.thief_miss_streak == 1
    assert room2.thief_miss_lock_until == 30.25
    assert room2.thief_pos == start_pos

    # Within lock window (t=30.10), bot does not move even if hits would succeed
    class _HitRng:
        def random(self) -> float:
            return 0.99

        def choice(self, seq):
            return seq[0]

    hub._bot_rng = _HitRng()  # type: ignore[assignment]
    hub._advance_bot_in_room(room2, sess, bot, is_police=False, now=30.10)
    assert room2.thief_pos == start_pos

    # After lock expires (t=30.30), bot hits & clears streak
    hub._advance_bot_in_room(room2, sess, bot, is_police=False, now=30.30)
    assert room2.thief_miss_streak == 0
    assert room2.thief_pos > start_pos


def test_arena_reconnect_teardown_race_keeps_new_ws_and_writer() -> None:
    from web.server.arena_hub import PlayerSession

    class _FakeWs:
        def __init__(self, label: str) -> None:
            self.label = label
            self.sent: list[dict] = []
            self.closed = False
            self.close_code: int | None = None

        async def send_text(self, text: str) -> None:
            self.sent.append(json.loads(text))

        async def close(self, code: int = 1000) -> None:
            self.closed = True
            self.close_code = code

    async def _run() -> None:
        hub = ArenaHub()
        ws1 = _FakeWs("ws1")
        ws2 = _FakeWs("ws2")

        s1 = PlayerSession(player_id="conn_r1", ws=ws1)  # type: ignore[arg-type]
        hub.players["conn_r1"] = s1
        hub._start_writer(s1)

        pid = await hub.handle_message(
            "conn_r1",
            json.dumps({"type": "join", "player_id": "p_race", "nickname": "Racer", "role_pref": "police"}),
        )
        assert pid == "p_race"
        session = hub.players["p_race"]
        room = hub._start_room(session, None)

        # Reconnect on WS2 before WS1's finally teardown executes
        s2 = PlayerSession(player_id="conn_r2", ws=ws2)  # type: ignore[arg-type]
        hub.players["conn_r2"] = s2
        hub._start_writer(s2)

        pid2 = await hub.handle_message(
            "conn_r2",
            json.dumps({
                "type": "join",
                "player_id": "p_race",
                "nickname": "Racer",
                "session_token": session.session_token,
            }),
        )
        assert pid2 == "p_race"
        assert session.ws is ws2
        assert ws1.closed is True
        assert session.writer_task is not None and not session.writer_task.done()

        # Stale WS1 teardown arrives afterwards -> must NOT clobber WS2 or writer_task
        await hub._disconnect_player("p_race", expected_ws=ws1)
        assert session.ws is ws2
        assert session.writer_task is not None and not session.writer_task.done()
        assert session.status == "playing"
        assert session.room_id == room.room_id

        # Clear initial join/room_sync frames and verify WS2 still receives room_tick
        await asyncio.sleep(0.02)
        ws2.sent.clear()
        await hub._tick_once()
        await asyncio.sleep(0.05)

        tick_msgs = [m for m in ws2.sent if m.get("type") == "room_tick"]
        assert len(tick_msgs) >= 1
        assert tick_msgs[0]["room_id"] == room.room_id
        await hub.stop()

    asyncio.run(_run())


def test_arena_zombie_writer_cleanup_and_enqueue_guard() -> None:
    from web.server.arena_hub import PlayerSession

    class _FailingWs:
        def __init__(self) -> None:
            self.close_calls: list[int] = []

        async def send_text(self, text: str) -> None:
            raise RuntimeError("simulated socket failure")

        async def close(self, code: int = 1000) -> None:
            self.close_calls.append(code)

    async def _run() -> None:
        hub = ArenaHub()
        bad_ws = _FailingWs()
        sess = PlayerSession(player_id="p_zombie", nickname="Zombie", ws=bad_ws)  # type: ignore[arg-type]
        hub.players["p_zombie"] = sess
        hub._start_writer(sess)

        assert hub._enqueue(sess, '{"type":"ping"}') is True
        await asyncio.sleep(0.05)

        assert sess.ws is None
        assert sess.writer_task is None
        assert bad_ws.close_calls == [1011]
        assert hub._enqueue(sess, '{"type":"ping"}') is False

        # Also verify _enqueue returns False if writer_task is done even when ws is non-None
        done_task = asyncio.create_task(asyncio.sleep(0))
        await done_task
        sess.ws = bad_ws  # type: ignore[assignment]
        sess.writer_task = done_task
        assert hub._enqueue(sess, '{"type":"ping"}') is False
        sess.ws = None
        sess.writer_task = None
        await hub.stop()

    asyncio.run(_run())


def test_arena_immediate_catch_on_input(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "immediate_catch.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_p,
            client.websocket_connect("/ws/arena") as ws_t,
        ):
            ws_p.send_json({"type": "join", "player_id": "p_ic_cop", "nickname": "FastCop", "role_pref": "police"})
            _recv_until_type(ws_p, {"joined"})
            ws_t.send_json({"type": "join", "player_id": "p_ic_rob", "nickname": "SlowRob", "role_pref": "thief"})
            _recv_until_type(ws_t, {"joined"})

            ws_p.send_json({"type": "queue", "role_pref": "police"})
            ws_t.send_json({"type": "queue", "role_pref": "thief"})
            m_p = _recv_until_type(ws_p, {"match_found"})
            _recv_until_type(ws_t, {"match_found"})
            assert m_p["role"] == "police"

            # Initial gap is 14m; each hit with word_done=True advances 0.52 + 0.48 = 1.0m.
            # Send 14 hits (plus 1 safety hit in case of small step rounding) and expect immediate match_end.
            for seq in range(1, 16):
                ws_p.send_json({"type": "input", "key": "a", "hit": True, "word_done": True, "seq": seq})

            end_p = _recv_until_type(ws_p, {"match_end"}, max_reads=30)
            end_t = _recv_until_type(ws_t, {"match_end"}, max_reads=30)
            assert end_p["winner_role"] == "police"
            assert end_p["won"] is True
            assert end_p["reason"] == "caught"
            assert end_p["police_pos"] <= end_p["thief_pos"]
            assert end_t["winner_role"] == "police"
            assert end_t["won"] is False


def test_arena_joined_in_room_flag_idle_and_reconnect(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "in_room_flag.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
        ):
            ws_a.send_json({"type": "join", "player_id": "p_ir_a", "nickname": "PlayerA", "role_pref": "police"})
            j_a = _recv_until_type(ws_a, {"joined"})
            assert j_a["in_room"] is False

            ws_b.send_json({"type": "join", "player_id": "p_ir_b", "nickname": "PlayerB", "role_pref": "thief"})
            j_b = _recv_until_type(ws_b, {"joined"})
            assert j_b["in_room"] is False

            ws_a.send_json({"type": "queue", "role_pref": "police"})
            ws_b.send_json({"type": "queue", "role_pref": "thief"})
            m_a = _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})

            with client.websocket_connect("/ws/arena") as ws_a2:
                ws_a2.send_json({
                    "type": "join",
                    "player_id": "p_ir_a",
                    "nickname": "PlayerA",
                    "session_token": j_a["session_token"],
                })
                j_a2 = _recv_until_type(ws_a2, {"joined"})
                assert j_a2["in_room"] is True
                sync_a2 = _recv_until_type(ws_a2, {"room_sync"})
                assert sync_a2["room_id"] == m_a["room_id"]
                for key in (
                    "police_debuff",
                    "thief_debuff",
                    "shared_fever",
                    "police_shield",
                    "thief_shield",
                    "miss_lock_sec",
                    "opponent_is_ghost",
                    "police_words",
                    "thief_words",
                    "server_ts",
                ):
                    assert key in sync_a2


def test_arena_forged_draft_pick_and_merge_full_guard(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "draft_guard.db")
    with TestClient(app) as client:
        with client.websocket_connect("/ws/arena") as ws:
            ws.send_json({"type": "join", "player_id": "p_dg", "nickname": "DraftGuard"})
            _recv_until_type(ws, {"joined"})

            # Unprompted draft_pick while idle is rejected without changing score
            ws.send_json({"type": "draft_pick", "card_id": "skip"})
            err1 = _recv_until_type(ws, {"error"})
            assert err1["code"] == "invalid_draft"
            sess = app.state.arena_hub.players["p_dg"]
            assert sess.score == 100

            # Forged card_id not in pending_draft is rejected and preserves pending_draft
            sess.status = "drafting"
            sess.pending_draft = [{"id": "zone_left", "tier": "A", "slot_type": "passive"}]
            ws.send_json({"type": "draft_pick", "card_id": "blackout_caps"})
            err2 = _recv_until_type(ws, {"error"})
            assert err2["code"] == "invalid_draft"
            assert sess.status == "drafting"
            assert sess.pending_draft[0]["id"] == "zone_left"

            # Merge hitting 5/5 stack returns error WITHOUT clearing pending_draft
            sess.active_card = "banana_peel"
            sess.active_stock = 5
            sess.pending_draft = [{"id": "banana_peel", "tier": "S", "slot_type": "active"}]
            ws.send_json({"type": "draft_pick", "card_id": "banana_peel", "active_mode": "merge"})
            err3 = _recv_until_type(ws, {"error"})
            assert err3["code"] == "active_stock_full"
            assert sess.status == "drafting"
            assert sess.pending_draft is not None
            assert sess.active_stock == 5


def test_arena_join_bot_impersonation_and_hijack_blocked(tmp_path: Path) -> None:
    from web.server.arena_hub import PlayerSession

    class _FakeWs:
        def __init__(self) -> None:
            self.sent: list[dict] = []
            self.closed = False

        async def send_text(self, text: str) -> None:
            self.sent.append(json.loads(text))

        async def close(self, code: int = 1000) -> None:
            self.closed = True

    async def _run() -> None:
        hub = ArenaHub(moderation_dir=tmp_path)
        bots = hub.create_bots(nickname="GuardBot", count=1)
        bot_id = bots[0]["bot_id"]

        victim_ws = _FakeWs()
        victim = PlayerSession(player_id="p_victim", nickname="Victim", ws=victim_ws)  # type: ignore[arg-type]
        hub.players["p_victim"] = victim
        hub._start_writer(victim)

        # 1. Bot impersonation blocked
        ws_att1 = _FakeWs()
        s1 = PlayerSession(player_id="conn_att1", ws=ws_att1)  # type: ignore[arg-type]
        hub.players["conn_att1"] = s1
        hub._start_writer(s1)
        pid1 = await hub.handle_message(
            "conn_att1",
            json.dumps({"type": "join", "player_id": bot_id, "nickname": "Spoofer"}),
        )
        assert pid1 == "conn_att1"
        assert hub.players[bot_id].is_bot is True
        await asyncio.sleep(0.02)
        err_codes1 = [m.get("code") for m in ws_att1.sent if m.get("type") == "error"]
        assert "invalid_player_id" in err_codes1

        # 2. Wrong session_token hijack blocked without closing victim_ws
        ws_att2 = _FakeWs()
        s2 = PlayerSession(player_id="conn_att2", ws=ws_att2)  # type: ignore[arg-type]
        hub.players["conn_att2"] = s2
        hub._start_writer(s2)
        pid2 = await hub.handle_message(
            "conn_att2",
            json.dumps({
                "type": "join",
                "player_id": "p_victim",
                "nickname": "Hijacker",
                "session_token": "wrong_token",
            }),
        )
        assert pid2 == "conn_att2"
        assert victim.ws is victim_ws
        assert victim_ws.closed is False
        await asyncio.sleep(0.02)
        err_codes2 = [m.get("code") for m in ws_att2.sent if m.get("type") == "error"]
        assert "session_token_mismatch" in err_codes2
        await hub.stop()

    asyncio.run(_run())


def test_arena_accept_challenge_verification_and_queue_hygiene(tmp_path: Path, monkeypatch) -> None:
    import web.server.arena_hub as arena_hub_mod

    clock = {"t": 500.0}
    monkeypatch.setattr(arena_hub_mod.time, "monotonic", lambda: clock["t"])

    app = create_app(db_path=tmp_path / "chal_guard.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
            client.websocket_connect("/ws/arena") as ws_c,
        ):
            ws_a.send_json({"type": "join", "player_id": "p_ca", "nickname": "Alpha"})
            _recv_until_type(ws_a, {"joined"})
            ws_b.send_json({"type": "join", "player_id": "p_cb", "nickname": "Beta"})
            _recv_until_type(ws_b, {"joined"})
            ws_c.send_json({"type": "join", "player_id": "p_cc", "nickname": "Gamma"})
            _recv_until_type(ws_c, {"joined"})

            # Unprompted accept_challenge without pending challenge fails
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_ca"})
            ce1 = _recv_until_type(ws_b, {"challenge_error"})
            assert ce1["type"] == "challenge_error"

            # Expired pending challenge fails
            ws_a.send_json({"type": "challenge", "target_id": "p_cb"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            clock["t"] += 25.0
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_ca"})
            ce2 = _recv_until_type(ws_b, {"challenge_error"})
            assert ce2["type"] == "challenge_error"

            # Valid challenge starts room; cancel_queue_challenge removes challenger
            ws_a.send_json({"type": "challenge", "target_id": "p_cb"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_ca"})
            m_a = _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})
            rid = m_a["room_id"]

            # Participant cannot queue_challenge on own room
            ws_a.send_json({"type": "queue_challenge", "room_id": rid})
            ce3 = _recv_until_type(ws_a, {"challenge_error"})
            assert ce3["type"] == "challenge_error"

            # Spectator queues & cancels challenge cleanly
            ws_c.send_json({"type": "spectate", "room_id": rid})
            _recv_until_type(ws_c, {"spectate_joined"})
            ws_c.send_json({"type": "queue_challenge", "room_id": rid})
            _recv_until_type(ws_c, {"challenge_queued"})
            ws_c.send_json({"type": "cancel_queue_challenge", "room_id": rid})
            cq = _recv_until_type(ws_c, {"challenge_queue_cancelled"})
            assert cq["room_id"] == rid
            assert "p_cc" not in app.state.arena_hub.rooms[rid].challenger_queue


def test_arena_reliable_vs_droppable_queue_and_active_win_checks() -> None:
    from web.server.arena_hub import MatchRoom, PlayerSession

    class _CaptureWs:
        def __init__(self) -> None:
            self.sent: list[dict] = []

        async def send_text(self, text: str) -> None:
            self.sent.append(json.loads(text))

        async def close(self, code: int = 1000) -> None:
            pass

    async def _run() -> None:
        hub = ArenaHub()
        ws = _CaptureWs()
        sess = PlayerSession(player_id="p_q", nickname="QueueTest", ws=ws)  # type: ignore[arg-type]
        hub.players["p_q"] = sess
        hub._start_writer(sess)

        # Enqueue reliable + 25 droppable frames BEFORE yielding to writer loop
        hub._enqueue(sess, '{"type":"match_end","id":1}', droppable=False)
        for i in range(25):
            hub._enqueue(sess, json.dumps({"type": "room_tick", "seq": i}), droppable=True)
        hub._enqueue(sess, '{"type":"chaos_event","id":2}', droppable=False)

        await asyncio.sleep(0.05)
        types = [m["type"] for m in ws.sent]
        assert types[0] == "match_end"
        assert types[1] == "chaos_event"
        assert len(sess.reliable_queue) == 0
        assert len(sess.droppable_queue) == 0
        assert hub.dropped_frames == 9  # 25 - 16 droppable capacity
        await hub.stop()

    asyncio.run(_run())

    # banana_peel knockback never pushes thief forward; ai_instant_word triggers immediate catch
    hub2 = ArenaHub()
    p = PlayerSession(player_id="p_k1", nickname="Cop")
    t = PlayerSession(player_id="p_k2", nickname="Rob")
    hub2.players["p_k1"] = p
    hub2.players["p_k2"] = t
    room = MatchRoom(
        room_id="r_kb",
        police_id="p_k1",
        thief_id="p_k2",
        police_name="Cop",
        thief_name="Rob",
        police_pos=10.0,
        thief_pos=10.05,
        track_length=80.0,
    )
    hub2.rooms[room.room_id] = room
    hub2._apply_active_card(room, caster_session=p, is_police=True, card_id="banana_peel", now=10.0)
    assert room.thief_pos == 10.05

    hub2._apply_active_card(room, caster_session=p, is_police=True, card_id="ai_instant_word", now=11.0)
    assert hub2._check_room_win_after_move(room, 11.0) is True
    assert room.finished is True
    assert room.winner_role == "police"
    assert room.police_pos <= room.thief_pos
    assert room.room_id not in hub2.rooms


def test_arena_ws_oversize_frame_closed(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "oversize.db")
    with TestClient(app) as client:
        with client.websocket_connect("/ws/arena") as ws:
            ws.send_text("x" * 5000)
            closed_code = None
            try:
                ws.receive_text()
            except Exception as exc:
                closed_code = getattr(exc, "code", 1009)
            assert closed_code == 1009


def test_arena_starter_draft_once_and_pick(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "starter_draft.db")
    with TestClient(app) as client:
        with client.websocket_connect("/ws/arena") as ws:
            ws.send_json({"type": "join", "player_id": "p_starter", "nickname": "Newbie"})
            joined = _recv_until_type(ws, {"joined"})
            assert joined["starter_draft_claimed"] is False

            ws.send_json({"type": "claim_starter_draft"})
            ready = _recv_until_type(ws, {"starter_draft_ready"})
            opts = ready["draft_options"]
            assert ready["draft_sec"] == 20
            assert len(opts) == 3
            assert len({c["id"] for c in opts}) == 3

            # Second claim rejected
            ws.send_json({"type": "claim_starter_draft"})
            err = _recv_until_type(ws, {"error"})
            assert err["code"] == "starter_already_claimed"

            # Equip first rolled option via draft_pick
            picked = opts[0]
            ws.send_json({"type": "draft_pick", "card_id": picked["id"]})
            conf = _recv_until_type(ws, {"draft_confirmed"})
            if picked["slot_type"] == "active":
                assert conf["active_card"] == picked["id"]
                assert conf["active_stock"] == 1
            else:
                assert conf["passives"].get(picked["id"]) == 1

            sess = app.state.arena_hub.players["p_starter"]
            assert sess.status == "idle"
            assert sess.starter_draft_claimed is True

            # Admin reset clears starter_draft_claimed
            app.state.arena_hub.reset_arena_leaderboard(keep_bots=True)
            assert sess.starter_draft_claimed is False


def test_arena_cast_active_requires_charge_or_full_charge_buff(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app = create_app(db_path=tmp_path / "charge_gate.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
        ):
            ws_a.send_json({"type": "join", "player_id": "p_chg_a", "nickname": "ChargerA", "role_pref": "police"})
            _recv_until_type(ws_a, {"joined"})
            ws_b.send_json({"type": "join", "player_id": "p_chg_b", "nickname": "ChargerB", "role_pref": "thief"})
            _recv_until_type(ws_b, {"joined"})

            client.patch(
                "/api/arena/admin/players/p_chg_a",
                headers={"X-Admin-Token": "test-secret"},
                json={"coins": 200},
            )
            ws_a.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
            _recv_until_type(ws_a, {"shop_result"})

            ws_a.send_json({"type": "challenge", "target_id": "p_chg_b"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_chg_a"})
            _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})

            # Uncharged cast at t=0 is rejected
            ws_a.send_json({"type": "cast_active", "card_id": "banana_peel"})
            err0 = _recv_until_type(ws_a, {"error"})
            assert err0["code"] == "charge_not_ready"
            assert err0["charge"] == 0
            assert err0["active_card"] == "banana_peel"
            assert err0["active_stock"] == 1

            # 7 hits still insufficient
            ack7 = _charge_player(ws_a, 7, start_seq=1)
            assert ack7["charge"] == 7
            ws_a.send_json({"type": "cast_active", "card_id": "banana_peel"})
            err7 = _recv_until_type(ws_a, {"error"})
            assert err7["code"] == "charge_not_ready"
            assert err7["charge"] == 7

            # 8th hit unlocks cast
            ack8 = _charge_player(ws_a, 1, start_seq=8)
            assert ack8["charge"] == 8
            ws_a.send_json({"type": "cast_active", "card_id": "banana_peel"})
            ch = _recv_until_type(ws_a, {"chaos_event"})
            assert ch["card_id"] == "banana_peel"
            assert ch["caster_active_stock"] == 0

            # End match, equip banana_peel + full_charge buff -> cast works immediately at t=0
            ws_b.send_json({"type": "quit_match"})
            _recv_until_type(ws_a, {"match_end"})
            _recv_until_type(ws_b, {"match_end"})
            ws_a.send_json({"type": "draft_pick", "card_id": "skip"})
            _recv_until_type(ws_a, {"draft_confirmed"})

            ws_a.send_json({"type": "shop_buy", "item_id": "buy_banana_peel"})
            _recv_until_type(ws_a, {"shop_result"})
            ws_a.send_json({"type": "shop_buy", "item_id": "buff_full_charge"})
            _recv_until_type(ws_a, {"shop_result"})

            ws_a.send_json({"type": "challenge", "target_id": "p_chg_b"})
            _recv_until_type(ws_b, {"incoming_challenge"})
            ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_chg_a"})
            m2 = _recv_until_type(ws_a, {"match_found"})
            _recv_until_type(ws_b, {"match_found"})
            assert m2["start_full_charge"] is True

            ws_a.send_json({"type": "cast_active", "card_id": "banana_peel"})
            ch2 = _recv_until_type(ws_a, {"chaos_event"})
            assert ch2["card_id"] == "banana_peel"
            assert ch2["caster_active_stock"] == 0


def test_arena_identity_validation_and_unsolicited_decline_ignored(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "identity_guard.db")
    with TestClient(app) as client:
        for bad_pid in ("bot_fake", "ghost_p1", "conn_spoof", "x" * 50, "bad name!"):
            with client.websocket_connect("/ws/arena") as ws:
                ws.send_json({"type": "join", "player_id": bad_pid, "nickname": "Tester"})
                joined = _recv_until_type(ws, {"joined"})
                assert joined["player_id"].startswith("conn_")
                err = _recv_until_type(ws, {"error"})
                assert err["code"] == "invalid_player_id"

        with (
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
        ):
            ws_a.send_json({"type": "join", "player_id": "p_dec_a", "nickname": "DecA"})
            _recv_until_type(ws_a, {"joined"})
            ws_b.send_json({"type": "join", "player_id": "p_dec_b", "nickname": "DecB"})
            _recv_until_type(ws_b, {"joined"})

            # Unsolicited decline_challenge must NOT notify p_dec_a
            ws_b.send_json({"type": "decline_challenge", "challenger_id": "p_dec_a"})
            ws_a.send_json({"type": "ping", "client_ts": 77.0})
            msg = _recv_until_type(ws_a, {"pong", "challenge_declined"})
            assert msg["type"] == "pong"


def test_arena_literal_dot_nickname_and_duplicate_resolution(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "test-secret")
    app = create_app(db_path=tmp_path / "nick_dup.db")

    with TestClient(app) as client:
        hub = app.state.arena_hub
        # Spawn an idle bot named ".", a bot-vs-bot pair ("BotX" vs "BotY"), and a bot named "DupHuman#2"
        r1 = hub.create_bots(nickname=".", skill_cps=3.0)
        dot_bot_id = r1[0]["bot_id"]
        r2 = hub.create_bots(nickname="BotX", skill_cps=3.0)
        r3 = hub.create_bots(nickname="BotY", skill_cps=3.0)
        bx_id, by_id = r2[0]["bot_id"], r3[0]["bot_id"]
        hub._start_room(hub.players[bx_id], hub.players[by_id])
        r4 = hub.create_bots(nickname="Alice#2", skill_cps=3.0)
        a2_bot_id = r4[0]["bot_id"]

        with (
            client.websocket_connect("/ws/arena") as ws_dot,
            client.websocket_connect("/ws/arena") as ws_bx,
            client.websocket_connect("/ws/arena") as ws_a1,
            client.websocket_connect("/ws/arena") as ws_a2,
            client.websocket_connect("/ws/arena") as ws_long1,
            client.websocket_connect("/ws/arena") as ws_long2,
        ):
            # Literal "." passes moderation, evicts the "." bot, gives human exact name
            ws_dot.send_json({"type": "join", "player_id": "p_dot", "nickname": "."})
            j_dot = _recv_until_type(ws_dot, {"joined"})
            assert j_dot["nickname"] == "."
            assert j_dot["nickname_adjusted"] is False
            assert dot_bot_id not in hub.bots
            assert dot_bot_id not in hub.players

            # Colliding with bot in bot-vs-bot room evicts bot and tears down room cleanly
            ws_bx.send_json({"type": "join", "player_id": "p_bx", "nickname": "BotX"})
            j_bx = _recv_until_type(ws_bx, {"joined"})
            assert j_bx["nickname"] == "BotX"
            assert j_bx["nickname_adjusted"] is False
            assert bx_id not in hub.bots
            assert hub.players[by_id].status == "idle"
            assert hub.players[by_id].room_id is None

            # Human colliding with another human gets #2 (evicting bot named Alice#2 too)
            ws_a1.send_json({"type": "join", "player_id": "p_al1", "nickname": "Alice"})
            j_a1 = _recv_until_type(ws_a1, {"joined"})
            assert j_a1["nickname"] == "Alice"
            assert j_a1["nickname_adjusted"] is False

            # Same player re-sending join keeps own nickname with nickname_adjusted=False
            ws_a1.send_json({
                "type": "join",
                "player_id": "p_al1",
                "nickname": "Alice",
                "session_token": j_a1["session_token"],
            })
            j_a1_again = _recv_until_type(ws_a1, {"joined"})
            assert j_a1_again["nickname"] == "Alice"
            assert j_a1_again["nickname_adjusted"] is False
            assert j_a1_again["invite_code"] == j_a1["invite_code"]

            ws_a2.send_json({"type": "join", "player_id": "p_al2", "nickname": "Alice"})
            j_a2 = _recv_until_type(ws_a2, {"joined"})
            assert j_a2["nickname"] == "Alice#2"
            assert j_a2["nickname_adjusted"] is True
            assert a2_bot_id not in hub.bots

            # 16-char nickname truncates base to 14 chars when appending #2
            long_nick = "一二三四五六七八九十甲乙丙丁戊己"
            assert len(long_nick) == 16
            ws_long1.send_json({"type": "join", "player_id": "p_l1", "nickname": long_nick})
            j_l1 = _recv_until_type(ws_long1, {"joined"})
            assert j_l1["nickname"] == long_nick
            ws_long2.send_json({"type": "join", "player_id": "p_l2", "nickname": long_nick})
            j_l2 = _recv_until_type(ws_long2, {"joined"})
            assert j_l2["nickname"] == f"{long_nick[:14]}#2"
            assert len(j_l2["nickname"]) == 16
            assert j_l2["nickname_adjusted"] is True


def test_arena_bot_name_collision_during_human_match_retires_on_end(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "bot_retire_match.db")
    with TestClient(app) as client:
        hub = app.state.arena_hub
        created = hub.create_bots(nickname="BusyBot", skill_cps=3.0)
        bot_id = created[0]["bot_id"]

        with (
            client.websocket_connect("/ws/arena") as ws_h1,
            client.websocket_connect("/ws/arena") as ws_h2,
        ):
            ws_h1.send_json({"type": "join", "player_id": "p_h1", "nickname": "HostOne", "role_pref": "police"})
            _recv_until_type(ws_h1, {"joined"})
            ws_h1.send_json({"type": "challenge", "target_id": bot_id})
            m = _recv_until_type(ws_h1, {"match_found"})
            rid = m["room_id"]

            # Second human takes "BusyBot" while bot is in a human match
            ws_h2.send_json({"type": "join", "player_id": "p_h2", "nickname": "BusyBot"})
            j_h2 = _recv_until_type(ws_h2, {"joined"})
            assert j_h2["nickname"] == "BusyBot"
            assert j_h2["nickname_adjusted"] is False

            assert bot_id in hub.bots
            assert hub.bots[bot_id].warmup_retiring is True
            assert hub.bots[bot_id].nickname == "BusyBot_离场"
            assert hub.rooms[rid].thief_name == "BusyBot_离场" or hub.rooms[rid].police_name == "BusyBot_离场"

            # Match finishes -> retiring bot vanishes immediately
            ws_h1.send_json({"type": "quit_match"})
            _recv_until_type(ws_h1, {"match_end"})
            assert bot_id not in hub.bots
            assert bot_id not in hub.players


def test_arena_invite_code_and_challenge_by_code(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "invite_code.db")
    with TestClient(app) as client:
        with (
            client.websocket_connect("/ws/arena") as ws_a,
            client.websocket_connect("/ws/arena") as ws_b,
            client.websocket_connect("/ws/arena") as ws_c,
        ):
            ws_a.send_json({"type": "join", "player_id": "p_ic_a", "nickname": "CodeA", "role_pref": "police"})
            j_a = _recv_until_type(ws_a, {"joined"})
            code_a = j_a["invite_code"]
            assert len(code_a) == 4 and code_a.isdigit()

            ws_b.send_json({"type": "join", "player_id": "p_ic_b", "nickname": "CodeB", "role_pref": "thief"})
            j_b = _recv_until_type(ws_b, {"joined"})
            code_b = j_b["invite_code"]
            assert len(code_b) == 4 and code_b.isdigit() and code_b != code_a

            snap_b = _recv_until_type(ws_b, {"lobby_snapshot"})
            lb_by_id = {row["player_id"]: row for row in snap_b["leaderboard"]}
            assert lb_by_id["p_ic_a"]["invite_code"] == code_a
            assert lb_by_id["p_ic_b"]["invite_code"] == code_b

            # Reconnect preserves invite_code
            with client.websocket_connect("/ws/arena") as ws_a2:
                ws_a2.send_json({
                    "type": "join",
                    "player_id": "p_ic_a",
                    "nickname": "CodeA",
                    "session_token": j_a["session_token"],
                })
                j_a2 = _recv_until_type(ws_a2, {"joined"})
                assert j_a2["invite_code"] == code_a

                # Invalid code -> target_not_found
                ws_a2.send_json({"type": "challenge", "target_code": "#0000"})
                e_nf = _recv_until_type(ws_a2, {"error"})
                assert e_nf["code"] == "target_not_found"
                assert e_nf["message"] == "未找到该编号玩家或对方已离线"

                # Self code -> cannot_challenge_self
                ws_a2.send_json({"type": "challenge", "target_code": f" #{code_a} "})
                e_self = _recv_until_type(ws_a2, {"error"})
                assert e_self["code"] == "cannot_challenge_self"
                assert e_self["message"] == "不能向自己发起约战"

                # Valid target_code with leading "#" and spaces -> incoming_challenge & match start
                ws_a2.send_json({"type": "challenge", "target_code": f" #{code_b} "})
                inc = _recv_until_type(ws_b, {"incoming_challenge"})
                assert inc["challenger_id"] == "p_ic_a"
                ws_b.send_json({"type": "accept_challenge", "challenger_id": "p_ic_a"})
                m_a = _recv_until_type(ws_a2, {"match_found"})
                m_b = _recv_until_type(ws_b, {"match_found"})
                assert m_a["room_id"] == m_b["room_id"]

                # Challenging busy player by invite_code -> target_busy
                ws_c.send_json({"type": "join", "player_id": "p_ic_c", "nickname": "CodeC"})
                _recv_until_type(ws_c, {"joined"})
                ws_c.send_json({"type": "challenge", "target_code": code_b})
                e_busy = _recv_until_type(ws_c, {"error"})
                assert e_busy["code"] == "target_busy"
                assert e_busy["message"] == "对方正在对局中，可从榜单观战排队"


def test_p0_static_caching_and_public_config_cache(tmp_path: Path) -> None:
    import copy

    app = create_app(db_path=tmp_path / "cache.db")
    hub = app.state.arena_hub
    with TestClient(app) as client:
        for route in ("/", "/arena", "/present", "/stage", "/board", "/arena-admin", "/admin", "/play"):
            resp = client.get(route)
            assert resp.status_code == 200
            assert resp.headers.get("cache-control") == "no-cache"

        r_ver = client.get("/static/js/arena_entry.js?v=99")
        assert r_ver.status_code == 200
        assert r_ver.headers.get("cache-control") == "public, max-age=31536000, immutable"

        r_cfg = client.get("/static/arena/config/rules.json")
        assert r_cfg.status_code == 200
        assert r_cfg.headers.get("cache-control") == "no-cache"

        r_cfg_ver = client.get("/static/arena/config/rules.json?v=1")
        assert r_cfg_ver.status_code == 200
        assert r_cfg_ver.headers.get("cache-control") == "public, max-age=31536000, immutable"

        r_other = client.get("/static/js/arena_entry.js")
        assert r_other.status_code == 200
        assert r_other.headers.get("cache-control") == "public, max-age=300"

        r_missing = client.get("/static/does_not_exist.js?v=1")
        assert r_missing.status_code == 404
        assert r_missing.headers.get("cache-control") != "public, max-age=31536000, immutable"

        # /api/arena/public-config caches bytes and invalidates on rules/cards/reset
        p1 = client.get("/api/arena/public-config")
        assert p1.status_code == 200
        assert p1.headers.get("cache-control") == "no-cache"
        raw1 = hub.get_public_config_bytes()
        assert hub.get_public_config_bytes() is raw1

        new_rules = copy.deepcopy(hub.rules)
        new_rules["match"]["round_duration_sec"] = 45
        hub.update_rules(new_rules, persist=False)
        assert hub._public_config_bytes is None
        raw2 = hub.get_public_config_bytes()
        assert raw2 != raw1
        assert json.loads(raw2)["rules"]["match"]["round_duration_sec"] == 45

        new_cards = copy.deepcopy(hub.cards)
        new_cards[0]["weight"] = 123
        hub.update_cards(new_cards, persist=False)
        assert hub._public_config_bytes is None
        raw3 = hub.get_public_config_bytes()
        assert json.loads(raw3)["cards"][0]["weight"] == 123

        hub.reset_config_defaults(persist=False)
        assert hub._public_config_bytes is None
        assert json.loads(hub.get_public_config_bytes())["rules"]["match"]["round_duration_sec"] == 60


def test_p0_lean_tick_guarded_lobby_and_hot_path_caches() -> None:
    import copy
    from web.server.arena_hub import MatchRoom, PlayerSession, _pack_frame

    assert _pack_frame('{"type":"ping"}') == ('{"type":"ping"}', 15)
    assert _pack_frame('{"t":"中"}') == ('{"t":"中"}', len('{"t":"中"}'.encode("utf-8")))

    hub = ArenaHub()
    room = MatchRoom(
        room_id="r_lean",
        police_id="p_1",
        thief_id="p_2",
        police_name="P1",
        thief_name="P2",
        started_at=10.0,
    )
    idle_tick = json.loads(hub._build_room_tick_json(room, 11.0))
    for omitted in ("server_ts", "elapsed_sec", "gap_m", "shared_fever", "police_debuff", "thief_debuff"):
        assert omitted not in idle_tick
    assert idle_tick["thief_stumble"] is False
    assert idle_tick["thief_panic"] == 0
    assert idle_tick["police_stumble"] is False

    room.shared_fever_until = 15.0
    room.police_debuff = {"id": "banana_peel", "until": 15.0}
    room.thief_debuff = {"id": "key_swap", "until": 15.0}
    active_tick = json.loads(hub._build_room_tick_json(room, 11.0))
    assert active_tick["shared_fever"] is True
    assert active_tick["police_debuff"] == "banana_peel"
    assert active_tick["thief_debuff"] == "key_swap"

    # Guarded lobby_snapshot skips build when no connected human is idle/matching and omits rooms
    hub._mark_leaderboard_dirty()
    hub._lobby_snapshot_cache = None
    hub._broadcast_lobby_snapshot()
    assert hub._lobby_snapshot_dirty is True
    assert hub._lobby_snapshot_cache is None

    snap = json.loads(hub._build_lobby_snapshot_json())
    assert "rooms" not in snap

    # Lazy full leaderboard build: compact refresh does not populate full rows
    hub.players["p_lazy"] = PlayerSession(player_id="p_lazy", nickname="Lazy", passives={"zone_left": 1})
    hub._set_player_invite_code(hub.players["p_lazy"], "1234")
    hub._leaderboard_cache_full = []
    hub._mark_leaderboard_dirty()
    compact = hub._build_leaderboard(10, compact=True)
    assert len(compact) == 1
    assert hub._leaderboard_cache_full == []
    assert hub._leaderboard_full_dirty is True
    full = hub._build_leaderboard(10, compact=False)
    assert full[0]["passives"] == {"zone_left": 1}
    assert hub._leaderboard_full_dirty is False

    # speed_mul cache updates on passives changes, update_cards, and update_rules
    sess = hub.players["p_lazy"]
    assert hub._refresh_speed_multiplier(sess) > 1.0
    assert hub._speed_multiplier(sess) == sess.speed_mul
    old_mul = sess.speed_mul
    new_rules = copy.deepcopy(hub.rules)
    new_rules["roguelike"]["speed_multiplier_cap"] = 1.02
    hub.update_rules(new_rules, persist=False)
    assert sess.speed_mul == 1.02 and sess.speed_mul < old_mul
    hub.reset_config_defaults(persist=False)
    assert sess.speed_mul == old_mul

    # _player_by_invite_code index stays clean across delete
    assert hub._player_by_invite_code.get("1234") == "p_lazy"
    assert hub.delete_player("p_lazy") is True
    assert "1234" not in hub._player_by_invite_code


def test_p0_writer_batch_drain_bytes_and_priority() -> None:
    from web.server.arena_hub import PlayerSession

    class _BurstWs:
        def __init__(self) -> None:
            self.sent: list[str] = []

        async def send_text(self, text: str) -> None:
            self.sent.append(text)

        async def close(self, code: int = 1000) -> None:
            pass

    async def _run() -> None:
        hub = ArenaHub()
        ws = _BurstWs()
        sess = PlayerSession(player_id="p_burst", nickname="Burst", ws=ws)  # type: ignore[arg-type]
        hub.players["p_burst"] = sess
        hub._connected_humans.add("p_burst")
        hub._start_writer(sess)

        total_bytes = 0
        for i in range(10):
            txt = json.dumps({"type": "room_tick", "seq": i})
            total_bytes += len(txt)
            hub._enqueue(sess, txt, droppable=True)
        rel = '{"type":"chaos_event","id":"中文"}'
        total_bytes += len(rel.encode("utf-8"))
        hub._enqueue(sess, rel, droppable=False)

        await asyncio.sleep(0.05)
        assert json.loads(ws.sent[0])["type"] == "chaos_event"
        assert len(ws.sent) == 11
        assert hub.messages_out == 11
        assert hub.bytes_out == total_bytes
        await hub.stop()
        assert "p_burst" not in hub._connected_humans

    asyncio.run(_run())


def test_json_helpers_pack_frame_and_public_config_bytes() -> None:
    import pytest
    from web.server.arena_hub import _json_loads, _pack_frame

    ascii_payload = {"type": "ping", "seq": 7}
    ascii_text, ascii_len = _pack_frame(ascii_payload)
    assert ascii_len == len(ascii_text.encode("utf-8"))
    assert _json_loads(ascii_text) == ascii_payload

    zh_payload = {"type": "notice", "msg": "厚德大道"}
    zh_text, zh_len = _pack_frame(zh_payload)
    assert zh_len == len(zh_text.encode("utf-8"))
    assert zh_len > len(zh_text)
    assert _json_loads(zh_text.encode("utf-8")) == zh_payload

    str_frame, str_len = _pack_frame(zh_text)
    assert str_frame == zh_text
    assert str_len == zh_len

    with pytest.raises((json.JSONDecodeError, ValueError)):
        _json_loads("{bad json")

    hub = ArenaHub()
    cfg_bytes = hub.get_public_config_bytes()
    assert isinstance(cfg_bytes, bytes)
    parsed = _json_loads(cfg_bytes)
    assert "rules" in parsed and "cards" in parsed and "shop" in parsed
