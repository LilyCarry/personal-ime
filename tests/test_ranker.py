"""model.ranker 模块单元测试。"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from model.ranker import KeystrokeRanker, build_prefix_plan

DIR_8M = ROOT_DIR / "checkpoints" / "msime_keystroke_8m"
DIR_25M = ROOT_DIR / "checkpoints" / "msime_keystroke_25m"


def test_build_prefix_plan_dedup_and_visibility() -> None:
    # Candidates: [10, 20, 30], [10, 20, 40], [50]
    # Shared prefix [10] -> node 0 (global idx 3)
    # Shared prefix [10, 20] -> node 1 (global idx 4)
    # Last chars (30, 40, 50) do not allocate new nodes.
    nodes, positions, visible, cands, steps, lengths = build_prefix_plan(
        [[10, 20, 30], [10, 20, 40], [50]],
        ctx_len=3,
        max_positions=256,
    )
    assert nodes.tolist() == [10, 20]
    assert positions.tolist() == [3, 4]
    assert visible.shape == (2, 5)
    # Node 0 sees context (0,1,2) and itself (3), not node 1 (4)
    assert visible[0].tolist() == [True, True, True, True, False]
    # Node 1 sees context (0,1,2), ancestor node 0 (3), and itself (4)
    assert visible[1].tolist() == [True, True, True, True, True]

    assert lengths.tolist() == [3, 3, 1]
    assert cands.tolist() == [[10, 20, 30], [10, 20, 40], [50, 0, 0]]
    assert steps.tolist() == [[2, 3, 4], [2, 3, 4], [2, 0, 0]]


def test_build_prefix_plan_single_char_only_yields_zero_new_nodes() -> None:
    nodes, positions, visible, cands, steps, lengths = build_prefix_plan(
        [[11], [12]],
        ctx_len=2,
        max_positions=256,
    )
    assert nodes.shape == (0,)
    assert positions.shape == (0,)
    assert visible.shape == (0, 2)
    assert np.array_equal(steps, np.array([[1], [1]], dtype=np.int64))
    assert lengths.tolist() == [1, 1]


@pytest.mark.skipif(not (DIR_8M / "lm_step.ort").exists(), reason="msime 8M checkpoint not present")
def test_msime_8m_ranking_sanity() -> None:
    ranker = KeystrokeRanker(DIR_8M)
    ranked = ranker.rerank("把脏库", ["闪一下", "删一下", "山一下"])
    assert ranked[0][0] == "删一下"
    ranked_single = ranker.rerank("我打算去", ["吃", "迟", "池"])
    assert ranked_single[0][0] == "吃"
    assert ranker.score_candidates("你好", []) == []


@pytest.mark.skipif(not (DIR_25M / "lm_step.ort").exists(), reason="msime 25M checkpoint not present")
def test_msime_25m_ranking_sanity() -> None:
    ranker = KeystrokeRanker(DIR_25M)
    ranked = ranker.rerank("把脏库", ["闪一下", "删一下", "山一下"])
    assert ranked[0][0] == "删一下"
    ranked_chat = ranker.rerank("妈", ["你喝吧", "你和爸"])
    assert ranked_chat[0][0] == "你和爸"
