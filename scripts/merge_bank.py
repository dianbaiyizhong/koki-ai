#!/usr/bin/env python3
"""把 4 个 question_bank*.json + koki.sql（t_question_bank / t_query_word）
全部合并去重，导出为一个 JSON 文件。

用法：
    python scripts/merge_bank.py
    python scripts/merge_bank.py --sql /path/to/koki.sql --out /path/to/all_questions.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server import config  # noqa: E402
from server.ocr import clean_query  # noqa: E402

_TAG = re.compile(r"<[^>]+>")
_INSERT_BANK = "INSERT INTO `t_question_bank` VALUES "
_INSERT_WORD = "INSERT INTO `t_query_word` VALUES "


def strip_html(text: str) -> str:
    return _TAG.sub("", text or "").strip()


def parse_values(line: str) -> list[str] | None:
    """解析 t_question_bank INSERT：字段在单引号内，'' 为转义引号，type 为裸数字。"""
    inner = line.strip().split("VALUES (", 1)[1].strip().rstrip(";")
    if inner.endswith(")"):
        inner = inner[:-1]
    fields: list[str] = []
    i, n = 0, len(inner)
    while i < n:
        ch = inner[i]
        if ch == "'":
            i += 1
            buf: list[str] = []
            while i < n:
                if inner[i] == "'":
                    if i + 1 < n and inner[i + 1] == "'":
                        buf.append("'")
                        i += 2
                        continue
                    i += 1
                    break
                buf.append(inner[i])
                i += 1
            fields.append("".join(buf))
            while i < n and inner[i] in ", \t":
                i += 1
        else:
            j = i
            while j < n and inner[j] != ",":
                j += 1
            token = inner[i:j].strip()
            if token:
                fields.append(token)
            i = j + 1
    return fields if len(fields) >= 3 else None


def load_json_bank(source_dir: Path) -> list[dict]:
    out: list[dict] = []
    for path in sorted(source_dir.glob("question_bank*.json")):
        for row in json.loads(path.read_text(encoding="utf-8")):
            q, a = strip_html(row.get("q", "")), strip_html(row.get("a", ""))
            if not q or not a:
                continue
            out.append({"q": q, "a": a, "type": row.get("type", 0), "source": path.name})
    return out


def load_sql(sql_path: Path) -> tuple[list[dict], list[dict]]:
    bank, word = [], []
    with sql_path.open(encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if s.startswith(_INSERT_BANK):
                fields = parse_values(s)
                if not fields:
                    continue
                q, a = strip_html(fields[1]), strip_html(fields[2])
                if not q or not a:
                    continue
                typ = fields[4] if len(fields) >= 5 else 0
                bank.append({"q": q, "a": a, "type": typ, "source": "koki.sql:t_question_bank"})
            elif s.startswith(_INSERT_WORD):
                parts = s.split("', '")
                if len(parts) < 3:
                    continue
                raw = parts[1].lstrip("'").rstrip("'\n ").replace('\\"', '"')
                try:
                    arr = json.loads(raw)
                except (ValueError, TypeError):
                    continue
                for row in arr:
                    q, a = strip_html(row.get("q", "")), strip_html(row.get("a", ""))
                    if not q or not a:
                        continue
                    word.append({"q": q, "a": a, "type": "", "source": "koki.sql:t_query_word"})
    return bank, word


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=config.SOURCE_DIR)
    parser.add_argument("--sql", type=Path,
                        default=Path("/Users/huanghaoming/Documents/GitHub/koki/koki-server/koki.sql"))
    parser.add_argument("--out", type=Path, default=ROOT / "server/data/all_questions.json")
    args = parser.parse_args()

    groups: list[tuple[str, list[dict]]] = [
        ("question_bank*.json", load_json_bank(args.source)),
    ]
    if args.sql and args.sql.exists():
        b, w = load_sql(args.sql)
        groups += [("t_question_bank", b), ("t_query_word", w)]
    else:
        print(f"警告：SQL 文件不存在或未找到：{args.sql}")

    total_raw = 0
    for name, items in groups:
        print(f"{name}: {len(items)} 条")
        total_raw += len(items)
    print(f"原始合计: {total_raw} 条")

    # 按清洗后的题干去重，保留首次出现（JSON 优先，其次 t_question_bank，最后 t_query_word）
    seen: set[str] = set()
    unique: list[dict] = []
    dup = 0
    for _, items in groups:
        for item in items:
            key = clean_query(item["q"])
            if not key or key in seen:
                dup += 1
                continue
            seen.add(key)
            unique.append(item)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(unique, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"重复/空题: {dup} 条")
    print(f"去重后: {len(unique)} 条 -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
