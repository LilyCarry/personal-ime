"""
Standalone Tier 3 constrained beam-search engine for the ~29M mobile CharTransformer.
"""

from __future__ import annotations

import json
import time
from collections import defaultdict
from pathlib import Path

import torch
import torch.nn.functional as F

from model.ime_server import build_typo_variants, load_char_readings
from model.train_mobile_small import CKPT_DIR, DICT_8105, REAL_PATH, CharTokenizer, TinyIMEModel


def build_syllable_to_tids(
    dict_path: str | Path, tok: CharTokenizer
) -> tuple[dict[str, list[int]], set[str]]:
    """Map each pinyin syllable in dict_path to matching single-char token IDs in tok.vocab."""
    char_readings = load_char_readings(Path(dict_path))
    syll_to_tids: dict[str, list[int]] = defaultdict(list)
    for ch, sylls in char_readings.items():
        tid = tok.vocab.get(ch)
        if tid is None:
            continue
        for sy in sylls:
            syll_to_tids[sy].append(tid)
    return dict(syll_to_tids), set(syll_to_tids.keys())


class Mobile29MTier3Engine:
    """KV-cached batched constrained beam-search decoder for TinyIMEModel."""

    def __init__(
        self,
        ckpt_dir: str | Path = CKPT_DIR,
        dict_path: str | Path = DICT_8105,
        device: str = "cpu",
        quantize_int8: bool = True,
    ) -> None:
        ckpt_path = Path(ckpt_dir)
        vocab = json.loads((ckpt_path / "vocab.json").read_text(encoding="utf-8"))
        self.tok = CharTokenizer(vocab)

        self.syll_to_tids, all_sylls = build_syllable_to_tids(dict_path, self.tok)
        self.typed_map = build_typo_variants(all_sylls)

        ckpt = torch.load(ckpt_path / "best.pt", map_location="cpu", weights_only=True)
        cfg = ckpt["config"]
        model = TinyIMEModel(**cfg)
        model.load_state_dict(ckpt["model"])
        model.eval()

        if device == "cuda" and torch.cuda.is_available():
            self.device = "cuda"
            self.use_cuda_autocast = True
            model = model.to("cuda")
        else:
            self.device = "cpu"
            self.use_cuda_autocast = False
            if quantize_int8:
                model = torch.ao.quantization.quantize_dynamic(
                    model, {torch.nn.Linear}, dtype=torch.qint8
                )

        self.model = model

    def _match_at(
        self, keys: str, pos: int, memo: dict[int, list[tuple[int, int, float]]]
    ) -> list[tuple[int, int, float]]:
        """Return deduplicated (tid, end_pos, penalty) matches starting at keys[pos]."""
        if pos in memo:
            return memo[pos]
        results: dict[int, tuple[int, float]] = {}
        n = len(keys)
        max_len = min(8, n - pos)
        for L in range(1, max_len + 1):
            chunk = keys[pos : pos + L]
            cands = self.typed_map.get(chunk)
            if not cands:
                continue
            ep = pos + L
            for sy, pen in cands.items():
                tids = self.syll_to_tids.get(sy)
                if not tids:
                    continue
                for tid in tids:
                    prev = results.get(tid)
                    if prev is None or (ep, -pen) > (prev[0], -prev[1]):
                        results[tid] = (ep, pen)
        res = [(tid, ep, pen) for tid, (ep, pen) in results.items()]
        memo[pos] = res
        return res

    def _forward_step(
        self,
        input_ids: torch.Tensor,
        past_kvs: list[tuple[torch.Tensor, torch.Tensor]] | None = None,
    ) -> tuple[torch.Tensor, list[tuple[torch.Tensor, torch.Tensor]]]:
        if self.use_cuda_autocast:
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                return self.model(input_ids, past_kvs=past_kvs)
        return self.model(input_ids, past_kvs=past_kvs)

    def predict(
        self,
        ctx: str,
        keys: str,
        beam_width: int = 4,
        progress_bonus: float = 4.2,
        max_steps: int = 16,
    ) -> tuple[list[str], float]:
        keys = keys.lower().strip()
        if not keys or not keys.isalpha() or len(keys) > 36 or beam_width <= 0:
            return [], 0.0

        memo: dict[int, list[tuple[int, int, float]]] = {}
        first_cands = self._match_at(keys, 0, memo)
        if not first_cands:
            return [], 0.0

        prefix = self.tok.encode_sample(ctx[-28:] if ctx else "", keys)
        inp_ids = torch.tensor([prefix], dtype=torch.long, device=self.device)

        if self.device == "cuda":
            torch.cuda.synchronize()
        t_start = time.perf_counter()

        with torch.inference_mode():
            logits, init_kvs = self._forward_step(inp_ids)
            init_logp = F.log_softmax(logits[0, -1, :].float(), dim=-1).cpu().tolist()

            n_keys = len(keys)
            scored = []
            for tid, ep, pen in first_cands:
                lp = init_logp[tid]
                scored.append((lp + progress_bonus * ep - pen, lp, ep, [tid], pen))
            scored.sort(key=lambda x: x[0], reverse=True)
            beams = scored[:beam_width]

            completed, active = [], []
            for b in beams:
                (completed if b[2] == n_keys else active).append(b)

            if active:
                n_active = len(active)
                cur_kvs = [
                    (k.repeat(n_active, 1, 1, 1), v.repeat(n_active, 1, 1, 1))
                    for k, v in init_kvs
                ]
                last_ids = torch.tensor(
                    [[b[3][-1]] for b in active], dtype=torch.long, device=self.device
                )

                step = 0
                while active and step < max_steps:
                    step += 1
                    logits, cur_kvs = self._forward_step(last_ids, past_kvs=cur_kvs)
                    batch_logp = F.log_softmax(logits[:, -1, :].float(), dim=-1).cpu().tolist()

                    next_cands = []
                    for b_idx, (sc, lm_sc, pos, tids, tot_pen) in enumerate(active):
                        row_logp = batch_logp[b_idx]
                        for tid, ep, pen in self._match_at(keys, pos, memo):
                            new_pen = tot_pen + pen
                            if new_pen > 7.0:
                                continue
                            new_lm = lm_sc + row_logp[tid]
                            new_sc = new_lm + progress_bonus * ep - new_pen
                            next_cands.append((new_sc, new_lm, ep, tids + [tid], new_pen, b_idx))

                    if not next_cands:
                        break
                    next_cands.sort(key=lambda x: x[0], reverse=True)
                    top = next_cands[:beam_width]

                    new_active, keep_idx = [], []
                    for sc, lm_sc, ep, tids, tot_pen, b_idx in top:
                        if ep == n_keys:
                            completed.append((sc, lm_sc, ep, tids, tot_pen))
                        else:
                            new_active.append((sc, lm_sc, ep, tids, tot_pen))
                            keep_idx.append(b_idx)

                    active = new_active
                    if active:
                        idx_t = torch.tensor(keep_idx, dtype=torch.long, device=self.device)
                        cur_kvs = [(k[idx_t], v[idx_t]) for k, v in cur_kvs]
                        last_ids = torch.tensor(
                            [[b[3][-1]] for b in active], dtype=torch.long, device=self.device
                        )

        if self.device == "cuda":
            torch.cuda.synchronize()
        ms = (time.perf_counter() - t_start) * 1000.0

        completed.sort(key=lambda x: x[0], reverse=True)
        uniq: list[str] = []
        seen: set[str] = set()
        for b in completed:
            text = self.tok.decode_ids(b[3])
            if text and text not in seen:
                seen.add(text)
                uniq.append(text)
            if len(uniq) >= 3:
                break
        return uniq, ms


def _run_benchmark(label: str, engine: Mobile29MTier3Engine, cases: list[dict]) -> None:
    # Warmup one call so JIT/allocator/CUDA kernels are initialized before timing.
    engine.predict("你好", "wmxqcf")

    top1_hits = 0
    top3_hits = 0
    total_ms = 0.0

    print(f"\n=== {label} ({len(cases)} real_eval cases) ===")
    for idx, rec in enumerate(cases, 1):
        cands, ms = engine.predict(rec["ctx"], rec["keys"])
        total_ms += ms
        tgt = rec["target"]
        in_top1 = bool(cands) and cands[0] == tgt
        in_top3 = tgt in cands[:3]
        if in_top1:
            top1_hits += 1
        if in_top3:
            top3_hits += 1
        tag = "TOP1" if in_top1 else ("TOP3" if in_top3 else "MISS")
        print(
            f"  [{idx:02d} {tag}] keys={rec['keys']:12s} tgt={tgt:8s} "
            f"cands={cands} ({ms:.2f} ms)"
        )

    n = max(len(cases), 1)
    print(
        f"Summary [{label}]: Top-1={top1_hits}/{len(cases)} ({top1_hits / n * 100:.2f}%), "
        f"Top-3={top3_hits}/{len(cases)} ({top3_hits / n * 100:.2f}%), "
        f"avg_latency={total_ms / n:.2f} ms"
    )


def main() -> None:
    cases = json.loads(REAL_PATH.read_text(encoding="utf-8"))

    t0 = time.perf_counter()
    cpu_engine = Mobile29MTier3Engine(device="cpu", quantize_int8=True)
    print(f"Loaded CPU INT8 engine in {(time.perf_counter() - t0) * 1000:.1f} ms")
    _run_benchmark("CPU INT8", cpu_engine, cases)

    if torch.cuda.is_available():
        t1 = time.perf_counter()
        cuda_engine = Mobile29MTier3Engine(device="cuda", quantize_int8=False)
        print(f"\nLoaded CUDA bf16 engine in {(time.perf_counter() - t1) * 1000:.1f} ms")
        _run_benchmark("CUDA bf16", cuda_engine, cases)


if __name__ == "__main__":
    main()
