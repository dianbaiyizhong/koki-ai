#!/usr/bin/env python3
"""从 all_questions.json 构建 SQLite 题库，并建立 FTS5 索引。

题库来源：由 merge_bank.py 汇总所有 JSON + SQL 去重后生成的单一 JSON 文件。
默认读 server/data/all_questions.json，可用 --input 指定其他文件。

用法：
    python scripts/build_bank.py
    python scripts/build_bank.py --input /path/to/all_questions.json
    python scripts/build_bank.py --db /path/to/bank.sqlite
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server import config  # noqa: E402
from server.search import tokenize  # noqa: E402
from server.ocr import clean_query  # noqa: E402

_TAG = re.compile(r"<[^>]+>")


def strip_html(text: str) -> str:
    return _TAG.sub("", text or "").strip()


def load_bank(input_path: Path) -> list[dict]:
    """读取合并题库 JSON，兼容 q/a 与 question/answer 两种字段名。"""
    if not input_path.exists():
        raise FileNotFoundError(f"题库文件不存在：{input_path}")
    data = json.loads(input_path.read_text(encoding="utf-8"))
    items: list[dict] = []
    for row in data:
        q = strip_html(row.get("q", row.get("question", "")))
        a = strip_html(row.get("a", row.get("answer", "")))
        if not q or not a:
            continue
        items.append({
            "question": q,
            "answer": a,
            "source": row.get("source", input_path.name),
        })
    return items


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, default=config.BANK_JSON,
                        help="合并题库 JSON（默认 server/data/all_questions.json）")
    parser.add_argument("--db", type=Path, default=config.DB_PATH)
    args = parser.parse_args()

    bank = load_bank(args.input)

    # 按清洗后的题干去重（all_questions.json 已去重，这里再保底一次）
    seen: set[str] = set()
    unique: list[dict] = []
    for item in bank:
        key = clean_query(item["question"])
        if not key or key in seen:
            continue
        seen.add(key)
        unique.append(item)

    args.db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(args.db))
    conn.executescript(
        """
        DROP TABLE IF EXISTS questions_fts;
        DROP TABLE IF EXISTS questions;
        CREATE TABLE questions (
            id TEXT PRIMARY KEY,
            question TEXT NOT NULL,
            answer TEXT NOT NULL,
            q_clean TEXT NOT NULL,
            source TEXT
        );
        CREATE VIRTUAL TABLE questions_fts USING fts5(id UNINDEXED, q_tokens);
        """
    )

    for item in unique:
        qid = hashlib.md5(item["question"].encode("utf-8")).hexdigest()[:16]
        q_clean = clean_query(item["question"])
        conn.execute(
            "INSERT INTO questions(id, question, answer, q_clean, source) VALUES (?,?,?,?,?)",
            (qid, item["question"], item["answer"], q_clean, item["source"]),
        )
        conn.execute(
            "INSERT INTO questions_fts(id, q_tokens) VALUES (?,?)",
            (qid, " ".join(tokenize(q_clean))),
        )
    conn.commit()
    conn.execute("PRAGMA optimize")
    conn.close()

    print(f"题库构建完成：{len(unique)} 道题（来自 {args.input.name}）-> {args.db}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
