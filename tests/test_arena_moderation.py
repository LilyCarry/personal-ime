"""Unit and WebSocket integration tests for pure-blacklist arena text moderation."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from web.server.app import create_app
from web.server.arena_hub import ArenaHub
from web.server.moderation import TextModerator, sanitize_text


def _recv_until_type(ws, target_types: set[str], max_reads: int = 12) -> dict:
    for _ in range(max_reads):
        msg = ws.receive_json()
        if msg.get("type") in target_types:
            return msg
    raise AssertionError(f"Did not receive any of {target_types} within {max_reads} messages")


def test_sanitize_text_strips_control_zero_width_bidi_zalgo_and_collapses() -> None:
    raw = " \x00Hello\u200b\ufeff\u202e\u2066\t\n  Wo\u0301\u0308rld\u0336!  "
    assert sanitize_text(raw, 32) == "Hello World!"
    assert sanitize_text("  a\r\n\tb   c  ", 5) == "a b c"
    assert sanitize_text("\x00\u200b\u200f\u2060\ufeff\u202a\u0300\u0301", 16) == ""
    assert sanitize_text("abcdef", 4) == "abcd"
    assert sanitize_text("ab   cd", 3) == "ab"


def test_pure_blacklist_blocks_evasion_with_no_allowlist_bypass(tmp_path: Path) -> None:
    (tmp_path / "block_alpha.txt").write_text(
        "# synthetic test entries\nbadtoken_alpha\nforbid_xyz\n",
        encoding="utf-8",
    )
    # Even if an allowlist.txt file is present on disk, pure blacklist must ignore it
    (tmp_path / "allowlist.txt").write_text("badtoken_alpha\n", encoding="utf-8")

    mod = TextModerator(tmp_path)
    st = mod.stats()
    assert st["total_terms"] == 2
    assert st["nickname_only_terms"] == 0
    assert "allowlist_count" not in st
    assert st["files"] == [{"name": "block_alpha.txt", "scope": "global", "count": 2}]

    # Direct match (never bypassed)
    allowed, cat = mod.check_text("hello badtoken_alpha world")
    assert allowed is False
    assert cat == "block_alpha"
    assert "badtoken" not in (cat or "")

    # NFKC fullwidth + uppercase evasion
    allowed_fw, cat_fw = mod.check_text(
        "\uff22\uff21\uff24\uff34\uff2f\uff2b\uff25\uff2e\uff3f\uff21\uff2c\uff30\uff28\uff21"
    )
    assert allowed_fw is False
    assert cat_fw == "block_alpha"

    # Punctuation and whitespace splitting evasion
    allowed_sep, cat_sep = mod.check_text("f.o*r b-i|d_x·y•z")
    assert allowed_sep is False
    assert cat_sep == "block_alpha"

    # Safe text passes
    assert mod.check_text("Houde Avenue Runner") == (True, None)


def test_nickname_only_blocklist_scopes(tmp_path: Path) -> None:
    (tmp_path / "block_global.txt").write_text("badtoken_alpha\n", encoding="utf-8")
    (tmp_path / "block_nick_campus.txt").write_text("campus_official\nzzu_impersonate\n", encoding="utf-8")

    mod = TextModerator(tmp_path)
    st = mod.stats()
    assert st["total_terms"] == 3
    assert st["nickname_only_terms"] == 2
    assert st["files"] == [
        {"name": "block_global.txt", "scope": "global", "count": 1},
        {"name": "block_nick_campus.txt", "scope": "nickname", "count": 2},
    ]

    # Global blacklist blocks in both global and nickname scopes
    assert mod.check_text("badtoken_alpha", scope="global") == (False, "block_global")
    assert mod.check_text("badtoken_alpha", scope="nickname") == (False, "block_global")

    # Nickname-only blacklist blocks in nickname scope, allows in global scope
    assert mod.check_text("c.a.m.p.u.s_official", scope="nickname") == (False, "block_nick_campus")
    assert mod.check_text("ZZU_Impersonate", scope="nickname") == (False, "block_nick_campus")
    assert mod.check_text("campus_official hello", scope="global") == (True, None)
    assert mod.check_text("zzu_impersonate event", scope="global") == (True, None)


def test_missing_or_empty_moderation_dir_is_safe(tmp_path: Path) -> None:
    missing = tmp_path / "does_not_exist"
    mod = TextModerator(missing)
    st = mod.stats()
    assert st["total_terms"] == 0
    assert st["nickname_only_terms"] == 0
    assert st["files"] == []
    assert mod.check_text("anything goes when empty") == (True, None)

    empty_dir = tmp_path / "empty_dir"
    empty_dir.mkdir()
    mod_empty = TextModerator(empty_dir)
    reloaded = mod_empty.reload()
    assert reloaded["total_terms"] == 0
    assert reloaded["nickname_only_terms"] == 0
    assert mod_empty.check_text("normal nickname", scope="nickname") == (True, None)
    assert sanitize_text("a\u200bb\x00c", 16) == "abc"


def test_ws_moderation_blocks_nickname_and_megaphone_without_coin_loss(
    tmp_path: Path,
    monkeypatch,
) -> None:
    mod_dir = tmp_path / "mod_rules"
    mod_dir.mkdir()
    (mod_dir / "block_test.txt").write_text("badtoken_alpha\nforbid_xyz\n", encoding="utf-8")
    (mod_dir / "block_nick_campus.txt").write_text("nick_reserved\n", encoding="utf-8")

    monkeypatch.setenv("ARENA_MODERATION_DIR", str(mod_dir))
    app = create_app(db_path=tmp_path / "mod_ws.db")

    with TestClient(app) as client:
        # 1. Brand new player joining with blocked global or nickname-only term gets fallback + error
        with client.websocket_connect("/ws/arena") as ws_new:
            ws_new.send_json({"type": "join", "player_id": "p_test9999", "nickname": "b.adtoken_alpha"})
            joined = _recv_until_type(ws_new, {"joined"})
            err = _recv_until_type(ws_new, {"error"})
            assert joined["nickname"] == "厚德选手_9999"
            assert joined["coins"] == 40
            assert err["code"] == "nickname_blocked"
            assert "不适宜" in err["message"]
            assert "badtoken" not in err["message"]

            # Nickname-only blocked term is also rejected on join
            ws_new.send_json({"type": "join", "player_id": "p_test9999", "nickname": "n.i.c.k_reserved"})
            joined_nick = _recv_until_type(ws_new, {"joined"})
            err_nick = _recv_until_type(ws_new, {"error"})
            assert joined_nick["nickname"] == "厚德选手_9999"
            assert err_nick["code"] == "nickname_blocked"

            # Subsequent clean rename works on the same session
            ws_new.send_json({"type": "join", "player_id": "p_test9999", "nickname": "HoudeRunner01"})
            joined2 = _recv_until_type(ws_new, {"joined"})
            assert joined2["nickname"] == "HoudeRunner01"

        # 2. Existing player keeps old name on blocked rename; megaphone uses global scope only
        with client.websocket_connect("/ws/arena") as ws_user:
            ws_user.send_json({"type": "join", "player_id": "p_alice01", "nickname": "ValidAlice"})
            j1 = _recv_until_type(ws_user, {"joined"})
            assert j1["nickname"] == "ValidAlice"
            assert j1["coins"] == 40

            ws_user.send_json({"type": "join", "player_id": "p_alice01", "nickname": "forbid_xyz"})
            j2 = _recv_until_type(ws_user, {"joined"})
            err2 = _recv_until_type(ws_user, {"error"})
            assert j2["nickname"] == "ValidAlice"
            assert j2["coins"] == 40
            assert err2["code"] == "nickname_blocked"

            # Empty-after-sanitization megaphone: zero coin deduction
            ws_user.send_json({"type": "shop_buy", "item_id": "megaphone", "text": "\x00\u200b\u202e\u0301"})
            res_empty = _recv_until_type(ws_user, {"shop_result"})
            assert res_empty["ok"] is False
            assert res_empty["coins"] == 40

            # Global-blocked megaphone: zero coin deduction, no cooldown triggered
            ws_user.send_json({"type": "shop_buy", "item_id": "megaphone", "text": "hello f.o.r.b.i.d_xyz"})
            res_blocked = _recv_until_type(ws_user, {"shop_result"})
            assert res_blocked["ok"] is False
            assert res_blocked["coins"] == 40
            assert "未扣金币" in res_blocked["message"]

            # Nickname-only term IS allowed in global megaphone and succeeds immediately
            ws_user.send_json({"type": "shop_buy", "item_id": "megaphone", "text": "hello nick_reserved fans!"})
            res_ok = _recv_until_type(ws_user, {"shop_result"})
            assert res_ok["ok"] is True
            assert res_ok["coins"] == 20


def test_admin_sanitization_strips_invisible_and_combining_chars(tmp_path: Path) -> None:
    hub = ArenaHub(moderation_dir=tmp_path)
    bots = hub.create_bots(nickname="Bot\u200b\x00One\u0301", count=1)
    bot_id = bots[0]["bot_id"]
    assert bots[0]["nickname"] == "BotOne"

    updated = hub.update_player(bot_id, {"nickname": "Clean\u202e\ufeffName\u0308"})
    assert updated is not None
    assert updated["nickname"] == "CleanName"

    ann = hub.admin_send_announcement(text="Notice\x00\u200b\nLine2\u0301", sender="Admin\u202e")
    assert ann["text"] == "Notice Line2"
    assert ann["sender"] == "Admin"


def test_moderation_symbol_evasion_and_corrupt_file_resilience(tmp_path: Path) -> None:
    (tmp_path / "block_sym.txt").write_text("badtoken_sym\n", encoding="utf-8")
    # Write invalid UTF-8 bytes into a second block file; reload must skip it safely
    (tmp_path / "block_corrupt.txt").write_bytes(b"\xff\xfe\x80\x81invalid")

    mod = TextModerator(tmp_path)
    st = mod.stats()
    assert st["total_terms"] == 1
    assert [f["name"] for f in st["files"]] == ["block_sym.txt"]

    # Unicode symbol (S) and punctuation (P) insertion evasion must still be blocked
    allowed, cat = mod.check_text("b\u00b1a\u00d7d\u00a7t\u20acoken_sym")
    assert allowed is False
    assert cat == "block_sym"
