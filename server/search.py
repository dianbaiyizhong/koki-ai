"""题库检索：SQLite FTS5（BM25）+ 中文分词 + 字符 bigram 倒排模糊匹配。

原工程用 Lucene/ES，对几千条题库属于重型方案；这里全部放进一个 SQLite 文件，
无需额外服务，同时用 bigram 兜底对抗 OCR 错别字。
"""
from __future__ import annotations

import re
import sqlite3
import threading
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from . import config
from .ocr import clean_query, normalize_text

# 检索时忽略的高频虚词
_STOPWORDS = {
    "的", "了", "是", "在", "和", "与", "有", "也", "就", "而", "及", "或",
    "个", "哪", "哪個", "哪个", "什么", "什", "么", "怎么", "怎样", "如何",
    "对", "从", "被", "把", "这", "那", "之", "其", "中", "下", "上", "为",
    "吗", "呢", "吧", "请", "问", "下列", "以下", "一项", "不属于", "正确的",
}


def _char_bigrams(text: str) -> set[str]:
    s = re.sub(r"\s+", "", text or "")
    if not s:
        return set()
    if len(s) == 1:
        return {s}
    return {s[i : i + 2] for i in range(len(s) - 1)}


def tokenize(text: str) -> list[str]:
    """用 jieba 分词，过滤停用词与空词。"""
    import jieba

    tokens = [
        t.strip()
        for t in jieba.lcut(text or "")
        if t.strip() and t.strip() not in _STOPWORDS and not t.strip().isspace()
    ]
    # 过长的查询会拖慢 FTS，保留信息量较高的前 12 个词
    return tokens[:12]


class QuestionSearch:
    def __init__(self, db_path: str | Path | None = None):
        self.db_path = Path(db_path or config.DB_PATH)
        self._lock = threading.RLock()
        self.conn: sqlite3.Connection | None = None
        self._questions: dict[str, dict[str, str]] = {}
        self._q_clean: dict[str, str] = {}
        self._bigram_of: dict[str, set[str]] = {}
        self._bigram_index: dict[str, set[str]] = defaultdict(set)
        self.load()

    # ------------------------------------------------------------ 初始化
    def load(self) -> None:
        if not self.db_path.exists():
            raise FileNotFoundError(
                f"题库数据库不存在：{self.db_path}，请先运行 scripts/build_bank.py"
            )
        with self._lock:
            self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
            self.conn.row_factory = sqlite3.Row
            self._questions.clear()
            self._q_clean.clear()
            self._bigram_of.clear()
            self._bigram_index.clear()
            for row in self.conn.execute(
                "SELECT id, question, answer, q_clean FROM questions"
            ):
                qid = row["id"]
                self._questions[qid] = {
                    "id": qid,
                    "question": row["question"],
                    "answer": row["answer"],
                }
                clean = normalize_text(row["q_clean"] or row["question"])
                self._q_clean[qid] = clean
                grams = _char_bigrams(clean)
                self._bigram_of[qid] = grams
                for g in grams:
                    self._bigram_index[g].add(qid)

    @property
    def size(self) -> int:
        return len(self._questions)

    # ------------------------------------------------------------ 检索
    def _fts_candidates(self, tokens: list[str]) -> dict[str, float]:
        if not self.conn or not tokens:
            return {}
        match = " OR ".join(f'"{t}"' for t in tokens)
        try:
            rows = self.conn.execute(
                "SELECT id, bm25(questions_fts) AS score FROM questions_fts "
                "WHERE questions_fts MATCH ? ORDER BY score LIMIT 40",
                (match,),
            ).fetchall()
        except sqlite3.OperationalError:
            return {}
        # bm25 越小越相关，转成 0~1 的排名分
        out: dict[str, float] = {}
        for i, row in enumerate(rows):
            out[row["id"]] = 1.0 / (1.0 + i * 0.05)
        return out

    def _bigram_candidates(self, grams: set[str]) -> dict[str, float]:
        if not grams:
            return {}
        counter: Counter[str] = Counter()
        for g in grams:
            for qid in self._bigram_index.get(g, ()):
                counter[qid] += 1
        if not counter:
            return {}
        top = counter.most_common(40)
        max_hit = top[0][1] or 1
        return {qid: hit / max_hit for qid, hit in top}

    def query(
        self,
        text: str,
        *,
        type_id: int | None = None,
        top_k: int | None = None,
        fangduwei: bool = False,
    ) -> list[dict[str, Any]]:
        """返回按相关度降序的答案列表，score 范围 0~10（前端用 >=5 判断是否足够可信）。"""
        k = top_k or config.SEARCH_TOP_K
        clean = clean_query(text, fangduwei=fangduwei)
        if not clean:
            return []

        grams = _char_bigrams(clean)
        fts_scores = self._fts_candidates(tokenize(clean))
        gram_scores = self._bigram_candidates(grams)
        candidate_ids = set(fts_scores) | set(gram_scores)
        if not candidate_ids:
            return []

        results: list[dict[str, Any]] = []
        with self._lock:
            for qid in candidate_ids:
                item = self._questions.get(qid)
                if not item:
                    continue
                cand_clean = self._q_clean[qid]
                cand_grams = self._bigram_of[qid]
                char_sim = SequenceMatcher(None, clean, cand_clean).ratio()
                cover = len(grams & cand_grams) / len(grams) if grams else 0.0
                fts_bonus = fts_scores.get(qid, 0.0)
                gram_bonus = gram_scores.get(qid, 0.0)
                score = (
                    0.50 * char_sim
                    + 0.30 * cover
                    + 0.10 * fts_bonus
                    + 0.10 * gram_bonus
                ) * 10.0
                results.append(
                    {
                        "id": qid,
                        "question": item["question"],
                        "answer": item["answer"],
                        "score": round(score, 4),
                    }
                )

        results.sort(key=lambda x: x["score"], reverse=True)
        return results[:k]
