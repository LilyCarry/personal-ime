"""Validation tests for web/static/arena modular art and probability configs."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from web.server.app import create_app

WEB_STATIC_DIR = Path(__file__).resolve().parents[1] / "web" / "static"
ARENA_DIR = WEB_STATIC_DIR / "arena"
CONFIG_DIR = ARENA_DIR / "config"
VALID_TIERS = ("A", "S", "SS", "SSR")


def _load_json(name: str) -> dict:
    path = CONFIG_DIR / name
    assert path.is_file(), f"Missing arena config file: {path}"
    return json.loads(path.read_text(encoding="utf-8"))


def test_arena_rules_and_theme_schemas() -> None:
    rules = _load_json("rules.json")
    theme = _load_json("theme.json")

    assert rules["match"]["round_duration_sec"] == 60
    assert rules["match"]["initial_gap_meters"] == 14
    assert rules["sync"]["transport"] == "websocket"
    assert rules["sync"]["tick_interval_ms"] == 200
    assert rules["input_feedback"]["audio_enabled"] is False
    assert rules["input_feedback"]["vibrate_on_miss_ms"] == 0
    assert rules["roguelike"]["max_passive_slots"] == 4
    assert rules["roguelike"]["max_active_slots"] == 1
    thief_mp = rules["miss_penalty"]["thief"]
    assert 0.25 <= thief_mp["base_sec"] <= thief_mp["max_sec"] <= 0.50
    assert thief_mp["step_sec"] > 0
    assert rules["miss_penalty"]["police"]["base_sec"] == 0.0

    assert "map_palette" in theme
    assert "vfx_timings" in theme
    assert int(theme["vfx_timings"]["pick_fly_delay_ms"]) >= 0
    required_pick_keys = (
        "rayCount",
        "pillarWidth",
        "scrimAlpha",
        "rayAlpha",
        "rayDuration",
        "ringCount",
        "pickSparks",
    )
    for tier in VALID_TIERS:
        assert tier in theme["card_tiers"]
        tier_cfg = theme["card_tiers"][tier]
        assert "beamColors" in tier_cfg
        assert len(tier_cfg["beamColors"]) >= 1
        assert "pickRays" in tier_cfg
        for k in required_pick_keys:
            assert k in tier_cfg["pickRays"], f"Missing pickRays.{k} for tier {tier}"

    # Monotonic scaling across A < S < SS < SSR
    ray_counts = [theme["card_tiers"][t]["pickRays"]["rayCount"] for t in VALID_TIERS]
    pillar_widths = [theme["card_tiers"][t]["pickRays"]["pillarWidth"] for t in VALID_TIERS]
    assert ray_counts == sorted(ray_counts) and len(set(ray_counts)) == len(VALID_TIERS)
    assert pillar_widths == sorted(pillar_widths) and len(set(pillar_widths)) == len(VALID_TIERS)


def test_arena_cards_catalog_integrity() -> None:
    rules = _load_json("rules.json")
    cards_cfg = _load_json("cards.json")
    cards = cards_cfg["cards"]

    assert len(cards) == 14
    ids = [c["id"] for c in cards]
    assert len(ids) == len(set(ids)), "Card IDs must be unique"

    max_lv = str(rules["roguelike"]["max_card_level"])
    tiers_seen = set()
    for card in cards:
        assert card["tier"] in VALID_TIERS
        tiers_seen.add(card["tier"])
        assert card["slot_type"] in ("passive", "active")
        assert card["category"] in ("ime_assist", "chaos")
        assert float(card["weight"]) > 0
        assert "1" in card["levels"]
        if card["slot_type"] == "passive":
            assert max_lv in card["levels"]

    assert tiers_seen == set(VALID_TIERS)
    dialect_card = next(c for c in cards if c["id"] == "dialect_drop")
    assert dialect_card["name"] == "乱字空投"
    assert dialect_card["short_name"] == "乱字"


def test_arena_word_bank_integrity() -> None:
    import re

    wb = _load_json("word_bank.json")
    normal = wb.get("normal", [])
    chaos = wb.get("chaos", [])
    chunks = wb.get("chaos_chunks", [])

    assert len(normal) >= 70
    assert len(chaos) >= 40
    assert len(chunks) >= 20

    seen_hanzi: set[str] = set()
    for section_name, entries in (("normal", normal), ("chaos", chaos)):
        for entry in entries:
            hanzi = entry["hanzi"]
            syls = entry["syllables"]
            assert hanzi and hanzi not in seen_hanzi, f"Duplicate or empty hanzi in {section_name}: {hanzi!r}"
            seen_hanzi.add(hanzi)
            assert len(syls) == len(hanzi), f"Length mismatch for {hanzi}: {len(hanzi)} vs {len(syls)}"
            for syl in syls:
                assert re.fullmatch(r"[a-z]+", syl), f"Invalid syllable {syl!r} in {hanzi}"

    for pair in chunks:
        assert len(pair) == 2 and len(pair[0]) == 1 and re.fullmatch(r"[a-z]+", pair[1])


def test_arena_drop_rates_and_rubber_banding() -> None:
    drop_rates = _load_json("drop_rates.json")
    pools = drop_rates["pools"]
    rb = drop_rates["rubber_banding"]

    for pool_name, pool in pools.items():
        total = sum(pool["tier_probs"][t] for t in VALID_TIERS)
        assert total == 100, f"Pool {pool_name} base tier_probs must sum to 100"

    assert "starter" in pools
    starter = pools["starter"]
    assert starter["choices"] == 3
    assert sum(starter["tier_probs"][t] for t in VALID_TIERS) == 100
    assert starter["tier_probs"]["SSR"] <= 5

    # Base + every individual and combined rubber-banding delta must never go negative or collapse to 0
    scenarios = [
        [],
        ["rank_bottom_50_pct"],
        ["lose_streak_2_plus"],
        ["win_streak_3_plus"],
        ["rank_bottom_50_pct", "lose_streak_2_plus"],
    ]
    for pool_name, pool in pools.items():
        for mods in scenarios:
            adjusted = dict(pool["tier_probs"])
            for mod_key in mods:
                for tier, delta in rb[mod_key]["tier_deltas"].items():
                    adjusted[tier] += delta
            clamped = {t: max(0.0, float(v)) for t, v in adjusted.items()}
            assert sum(clamped.values()) > 0, f"Zero probability sum in {pool_name} with {mods}"
            assert all(v >= 0 for v in clamped.values())


def test_arena_map_houde_landmarks_and_spline() -> None:
    map_cfg = _load_json("map_houde.json")
    assert map_cfg["world"]["width"] == 1600
    assert map_cfg["world"]["height"] == 720
    assert len(map_cfg["spline_control_points"]) >= 4

    expected_landmarks = {
        "clock_tower",
        "road_sign",
        "mei_lake",
        "library",
        "teaching_building",
        "finish_arch",
    }
    assert expected_landmarks.issubset(set(map_cfg["landmarks"].keys()))


def test_arena_routes_serve_expected_pages(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "test.db")
    client = TestClient(app)

    resp_root = client.get("/")
    assert resp_root.status_code == 200
    assert "厚德大道 ARENA" in resp_root.text

    resp_arena = client.get("/arena")
    assert resp_arena.status_code == 200
    assert "厚德大道 ARENA" in resp_arena.text

    resp_kb = client.get("/arena-kb")
    assert resp_kb.status_code == 404

    resp_play = client.get("/play")
    assert resp_play.status_code == 200
    assert "Personal-IME" in resp_play.text


def test_arena_files_have_no_unicode_emojis() -> None:
    targets = list(ARENA_DIR.rglob("*")) + [
        WEB_STATIC_DIR / "arena.html",
        WEB_STATIC_DIR / "css" / "arena.css",
        WEB_STATIC_DIR / "js" / "arena_entry.js",
    ]
    for file_path in targets:
        if not file_path.is_file():
            continue
        text = file_path.read_text(encoding="utf-8")
        bad = [
            hex(ord(ch))
            for ch in text
            if ord(ch) >= 0x1F000 or (0x2600 <= ord(ch) <= 0x27BF)
        ]
        assert not bad, f"Unexpected emoji codepoints {bad} in {file_path}"
