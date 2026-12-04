"""
Lightweight ONNX Runtime wrapper for msime keystroke-level Chinese IME rerankers
(e.g., msime/pinyin-ime-keystroke-reranker-8M and -25M).

Each model exposes a single incremental step graph (`lm_step.ort`) supporting:
1. Context prefill with KV cache (`cache_k`, `cache_v`, `cache_h`, `cache_z`).
2. Deduplicated candidate prefix-tree scoring in a single batched ONNX call.
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import numpy as np
import onnxruntime as ort


@dataclass(frozen=True)
class ContextState:
    """Cached Transformer KV/hidden state for a given context string."""

    context_key: str
    ctx_len: int
    cache_k: np.ndarray
    cache_v: np.ndarray
    cache_h: np.ndarray
    cache_z: np.ndarray


def build_prefix_plan(
    encoded_candidates: Sequence[Sequence[int]],
    ctx_len: int,
    max_positions: int,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Build deduplicated prefix-tree nodes, visibility mask, and batched candidate tensors.

    Only prefixes of length 1..L-1 need new Transformer nodes; the final character of
    each candidate is predicted from its preceding prefix node (or `ctx_len - 1` for L=1).
    """
    if ctx_len <= 0:
        raise ValueError("ctx_len must be >= 1 (at least BOS)")

    node_tokens: list[int] = []
    node_positions: list[int] = []
    node_ancestors: list[list[int]] = []
    # Map (parent_new_idx_or_-1, token_id) -> new_node_idx (0..N-1)
    trie: dict[tuple[int, int], int] = {}

    cand_steps: list[list[int]] = []
    cand_tokens: list[list[int]] = []
    lengths: list[int] = []

    for tok_ids in encoded_candidates:
        if not tok_ids:
            raise ValueError("Candidate token sequence must be non-empty")
        step_seq: list[int] = []
        pred_global_idx = ctx_len - 1
        parent_local = -1
        for pos_offset, tid in enumerate(tok_ids):
            step_seq.append(pred_global_idx)
            if pos_offset == len(tok_ids) - 1:
                break
            pos = ctx_len + pos_offset
            if pos >= max_positions:
                raise ValueError(
                    f"Candidate exceeds max_positions={max_positions} (pos={pos})"
                )
            key = (parent_local, tid)
            local_idx = trie.get(key)
            if local_idx is None:
                local_idx = len(node_tokens)
                trie[key] = local_idx
                node_tokens.append(tid)
                node_positions.append(pos)
                anc = ([] if parent_local == -1 else node_ancestors[parent_local]) + [local_idx]
                node_ancestors.append(anc)
            parent_local = local_idx
            pred_global_idx = ctx_len + local_idx

        cand_tokens.append(list(tok_ids))
        cand_steps.append(step_seq)
        lengths.append(len(tok_ids))

    n_new = len(node_tokens)
    n_cand = len(cand_tokens)
    max_lb = max(lengths)

    nodes_arr = np.array(node_tokens, dtype=np.int64)
    positions_arr = np.array(node_positions, dtype=np.int64)
    visible_arr = np.zeros((n_new, ctx_len + n_new), dtype=bool)
    if n_new > 0:
        visible_arr[:, :ctx_len] = True
        for i, anc_list in enumerate(node_ancestors):
            for anc in anc_list:
                visible_arr[i, ctx_len + anc] = True

    cands_arr = np.zeros((n_cand, max_lb), dtype=np.int64)
    steps_arr = np.zeros((n_cand, max_lb), dtype=np.int64)
    lengths_arr = np.array(lengths, dtype=np.int64)
    for b, (t_seq, s_seq) in enumerate(zip(cand_tokens, cand_steps)):
        L = len(t_seq)
        cands_arr[b, :L] = t_seq
        steps_arr[b, :L] = s_seq

    return nodes_arr, positions_arr, visible_arr, cands_arr, steps_arr, lengths_arr


class KeystrokeRanker:
    """CPU ONNX Runtime wrapper for msime keystroke-level Chinese IME rerankers."""

    def __init__(
        self,
        model_dir: str | Path,
        intra_op_threads: int = 2,
        max_ctx_cache: int = 64,
    ) -> None:
        self.model_dir = Path(model_dir)
        cfg_path = self.model_dir / "model.json"
        vocab_path = self.model_dir / "vocab.json"
        ort_path = self.model_dir / "lm_step.ort"
        if not cfg_path.exists() or not vocab_path.exists() or not ort_path.exists():
            raise FileNotFoundError(
                f"Missing model.json / vocab.json / lm_step.ort in {self.model_dir}"
            )

        self.cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        self.layers = int(self.cfg["layers"])
        self.heads = int(self.cfg["heads"])
        self.head_dim = int(self.cfg["head_dim"])
        self.width = int(self.cfg["width"])
        self.max_positions = int(self.cfg["max_positions"])
        self.context_chars = int(self.cfg["context_chars"])
        self.bos_id = int(self.cfg["bos"])
        self.unk_id = int(self.cfg["unk"])

        raw_vocab = json.loads(vocab_path.read_text(encoding="utf-8"))
        if isinstance(raw_vocab, dict) and "tokens" in raw_vocab:
            tokens = raw_vocab["tokens"]
            self.token_to_id = {tok: idx for idx, tok in enumerate(tokens)}
        elif isinstance(raw_vocab, list):
            self.token_to_id = {tok: idx for idx, tok in enumerate(raw_vocab)}
        elif isinstance(raw_vocab, dict):
            self.token_to_id = {str(k): int(v) for k, v in raw_vocab.items()}
        else:
            raise ValueError(f"Unsupported vocab.json format in {vocab_path}")

        sess_opts = ort.SessionOptions()
        sess_opts.intra_op_num_threads = max(1, int(intra_op_threads))
        sess_opts.inter_op_num_threads = 1
        self.sess = ort.InferenceSession(
            str(ort_path),
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )

        self._empty_k = np.zeros((self.layers, self.heads, 0, self.head_dim), dtype=np.float32)
        self._empty_v = np.zeros((self.layers, self.heads, 0, self.head_dim), dtype=np.float32)
        self._empty_h = np.zeros((0, self.width), dtype=np.float32)
        self._empty_z = np.zeros((0,), dtype=np.float32)
        self._dummy_cands = np.zeros((1, 1), dtype=np.int64)
        self._dummy_steps = np.zeros((1, 1), dtype=np.int64)
        self._dummy_lengths = np.ones((1,), dtype=np.int64)

        self._max_ctx_cache = max(1, int(max_ctx_cache))
        self._ctx_cache: dict[str, ContextState] = {}

    def encode_text(self, text: str) -> list[int]:
        return [self.token_to_id.get(ch, self.unk_id) for ch in text]

    def _get_context_state(self, context: str) -> ContextState:
        trimmed = context[-self.context_chars :] if context else ""
        cached = self._ctx_cache.get(trimmed)
        if cached is not None:
            return cached

        ctx_ids = [self.bos_id] + self.encode_text(trimmed)
        n = len(ctx_ids)
        nodes = np.array(ctx_ids, dtype=np.int64)
        positions = np.arange(n, dtype=np.int64)
        visible = np.tril(np.ones((n, n), dtype=bool))

        _, next_k, next_v, next_h, next_z = self.sess.run(
            None,
            {
                "cache_k": self._empty_k,
                "cache_v": self._empty_v,
                "cache_h": self._empty_h,
                "cache_z": self._empty_z,
                "nodes": nodes,
                "positions": positions,
                "visible": visible,
                "candidates": self._dummy_cands,
                "steps": self._dummy_steps,
                "lengths": self._dummy_lengths,
            },
        )
        state = ContextState(
            context_key=trimmed,
            ctx_len=n,
            cache_k=next_k,
            cache_v=next_v,
            cache_h=next_h,
            cache_z=next_z,
        )
        if len(self._ctx_cache) >= self._max_ctx_cache:
            # Drop oldest inserted entry
            oldest_key = next(iter(self._ctx_cache))
            del self._ctx_cache[oldest_key]
        self._ctx_cache[trimmed] = state
        return state

    def score_candidates(self, context: str, candidates: Sequence[str]) -> list[float]:
        """Return per-character average log-prob scores matching `candidates` order."""
        if not candidates:
            return []

        non_empty_indices: list[int] = []
        encoded: list[list[int]] = []
        for idx, cand in enumerate(candidates):
            if cand:
                non_empty_indices.append(idx)
                encoded.append(self.encode_text(cand))

        if not encoded:
            return [-1e9] * len(candidates)

        state = self._get_context_state(context)
        nodes, positions, visible, cands, steps, lengths = build_prefix_plan(
            encoded,
            ctx_len=state.ctx_len,
            max_positions=self.max_positions,
        )
        scores_arr, *_ = self.sess.run(
            None,
            {
                "cache_k": state.cache_k,
                "cache_v": state.cache_v,
                "cache_h": state.cache_h,
                "cache_z": state.cache_z,
                "nodes": nodes,
                "positions": positions,
                "visible": visible,
                "candidates": cands,
                "steps": steps,
                "lengths": lengths,
            },
        )

        out = [-1e9] * len(candidates)
        for slot, score in zip(non_empty_indices, scores_arr.tolist()):
            out[slot] = float(score)
        return out

    def rerank(self, context: str, candidates: Sequence[str]) -> list[tuple[str, float]]:
        """Return `(candidate, score)` pairs sorted by descending score."""
        scores = self.score_candidates(context, candidates)
        ranked = list(zip(candidates, scores))
        ranked.sort(key=lambda item: item[1], reverse=True)
        return ranked


@dataclass(frozen=True)
class FusedRerankResult:
    """Result of fusing generic context LM scores with Rime rank priors."""

    order: list[int]
    cands: list[str]
    scores: list[float]
    promoted: bool
    low_conf: bool


def fuse_ranker_scores(
    candidates: Sequence[str],
    lm_scores: Sequence[float],
    has_context: bool = True,
    alpha: float = 1.0,
    rank_penalty: float = 0.35,
    min_margin: float = 0.45,
    no_ctx_margin: float = 0.90,
    low_conf_threshold: float = -6.5,
    no_ctx_low_conf_threshold: float = -7.5,
) -> FusedRerankResult:
    """Fuse context LM scores with original Rime position priors and conservative gating."""
    n = len(candidates)
    if n == 0:
        return FusedRerankResult(order=[], cands=[], scores=[], promoted=False, low_conf=True)
    if len(lm_scores) != n:
        raise ValueError("candidates and lm_scores must have equal length")

    fused = [alpha * float(lm_scores[i]) - rank_penalty * math.log1p(i) for i in range(n)]
    order = sorted(range(n), key=lambda i: fused[i], reverse=True)

    best_idx = order[0]
    margin_needed = min_margin if has_context else no_ctx_margin
    promoted = False
    if best_idx != 0:
        if fused[best_idx] - fused[0] >= margin_needed:
            promoted = True
        else:
            # Conservative fallback: keep original Top-1 in slot 0 when margin is small
            order.remove(0)
            order.insert(0, 0)

    top1_lm = float(lm_scores[order[0]])
    conf_thr = low_conf_threshold if has_context else no_ctx_low_conf_threshold
    low_conf = top1_lm < conf_thr
    return FusedRerankResult(
        order=order,
        cands=[candidates[i] for i in order],
        scores=[float(lm_scores[i]) for i in order],
        promoted=promoted,
        low_conf=low_conf,
    )


def _benchmark_model(name: str, model_dir: Path) -> None:
    print(f"\n=== {name} ({model_dir}) ===")
    t0 = time.perf_counter()
    ranker = KeystrokeRanker(model_dir)
    print(f"Loaded in {(time.perf_counter() - t0) * 1000:.1f} ms")

    cases = [
        ("把脏库", ["删一下", "闪一下", "山一下"], "删一下"),
        ("妈", ["你喝吧", "你和爸"], "你和爸"),
        ("我打算去", ["迟发", "吃饭", "池帆"], "吃饭"),
        ("我测试", ["胰腺癌", "一下", "一些", "一小"], "一下"),
        ("键盘老是", ["脸大", "连打", "亮大"], "连打"),
    ]
    for ctx, cands, expected in cases:
        ranked = ranker.rerank(ctx, cands)
        top1 = ranked[0][0]
        status = "OK" if top1 == expected else f"MISS(expect={expected})"
        formatted = " | ".join(f"{w}:{s:.3f}" for w, s in ranked)
        print(f"  [{status}] ctx='{ctx}' -> {formatted}")

    # Measure cached-context scoring latency on a 25-candidate pool
    bench_ctx = "今天下午我们去图书馆"
    bench_cands = [
        "自习", "自信", "仔细", "咨询", "自由",
        "学习", "休息", "讨论", "看书", "写代码",
        "吃饭", "喝水", "散步", "开会", "上课",
        "做实验", "查资料", "改论文", "准备答辩", "测试一下",
        "跑一下", "调一下", "试一下", "看一下", "问一下",
    ]
    ranker.score_candidates(bench_ctx, bench_cands)  # Warmup & cache context
    latencies_ms: list[float] = []
    for _ in range(30):
        ts = time.perf_counter()
        ranker.score_candidates(bench_ctx, bench_cands)
        latencies_ms.append((time.perf_counter() - ts) * 1000)
    p50 = float(np.percentile(latencies_ms, 50))
    p95 = float(np.percentile(latencies_ms, 95))
    print(f"  Latency (25 cands, cached ctx, 30 runs): p50={p50:.2f} ms, p95={p95:.2f} ms")


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    for name, rel in [
        ("msime-keystroke-8M", "checkpoints/msime_keystroke_8m"),
        ("msime-keystroke-25M", "checkpoints/msime_keystroke_25m"),
    ]:
        d = root / rel
        if d.exists():
            _benchmark_model(name, d)
        else:
            print(f"[SKIP] {name}: not found at {d}")


if __name__ == "__main__":
    main()
