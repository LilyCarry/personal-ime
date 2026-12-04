"""Unit and integration tests for model.mobile_tier3."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from model.ime_server import build_typo_variants

_CKPT_BEST = ROOT_DIR / "checkpoints" / "mobile_29m" / "best.pt"
_DICT_8105 = Path(r"C:\Users\xu762\AppData\Roaming\Rime\cn_dicts\8105.dict.yaml")


def _make_stub_engine(vocab: dict[str, int], dict_path: Path):
    from model.mobile_tier3 import Mobile29MTier3Engine, build_syllable_to_tids
    from model.train_mobile_small import CharTokenizer

    eng = object.__new__(Mobile29MTier3Engine)
    eng.tok = CharTokenizer(vocab)
    eng.syll_to_tids, all_sylls = build_syllable_to_tids(dict_path, eng.tok)
    eng.typed_map = build_typo_variants(all_sylls)
    eng.model = None
    eng.device = "cpu"
    eng.use_cuda_autocast = False
    return eng


def test_build_syllable_to_tids_and_match_at_without_checkpoint(tmp_path: Path) -> None:
    dict_file = tmp_path / "mini.dict.yaml"
    dict_file.write_text(
        "\n".join(
            [
                "---",
                "name: mini",
                "...",
                "# comment",
                "一\tyi\t100",
                "下\txia\t100",
                "试\tshi\t100",
                "着\tzhe\t50",
                "着\tzhao\t50",
                "未收录\twei\t10",
                "缺\tque\t10",
            ]
        ),
        encoding="utf-8",
    )
    vocab = {"<pad>": 0, "<unk>": 6, "一": 10, "下": 11, "试": 12, "着": 13}
    eng = _make_stub_engine(vocab, dict_file)

    assert eng.syll_to_tids["yi"] == [10]
    assert eng.syll_to_tids["xia"] == [11]
    assert eng.syll_to_tids["shi"] == [12]
    assert eng.syll_to_tids["zhe"] == [13]
    assert eng.syll_to_tids["zhao"] == [13]
    assert "que" not in eng.syll_to_tids
    assert "wei" not in eng.syll_to_tids

    memo: dict[int, list[tuple[int, int, float]]] = {}
    # At pos=0 of "yixa", "yi" matches tid=10 with end_pos=2, penalty=0.0 (beating prefix "y" at ep=1)
    matches_0 = dict((tid, (ep, pen)) for tid, ep, pen in eng._match_at("yixa", 0, memo))
    assert matches_0[10] == (2, 0.0)
    assert 0 in memo

    # At pos=2 of "yixa", omitted-i typo "xa" matches "xia" (tid=11) with end_pos=4, penalty=3.0
    # (preferred over prefix "x" with end_pos=3, penalty=0.9 because longer end_pos wins)
    matches_2 = dict((tid, (ep, pen)) for tid, ep, pen in eng._match_at("yixa", 2, memo))
    assert matches_2[11] == (4, 3.0)

    # Swap hs -> sh matches "shi" (tid=12) at end_pos=2, penalty=3.0
    matches_hs = dict((tid, (ep, pen)) for tid, ep, pen in eng._match_at("hs", 0, {}))
    assert matches_hs[12] == (2, 3.0)

    # Multi-reading char "着" on "zhe" deduplicates to best (end_pos=3, penalty=0.0)
    matches_zhe = [m for m in eng._match_at("zhe", 0, {}) if m[0] == 13]
    assert matches_zhe == [(13, 3, 0.0)]


def test_predict_input_validation_without_checkpoint(tmp_path: Path) -> None:
    dict_file = tmp_path / "mini.dict.yaml"
    dict_file.write_text("...\n一\tyi\t100\n", encoding="utf-8")
    eng = _make_stub_engine({"<pad>": 0, "一": 10}, dict_file)

    assert eng.predict("你好", "") == ([], 0.0)
    assert eng.predict("你好", "yi123") == ([], 0.0)
    assert eng.predict("你好", "a" * 37) == ([], 0.0)
    assert eng.predict("你好", "qqq") == ([], 0.0)


@pytest.mark.skipif(
    not _CKPT_BEST.exists() or not _DICT_8105.exists(),
    reason="mobile_29m checkpoint or 8105.dict.yaml not available",
)
def test_mobile29m_cpu_int8_integration() -> None:
    from model.mobile_tier3 import Mobile29MTier3Engine

    eng = Mobile29MTier3Engine(device="cpu", quantize_int8=True)

    cands1, ms1 = eng.predict("刚下课好饿，", "wmxqcf")
    assert len(cands1) >= 1
    assert len(cands1) <= 3
    assert len(cands1) == len(set(cands1))
    assert ms1 > 0.0
    assert all(len(c) >= 4 and all(ch in eng.tok.vocab for ch in c) for c in cands1)
    assert any(c.startswith("我们") and c.endswith("吃饭") for c in cands1)

    cands2, ms2 = eng.predict("然后把日志完善", "yixa")
    assert len(cands2) >= 1
    assert len(cands2) <= 3
    assert len(cands2) == len(set(cands2))
    assert ms2 > 0.0
    assert "一下" in cands2
