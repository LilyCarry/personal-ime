"""
本地 GPU 输入法推理服务 (TCP 127.0.0.1:18765)
加载微调后的 Qwen3-0.6B LoRA + 拼音 Trie 容错约束 Beam Search，
供 Windows 小狼毫 via ime_bridge.dll 实时调用。
"""

from __future__ import annotations

import argparse
import ctypes
import itertools
import json
import socket
import sys
import threading
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from model.ranker import FusedRerankResult, KeystrokeRanker, fuse_ranker_scores

ROOT = Path(__file__).resolve().parent.parent
MODEL_DIR = Path(r"C:\Users\xu762\.cache\modelscope\hub\models\Qwen\Qwen3-0___6B-Base")
LORA_DIR = ROOT / "checkpoints" / "qwen3_06b_lora" / "final"
MOBILE_29M_DIR = ROOT / "checkpoints" / "mobile_29m"
RANKER_DIR = ROOT / "checkpoints" / "msime_keystroke_8m"
DICT_PATH = Path(r"C:\Users\xu762\AppData\Roaming\Rime\cn_dicts\8105.dict.yaml")

HOST = "127.0.0.1"
PORT = 18765
MAX_LINE_BYTES = 65536

_INPUT_KEYBOARD = 1
_VK_SELECT = 0x29
_VK_F24 = 0x87
_KEYEVENTF_KEYUP = 0x0002


@dataclass(frozen=True)
class AsyncTier3State:
    pending: bool
    ready: bool
    cands: list[str]
    req_id: int


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", ctypes.c_long),
        ("dy", ctypes.c_long),
        ("mouseData", ctypes.c_ulong),
        ("dwFlags", ctypes.c_ulong),
        ("time", ctypes.c_ulong),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", ctypes.c_ushort),
        ("wScan", ctypes.c_ushort),
        ("dwFlags", ctypes.c_ulong),
        ("time", ctypes.c_ulong),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", ctypes.c_ulong),
        ("wParamL", ctypes.c_ushort),
        ("wParamH", ctypes.c_ushort),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", _MOUSEINPUT),
        ("ki", _KEYBDINPUT),
        ("hi", _HARDWAREINPUT),
    ]


class INPUT(ctypes.Structure):
    _anonymous_ = ("_input",)
    _fields_ = [
        ("type", ctypes.c_ulong),
        ("_input", _INPUT_UNION),
    ]


_WIN_INPUT = INPUT


def _post_weasel_panel_message(req_id: int) -> bool:
    """Post registered WeaselAsyncRefresh message to all visible WeaselPanel windows."""
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    wnd_enum_proc = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_ssize_t)
    user32.RegisterWindowMessageW.argtypes = [ctypes.c_wchar_p]
    user32.RegisterWindowMessageW.restype = ctypes.c_uint
    user32.EnumWindows.argtypes = [wnd_enum_proc, ctypes.c_ssize_t]
    user32.EnumWindows.restype = ctypes.c_int
    user32.GetClassNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
    user32.GetClassNameW.restype = ctypes.c_int
    user32.IsWindowVisible.argtypes = [ctypes.c_void_p]
    user32.IsWindowVisible.restype = ctypes.c_int
    user32.PostMessageW.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_size_t,
        ctypes.c_ssize_t,
    ]
    user32.PostMessageW.restype = ctypes.c_int

    msg_id = user32.RegisterWindowMessageW("WeaselAsyncRefresh")
    if not msg_id:
        return False

    posted = 0
    class_buf = ctypes.create_unicode_buffer(128)

    @wnd_enum_proc
    def _enum_cb(hwnd: int, _lparam: int) -> int:
        nonlocal posted
        if user32.IsWindowVisible(hwnd):
            n = user32.GetClassNameW(hwnd, class_buf, len(class_buf))
            if n > 0 and class_buf.value == "WeaselPanel":
                if user32.PostMessageW(hwnd, msg_id, ctypes.c_size_t(req_id), 0):
                    posted += 1
        return 1

    user32.EnumWindows(_enum_cb, 0)
    return posted > 0


def _send_virtual_key(vk: int) -> bool:
    """Inject virtual key down + key up via Win32 SendInput."""
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.SendInput.argtypes = [ctypes.c_uint, ctypes.POINTER(INPUT), ctypes.c_int]
    user32.SendInput.restype = ctypes.c_uint

    inputs = (INPUT * 2)()
    inputs[0].type = _INPUT_KEYBOARD
    inputs[0].ki.wVk = vk
    inputs[1].type = _INPUT_KEYBOARD
    inputs[1].ki.wVk = vk
    inputs[1].ki.dwFlags = _KEYEVENTF_KEYUP
    sent = user32.SendInput(2, inputs, ctypes.sizeof(INPUT))
    return sent == 2


def _send_f24_keystroke() -> bool:
    """Inject VK_F24 key down + key up via Win32 SendInput."""
    return _send_virtual_key(_VK_F24)


def _send_select_keystroke() -> bool:
    """Inject VK_SELECT key down + key up via Win32 SendInput."""
    return _send_virtual_key(_VK_SELECT)


def notify_weasel_async_refresh(req_id: int, mode: str = "auto") -> bool:
    """Notify Weasel UI of ready async Tier 3 candidates without affecting user input."""
    if mode == "none" or sys.platform != "win32":
        return False
    try:
        if mode == "weasel_msg":
            return _post_weasel_panel_message(req_id)
        if mode == "select":
            return _send_select_keystroke()
        if mode == "f24":
            return _send_f24_keystroke()
        if mode == "auto":
            if _post_weasel_panel_message(req_id):
                return True
            return _send_select_keystroke()
    except Exception:
        return False
    return False

QWERTY_NEIGHBORS = {
    'q': 'wa', 'w': 'qase', 'e': 'wsdr', 'r': 'edft', 't': 'rfgy',
    'y': 'tghu', 'u': 'yhji', 'i': 'ujko', 'o': 'iklp', 'p': 'ol',
    'a': 'qwsz', 's': 'qwedxz', 'd': 'wersfc', 'f': 'ertdgv',
    'g': 'rtyfhb', 'h': 'tyugjn', 'j': 'yuihkm', 'k': 'uiojlm',
    'l': 'iopk', 'z': 'asx', 'x': 'zsdc', 'c': 'xdfv',
    'v': 'cfgb', 'b': 'vghn', 'n': 'bhjm', 'm': 'njk',
}


def load_char_readings(path: Path):
    readings = defaultdict(list)
    seen = defaultdict(set)
    in_body = False
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if s == "...":
                in_body = True
                continue
            if not in_body or not s or s.startswith("#"):
                continue
            parts = s.split("\t")
            if len(parts) < 2:
                continue
            ch, py = parts[0], parts[1].strip()
            if len(ch) == 1 and py.isalpha() and py not in seen[ch]:
                seen[ch].add(py)
                readings[ch].append(py)
    return dict(readings)


class TrieNode:
    __slots__ = ("kids", "tokens")

    def __init__(self):
        self.kids = {}
        self.tokens = []


def build_token_trie(tok, char_readings):
    root = TrieNode()
    tok_text = {}
    for token_str, tid in tok.get_vocab().items():
        s = tok.convert_tokens_to_string([token_str])
        if not s or len(s) > 4:
            continue
        if all(c in char_readings for c in s):
            tok_text[tid] = s
            combos = list(itertools.islice(itertools.product(*(char_readings[c][:2] for c in s)), 8))
            for sylls in combos:
                node = root
                for sy in sylls:
                    if sy not in node.kids:
                        node.kids[sy] = TrieNode()
                    node = node.kids[sy]
                node.tokens.append(tid)
    return root, tok_text


def build_typo_variants(syllables):
    variants = defaultdict(list)
    for sy in syllables:
        variants[sy].append((sy, 0.0))
        for k in range(1, len(sy)):
            variants[sy[:k]].append((sy, 0.9))
        # 缺介母/尾字母 (如 yixa -> yixia, cowu -> cuowu)
        if len(sy) >= 3:
            for i in range(1, len(sy)):
                dropped = sy[:i] + sy[i + 1 :]
                if len(dropped) >= 2:
                    variants[dropped].append((sy, 3.0))
        # 音节内部相邻换序 (如 kaui -> kuai)
        if len(sy) >= 2:
            for i in range(len(sy) - 1):
                if sy[i] != sy[i + 1]:
                    swapped = sy[:i] + sy[i + 1] + sy[i] + sy[i + 2 :]
                    variants[swapped].append((sy, 2.8))
            # 邻键替按 (如 wishi -> woshi)
            for i in range(len(sy)):
                for nb in QWERTY_NEIGHBORS.get(sy[i], ""):
                    sub = sy[:i] + nb + sy[i + 1 :]
                    variants[sub].append((sy, 3.2 if i > 0 else 3.8))
            # 多敲蹭键 (从索引 0 后就开始允许，覆盖 paoshibnie -> bie多n)
            for i in range(len(sy)):
                for nb in QWERTY_NEIGHBORS.get(sy[i], ""):
                    ins = sy[: i + 1] + nb + sy[i + 1 :]
                    variants[ins].append((sy, 3.2))
                variants[sy[: i + 1] + sy[i] + sy[i + 1 :]].append((sy, 3.2))

    # 额外支持常见翘舌首字母缩写打反 (hs->sh, hz->zh, hc->ch)
    for sy in syllables:
        if sy.startswith(("sh", "zh", "ch")):
            variants[sy[1] + sy[0]].append((sy, 3.0))

    dedup = {}
    for typed, items in variants.items():
        best = {}
        for sy, pen in items:
            if sy not in best or pen < best[sy]:
                best[sy] = pen
        dedup[typed] = best
    return dedup


class IMEInferenceEngine:
    def __init__(
        self,
        load_tier3: bool = True,
        ranker_dir: Path = RANKER_DIR,
        notify_mode: str = "none",
        on_async_ready: Callable[[int, str, str, list[str]], None] | None = None,
        tier3_backend: str = "mobile29m",
        tier3_device: str = "cpu",
        mobile_dir: Path = MOBILE_29M_DIR,
    ):
        t0 = time.perf_counter()
        self.ranker_lock = threading.Lock()
        self.gpu_lock = threading.Lock()
        self.cache_lock = threading.Lock()
        self.resp_cache: dict[tuple[str, str], list[str]] = {}
        self.inflight: dict[tuple[str, str], threading.Event] = {}
        self._prewarm_cond = threading.Condition(self.cache_lock)
        self._pending_prewarm: tuple[str, str, int] | None = None
        self._prewarm_worker: threading.Thread | None = None
        self._req_seq = 0
        self._latest_req_id = 0
        self._notify_mode = notify_mode
        self._on_async_ready = on_async_ready

        self.ranker: KeystrokeRanker | None = None
        if (ranker_dir / "lm_step.ort").exists():
            rt0 = time.perf_counter()
            self.ranker = KeystrokeRanker(ranker_dir)
            print(f"Tier 2 Ranker loaded from {ranker_dir.name} in {(time.perf_counter() - rt0) * 1000:.1f}ms")
        else:
            print(f"Tier 2 Ranker skipped (not found at {ranker_dir})")

        effective_backend = "none" if not load_tier3 else tier3_backend
        self.mobile_engine = None
        self.tier3_backend = effective_backend
        self.model = None
        self.tok = None
        self.char_readings: dict[str, list[str]] = {}
        self.root = None
        self.tok_text: dict[int, str] = {}
        self.typed_map: dict[str, dict[str, float]] = {}
        self._torch = None
        self._F = None
        self._DynamicCache = None

        if effective_backend == "mobile29m":
            if (mobile_dir / "best.pt").exists() and (mobile_dir / "vocab.json").exists():
                mt0 = time.perf_counter()
                from model.mobile_tier3 import Mobile29MTier3Engine

                print(f"Loading Tier 3 Mobile-29M ({tier3_device})...")
                self.mobile_engine = Mobile29MTier3Engine(
                    ckpt_dir=mobile_dir,
                    dict_path=DICT_PATH,
                    device=tier3_device,
                    quantize_int8=(tier3_device == "cpu"),
                )
                self.model = self.mobile_engine
                self.predict("你好", "wmxqcf")
                print(
                    f"Tier 3 Mobile-29M loaded from {mobile_dir.name} ({tier3_device}) "
                    f"in {(time.perf_counter() - mt0) * 1000:.1f}ms"
                )
            else:
                print(f"Tier 3 Mobile-29M skipped (checkpoint not found at {mobile_dir})")
        elif effective_backend == "qwen3":
            import torch
            import torch.nn.functional as F
            from peft import PeftModel
            from transformers import AutoModelForCausalLM, AutoTokenizer
            from transformers.cache_utils import DynamicCache

            self._torch = torch
            self._F = F
            self._DynamicCache = DynamicCache

            print("Loading Tier 3 Qwen3-0.6B LoRA + Pinyin Trie...")
            self.char_readings = load_char_readings(DICT_PATH)
            self.tok = AutoTokenizer.from_pretrained(str(MODEL_DIR), local_files_only=True)
            base = AutoModelForCausalLM.from_pretrained(
                str(MODEL_DIR), dtype=torch.bfloat16, device_map="cuda", local_files_only=True
            )
            peft_model = PeftModel.from_pretrained(base, str(LORA_DIR))
            self.model = peft_model.merge_and_unload()
            self.model.eval()
            self.root, self.tok_text = build_token_trie(self.tok, self.char_readings)
            all_sylls = {sy for rs in self.char_readings.values() for sy in rs}
            self.typed_map = build_typo_variants(all_sylls)
            # Warmup CUDA kernels
            self.predict("你好", "wmxqcf")
        elif effective_backend == "none":
            print("Tier 3 disabled")
        else:
            raise ValueError(f"Unsupported tier3_backend: {effective_backend!r}")

        print(f"Engine ready in {time.perf_counter()-t0:.2f}s")

    def _prewarm_loop(self) -> None:
        while True:
            with self._prewarm_cond:
                while self._pending_prewarm is None:
                    self._prewarm_cond.wait()
                ctx_trim, keys_clean, req_id = self._pending_prewarm
                self._pending_prewarm = None
            try:
                cands, _ = self.predict(ctx_trim, keys_clean)
            except Exception:
                continue
            if not cands:
                continue
            with self.cache_lock:
                if req_id != self._latest_req_id:
                    continue
                cb = self._on_async_ready
                notify_mode = self._notify_mode
            if cb is not None:
                try:
                    cb(req_id, ctx_trim, keys_clean, list(cands))
                except Exception:
                    pass
            elif notify_mode != "none":
                ok = notify_weasel_async_refresh(req_id, mode=notify_mode)
                print(
                    f"[async] req={req_id} keys={keys_clean} top1={cands[0]!r} notify={notify_mode} ok={ok}",
                    flush=True,
                )

    def _schedule_prewarm(self, ctx: str, keys: str) -> tuple[bool, AsyncTier3State]:
        """Schedule background Tier 3 prediction using a single latest-wins slot."""
        if self.model is None:
            return False, AsyncTier3State(pending=False, ready=False, cands=[], req_id=0)
        keys_clean = keys.lower().strip()
        if not keys_clean or not keys_clean.isalpha() or not (3 <= len(keys_clean) <= 36):
            return False, AsyncTier3State(pending=False, ready=False, cands=[], req_id=0)
        ctx_trim = ctx[-28:] if ctx else ""
        ck = (ctx_trim, keys_clean)
        with self._prewarm_cond:
            self._req_seq += 1
            req_id = self._req_seq
            self._latest_req_id = req_id
            if ck in self.resp_cache:
                cached = list(self.resp_cache[ck])
                return bool(cached), AsyncTier3State(
                    pending=False,
                    ready=bool(cached),
                    cands=cached,
                    req_id=req_id,
                )
            if ck in self.inflight:
                return True, AsyncTier3State(
                    pending=True,
                    ready=False,
                    cands=[],
                    req_id=req_id,
                )
            self._pending_prewarm = (ctx_trim, keys_clean, req_id)
            if self._prewarm_worker is None or not self._prewarm_worker.is_alive():
                self._prewarm_worker = threading.Thread(target=self._prewarm_loop, daemon=True)
                self._prewarm_worker.start()
            self._prewarm_cond.notify()
            return True, AsyncTier3State(
                pending=True,
                ready=False,
                cands=[],
                req_id=req_id,
            )

    def prewarm_tier3(self, ctx: str, keys: str) -> bool:
        """Schedule background Tier 3 prediction using a single latest-wins slot."""
        prewarmed, _ = self._schedule_prewarm(ctx, keys)
        return prewarmed

    def get_cached_tier3(self, ctx: str, keys: str) -> list[str]:
        """Return already-cached Tier 3 candidates without blocking on GPU inference."""
        keys_clean = keys.lower().strip()
        if not keys_clean or not keys_clean.isalpha() or len(keys_clean) > 36:
            return []
        ctx_trim = ctx[-28:] if ctx else ""
        with self.cache_lock:
            return list(self.resp_cache.get((ctx_trim, keys_clean), ()))

    def _trigger_prewarm(self, ctx: str, keys: str) -> tuple[bool, AsyncTier3State]:
        if "prewarm_tier3" in self.__dict__:
            prewarmed = bool(self.prewarm_tier3(ctx, keys))
            return prewarmed, AsyncTier3State(
                pending=prewarmed,
                ready=False,
                cands=[],
                req_id=self._latest_req_id,
            )
        return self._schedule_prewarm(ctx, keys)

    def rerank_with_async(
        self,
        ctx: str,
        candidates: list[str],
        keys: str = "",
        prewarm: bool = True,
        fragmented: bool = False,
    ) -> tuple[FusedRerankResult, float, bool, AsyncTier3State]:
        """Run Tier 2 context reranking and return async Tier 3 prewarm state."""
        t_s = time.perf_counter()
        if not candidates:
            fused = FusedRerankResult(order=[], cands=[], scores=[], promoted=False, low_conf=True)
            ms = 0.0
            should_prewarm = prewarm and fragmented and bool(keys)
        elif self.ranker is None:
            fused = FusedRerankResult(
                order=list(range(len(candidates))),
                cands=list(candidates),
                scores=[0.0] * len(candidates),
                promoted=False,
                low_conf=fragmented,
            )
            ms = (time.perf_counter() - t_s) * 1000
            should_prewarm = prewarm and fragmented and bool(keys)
        else:
            with self.ranker_lock:
                lm_scores = self.ranker.score_candidates(ctx, candidates)
            fused = fuse_ranker_scores(candidates, lm_scores, has_context=bool(ctx.strip()))
            ms = (time.perf_counter() - t_s) * 1000
            should_prewarm = prewarm and bool(keys) and (fused.low_conf or fragmented)

        if should_prewarm:
            prewarmed, async_state = self._trigger_prewarm(ctx, keys)
        else:
            prewarmed = False
            async_state = AsyncTier3State(pending=False, ready=False, cands=[], req_id=0)
        return fused, ms, prewarmed, async_state

    def rerank_candidates(
        self,
        ctx: str,
        candidates: list[str],
        keys: str = "",
        prewarm: bool = True,
        fragmented: bool = False,
    ) -> tuple[FusedRerankResult, float, bool]:
        """Run Tier 2 context reranking without blocking on Tier 3 GPU inference."""
        fused, ms, prewarmed, _ = self.rerank_with_async(
            ctx, candidates, keys=keys, prewarm=prewarm, fragmented=fragmented
        )
        return fused, ms, prewarmed

    def _match_at(self, keys: str, pos: int, memo: dict):
        if pos in memo:
            return memo[pos]
        results = {}
        n = len(keys)

        def dfs(node: TrieNode, cur: int, acc_pen: float):
            if cur > pos and node.tokens:
                for tid in node.tokens:
                    prev = results.get(tid)
                    if prev is None or (cur, -acc_pen) > (prev[0], -prev[1]):
                        results[tid] = (cur, acc_pen)
            if cur >= n or not node.kids:
                return
            max_len = min(8, n - cur)
            for L in range(1, max_len + 1):
                chunk = keys[cur : cur + L]
                cands = self.typed_map.get(chunk)
                if not cands:
                    continue
                for sy, pen in cands.items():
                    child = node.kids.get(sy)
                    if child is not None and acc_pen + pen <= 4.5:
                        dfs(child, cur + L, acc_pen + pen)

        dfs(self.root, pos, 0.0)
        res = [(tid, ep, pen) for tid, (ep, pen) in results.items()]
        memo[pos] = res
        return res

    def predict(self, ctx: str, keys: str, beam_width: int = 2, progress_bonus: float = 4.2) -> tuple[list[str], float]:
        if self.mobile_engine is None and (self.model is None or self.root is None or self.tok is None):
            return [], 0.0
        keys = keys.lower().strip()
        if not keys or not keys.isalpha() or len(keys) > 36:
            return [], 0.0
        ctx_trim = ctx[-28:] if ctx else ""
        ck = (ctx_trim, keys)

        wait_event: threading.Event | None = None
        is_owner = False
        with self.cache_lock:
            if ck in self.resp_cache:
                return self.resp_cache[ck], 0.1
            wait_event = self.inflight.get(ck)
            if wait_event is None:
                wait_event = threading.Event()
                self.inflight[ck] = wait_event
                is_owner = True

        if not is_owner:
            wait_event.wait(timeout=2.0)
            with self.cache_lock:
                return self.resp_cache.get(ck, []), 0.1

        try:
            with self.gpu_lock:
                with self.cache_lock:
                    if ck in self.resp_cache:
                        return self.resp_cache[ck], 0.1

                if self.mobile_engine is not None:
                    uniq, ms = self.mobile_engine.predict(ctx_trim, keys)
                    with self.cache_lock:
                        if len(self.resp_cache) > 512:
                            self.resp_cache.clear()
                        self.resp_cache[ck] = uniq
                    return uniq, ms

                torch = self._torch
                F = self._F
                DynamicCache = self._DynamicCache
                with torch.no_grad():
                    t_s = time.perf_counter()
                    memo: dict[int, list] = {}
                    first_cands = self._match_at(keys, 0, memo)
                    if not first_cands:
                        return [], 0.0

                    prompt = f"{ctx_trim}\n<{' '.join(keys)}>\n"
                    inp_ids = self.tok(prompt, return_tensors="pt", add_special_tokens=False).input_ids.to("cuda")
                    out = self.model(input_ids=inp_ids, use_cache=True)
                    init_logp = F.log_softmax(out.logits[0, -1, :].float(), dim=-1).cpu().numpy()
                    init_cache = out.past_key_values

                    n_keys = len(keys)
                    scored = []
                    for tid, ep, pen in first_cands:
                        lp = float(init_logp[tid])
                        scored.append((lp + progress_bonus * ep - pen, lp, ep, [tid], self.tok_text[tid], pen))
                    scored.sort(key=lambda x: x[0], reverse=True)
                    beams = scored[:beam_width]

                    completed, active = [], []
                    for b in beams:
                        (completed if b[2] == n_keys else active).append(b)

                    if active:
                        cur_cache = DynamicCache()
                        for layer_idx in range(len(init_cache.layers)):
                            k = init_cache.layers[layer_idx].keys.repeat(len(active), 1, 1, 1)
                            v = init_cache.layers[layer_idx].values.repeat(len(active), 1, 1, 1)
                            cur_cache.update(k, v, layer_idx)
                        last_ids = torch.tensor([[b[3][-1]] for b in active], device="cuda", dtype=torch.long)

                        step = 0
                        while active and step < 14:
                            step += 1
                            out = self.model(input_ids=last_ids, past_key_values=cur_cache, use_cache=True)
                            cur_cache = out.past_key_values
                            batch_logp = F.log_softmax(out.logits[:, -1, :].float(), dim=-1).cpu().numpy()

                            next_cands = []
                            for b_idx, (sc, lm_sc, pos, tids, txt, tot_pen) in enumerate(active):
                                row_logp = batch_logp[b_idx]
                                for tid, ep, pen in self._match_at(keys, pos, memo):
                                    if tot_pen + pen > 7.0:
                                        continue
                                    t_lp = float(row_logp[tid])
                                    new_lm = lm_sc + t_lp
                                    new_sc = new_lm + progress_bonus * ep - (tot_pen + pen)
                                    next_cands.append((new_sc, new_lm, ep, tids + [tid], txt + self.tok_text[tid], tot_pen + pen, b_idx))

                            if not next_cands:
                                break
                            next_cands.sort(key=lambda x: x[0], reverse=True)
                            top = next_cands[:beam_width]
                            new_active, keep_idx = [], []
                            for sc, lm_sc, ep, tids, txt, tot_pen, b_idx in top:
                                if ep == n_keys:
                                    completed.append((sc, lm_sc, ep, tids, txt, tot_pen))
                                else:
                                    new_active.append((sc, lm_sc, ep, tids, txt, tot_pen))
                                    keep_idx.append(b_idx)
                            active = new_active
                            if active:
                                cur_cache.batch_select_indices(torch.tensor(keep_idx, device="cuda", dtype=torch.long))
                                last_ids = torch.tensor([[b[3][-1]] for b in active], device="cuda", dtype=torch.long)

                    torch.cuda.synchronize()
                    ms = (time.perf_counter() - t_s) * 1000
                    completed.sort(key=lambda x: x[0], reverse=True)
                    uniq, seen_t = [], set()
                    for b in completed:
                        if b[4] not in seen_t:
                            seen_t.add(b[4])
                            uniq.append(b[4])
                        if len(uniq) >= 3:
                            break
                    with self.cache_lock:
                        if len(self.resp_cache) > 512:
                            self.resp_cache.clear()
                        self.resp_cache[ck] = uniq
                    return uniq, ms
        finally:
            with self.cache_lock:
                self.inflight.pop(ck, None)
            wait_event.set()


def dispatch_request(engine: Any, req: dict[str, Any]) -> dict[str, Any]:
    """Process one parsed JSON request and return a JSON-serializable response dict."""
    mode = req.get("mode")
    ctx = str(req.get("ctx", ""))
    if mode == "rerank" or "cands" in req:
        raw_cands = req.get("cands") or []
        cands = [str(c) for c in raw_cands if isinstance(c, str) and c]
        keys = str(req.get("keys", ""))
        prewarm = bool(req.get("prewarm", True))
        fragmented = bool(req.get("fragmented", False))
        if hasattr(engine, "rerank_with_async"):
            fused, ms, prewarmed, async_state = engine.rerank_with_async(
                ctx, cands, keys=keys, prewarm=prewarm, fragmented=fragmented
            )
        else:
            fused, ms, prewarmed = engine.rerank_candidates(
                ctx, cands, keys=keys, prewarm=prewarm, fragmented=fragmented
            )
            async_state = AsyncTier3State(pending=prewarmed, ready=False, cands=[], req_id=0)
        return {
            "order": fused.order,
            "cands": fused.cands,
            "promoted": fused.promoted,
            "low_conf": fused.low_conf,
            "prewarmed": prewarmed,
            "pending": async_state.pending,
            "tier3_ready": async_state.ready,
            "tier3_cands": async_state.cands,
            "req_id": async_state.req_id,
            "ms": round(ms, 2),
        }

    keys = str(req.get("keys", ""))
    if req.get("cache_only"):
        cands = engine.get_cached_tier3(ctx, keys)
        return {"cands": cands, "ms": 0.1, "cached": True}

    cands, ms = engine.predict(ctx, keys)
    return {"cands": cands, "ms": round(ms, 1)}


def handle_client(conn: socket.socket, engine: Any):
    buf = b""
    try:
        while True:
            while b"\n" not in buf:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                buf += chunk
                if len(buf) > MAX_LINE_BYTES:
                    return
            line_bytes, buf = buf.split(b"\n", 1)
            line = line_bytes.decode("utf-8", errors="ignore").strip()
            if not line:
                continue
            try:
                req = json.loads(line)
                resp_obj = dispatch_request(engine, req)
            except Exception as e:
                resp_obj = {"cands": [], "err": str(e)}
            conn.sendall((json.dumps(resp_obj, ensure_ascii=False) + "\n").encode("utf-8"))
    except Exception:
        pass
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description="Personal IME dual-tier local inference server")
    parser.add_argument("--ranker-only", action="store_true", help="Only load CPU Tier 2 Ranker (skip Tier 3)")
    parser.add_argument(
        "--tier3-backend",
        choices=["mobile29m", "qwen3", "none"],
        default="mobile29m",
        help="Tier 3 backend (default: mobile29m 0-VRAM CPU INT8)",
    )
    parser.add_argument(
        "--tier3-device",
        choices=["cpu", "cuda"],
        default="cpu",
        help="Device for mobile29m Tier 3 backend",
    )
    parser.add_argument("--host", default=HOST)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument(
        "--notify-mode",
        choices=["auto", "weasel_msg", "select", "f24", "none"],
        default="auto",
        help="How to wake Weasel UI when async Tier 3 predictions complete",
    )
    args = parser.parse_args()

    engine = IMEInferenceEngine(
        load_tier3=(not args.ranker_only and args.tier3_backend != "none"),
        notify_mode=args.notify_mode,
        tier3_backend=args.tier3_backend,
        tier3_device=args.tier3_device,
    )
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((args.host, args.port))
    srv.listen(16)
    print(f"Personal IME inference server listening on {args.host}:{args.port} ...")
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=handle_client, args=(conn, engine), daemon=True).start()


if __name__ == "__main__":
    main()
