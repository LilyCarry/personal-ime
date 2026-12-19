"""Zero-leak text sanitization and pure-blacklist external Trie moderation."""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Optional
import unicodedata

logger = logging.getLogger(__name__)

DEFAULT_MODERATION_DIR = Path(__file__).resolve().parents[2] / "local_moderation"

_WHITESPACE_CONTROL = frozenset(("\r", "\n", "\t", "\v", "\f"))
_STRIP_CATEGORIES = frozenset(("Cc", "Cf", "Mn", "Me"))
_MATCH_STRIP_CATEGORIES = frozenset(("Cc", "Cf", "Mn", "Me", "Zs", "Zl", "Zp"))
_MATCH_SEPARATOR_CHARS = frozenset(
    "._-*~|/\\·•,，。!！?？:：;；'\"()[]{}<>@#$%^&+=`、（）【】《》「」『』“”‘’—–…"
)
_TRIE_END = ""


def sanitize_text(raw: str, max_len: int) -> str:
    """Strip control/format/combining characters, collapse whitespace, and cap length."""
    if raw is None or max_len <= 0:
        return ""
    text = str(raw)
    cleaned: list[str] = []
    for ch in text:
        if ch in _WHITESPACE_CONTROL:
            cleaned.append(" ")
            continue
        if ch == "\x00":
            continue
        if unicodedata.category(ch) in _STRIP_CATEGORIES:
            continue
        cleaned.append(ch)
    collapsed = " ".join("".join(cleaned).split())
    if len(collapsed) > max_len:
        collapsed = collapsed[:max_len].strip()
    return collapsed


def normalize_for_match(text: str) -> str:
    """Normalize NFKC/lowercase and strip whitespace/separator punctuation/symbols for matching."""
    if not text:
        return ""
    nfkc = unicodedata.normalize("NFKC", str(text)).lower()
    out: list[str] = []
    for ch in nfkc:
        if ch.isspace():
            continue
        if ch in _MATCH_SEPARATOR_CHARS:
            continue
        cat = unicodedata.category(ch)
        if cat in _MATCH_STRIP_CATEGORIES or cat.startswith("P") or cat.startswith("S"):
            continue
        out.append(ch)
    return "".join(out)


def _resolve_moderation_dir(moderation_dir: Path | str | None = None) -> Path:
    if moderation_dir is not None:
        return Path(moderation_dir)
    env_dir = os.environ.get("ARENA_MODERATION_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    return DEFAULT_MODERATION_DIR


def _insert_trie(trie: dict[str, Any], term: str, category: str) -> None:
    node = trie
    for ch in term:
        node = node.setdefault(ch, {})
    if _TRIE_END not in node:
        node[_TRIE_END] = category


def _scan_trie(trie: dict[str, Any], norm: str) -> Optional[str]:
    if not trie or not norm:
        return None
    n = len(norm)
    for i in range(n):
        node = trie
        for j in range(i, n):
            nxt = node.get(norm[j])
            if nxt is None:
                break
            cat = nxt.get(_TRIE_END)
            if cat is not None:
                return cat
            node = nxt
    return None


class TextModerator:
    """In-memory pure-blacklist Trie moderator loaded from block_*.txt and block_nick_*.txt."""

    def __init__(self, moderation_dir: Path | str | None = None) -> None:
        self.moderation_dir = _resolve_moderation_dir(moderation_dir)
        self._global_trie: dict[str, Any] = {}
        self._nick_trie: dict[str, Any] = {}
        self._file_stats: list[dict[str, Any]] = []
        self._total_terms: int = 0
        self._nickname_only_terms: int = 0
        self.reload()

    def reload(self) -> dict[str, Any]:
        """Reload block_*.txt and block_nick_*.txt from disk without raising on missing dir."""
        self._global_trie = {}
        self._nick_trie = {}
        self._file_stats = []
        self._total_terms = 0
        self._nickname_only_terms = 0

        if not self.moderation_dir.is_dir():
            return self.stats()

        global_seen: set[str] = set()
        nick_seen: set[str] = set()

        for path in sorted(self.moderation_dir.glob("block_*.txt")):
            if not path.is_file():
                continue
            is_nick_only = path.name.startswith("block_nick_")
            scope = "nickname" if is_nick_only else "global"
            target_trie = self._nick_trie if is_nick_only else self._global_trie
            target_seen = nick_seen if is_nick_only else global_seen
            category = path.stem

            file_seen: set[str] = set()
            file_terms: list[str] = []
            try:
                with path.open("r", encoding="utf-8-sig") as fh:
                    for raw_line in fh:
                        line = raw_line.strip()
                        if not line or line.startswith("#"):
                            continue
                        term = normalize_for_match(line)
                        if len(term) < 2:
                            continue
                        file_terms.append(term)
            except (OSError, UnicodeDecodeError):
                logger.warning("Failed to read moderation wordlist: %s", path.name)
                continue

            for term in file_terms:
                file_seen.add(term)
                if term not in target_seen:
                    target_seen.add(term)
                    _insert_trie(target_trie, term, category)

            self._file_stats.append(
                {
                    "name": path.name,
                    "scope": scope,
                    "count": len(file_seen),
                }
            )

        self._nickname_only_terms = len(nick_seen)
        self._total_terms = len(global_seen | nick_seen)
        return self.stats()

    def check_text(self, text: str, scope: str = "global") -> tuple[bool, Optional[str]]:
        """Return (True, None) if allowed or (False, category) if blocked."""
        if not text:
            return (True, None)
        if not self._global_trie and not (scope == "nickname" and self._nick_trie):
            return (True, None)
        norm = normalize_for_match(text)
        if len(norm) < 2:
            return (True, None)

        cat = _scan_trie(self._global_trie, norm)
        if cat is not None:
            return (False, cat)

        if scope == "nickname":
            nick_cat = _scan_trie(self._nick_trie, norm)
            if nick_cat is not None:
                return (False, nick_cat)

        return (True, None)

    def stats(self) -> dict[str, Any]:
        """Return metadata and term counts without exposing any wordlist terms."""
        return {
            "dir": str(self.moderation_dir),
            "files": [dict(item) for item in self._file_stats],
            "total_terms": self._total_terms,
            "nickname_only_terms": self._nickname_only_terms,
        }
