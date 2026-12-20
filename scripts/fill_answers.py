#!/usr/bin/env python3
"""用 s.175dt.com 接口补全题库答案映射（单线程串行，逐条打印日志）。

接口是关键词模糊搜索：GET ?c=10000&id=25&kw=<关键词>，返回最多 9 条命中，
每条形如 {"q":"题干（含 <b> 高亮）","a":["答案1","答案2",...]}。
其中 a 数组常同时含"游戏选项原文"和"题库描述性答案"，正好解决
题库答案与屏幕选项措辞对不上导致匹配失败的问题（如 demo3）。

默认只采集房都尉（type=25）。接口 id=25 本身也是房都尉题库，其它类型
（乡试/会试/殿试）题型与答案格式不同，用同一接口反查会引入错配，故不采集。

策略：
  1. 只取指定 type 的题目，从中提取中文关键词，去重；
  2. 逐个串行查询每个关键词，把返回的所有命中积累成一个接口题库池；
  3. 按归一化题干把池与该类型本地题库精确/高相似匹配，生成映射；
  4. 断点续传：已查询关键词记录在 .fill_keywords_done.json。

输出：server/data/answer_aliases.json  {归一化题干: [候选答案, ...]}

用法：
    python scripts/fill_answers.py                      # 仅房都尉（type=25，串行）
    python scripts/fill_answers.py --type 16            # 只采集会试
    python scripts/fill_answers.py --limit-words 100    # 试跑
    python scripts/fill_answers.py --only-map           # 跳过抓取，仅用现有池生成映射
"""
from __future__ import annotations

import argparse
import json
import random
import re
import sys
import time
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import quote

try:
    from curl_cffi import requests
except ImportError:
    sys.exit("缺少 curl_cffi，请先：pip install curl_cffi")

try:
    import jieba
except ImportError:
    sys.exit("缺少 jieba，请先：pip install jieba")

ROOT = Path(__file__).resolve().parents[1]
BANK = ROOT / "server/data/all_questions.json"
OUT = ROOT / "server/data/answer_aliases.json"
KEYWORDS_DONE = ROOT / "server/data/.fill_keywords_done.json"
POOL = ROOT / "server/data/.fill_pool.json"
API = "https://s.175dt.com/?c=10000&id=25&kw={kw}"

_TAG = re.compile(r"<[^>]+>")
_SPACE = re.compile(r"\s+")
_HAN = re.compile(r"[\u4e00-\u9fff]")
STOP = set(
    "什么 怎么 哪些 哪个 多少 为什么 一样 可以 是否 一个 问题 出现 进行 如下 以下 "
    "这个 那个 我们 你们 他们 自己 还是 因为 所以 如果 虽然 但是 哪里 怎样 如何 "
    "叫做 称为 表示 指的是 属于 之一 哪些 一下 什么 哪个".split()
)


def clean(s: str) -> str:
    return _SPACE.sub("", _TAG.sub("", s or ""))


def norm(s: str) -> str:
    return clean(s).replace("帐号", "账号").rstrip("？?。.！!：:")


def extract_keywords(bank: list[dict], per_q: int = 3) -> list[str]:
    words: set[str] = set()
    for item in bank:
        q = item.get("q", "")
        n = 0
        for w in jieba.lcut(q):
            w = w.strip()
            if len(w) < 2 or w in STOP or not _HAN.search(w):
                continue
            words.add(w)
            n += 1
            if n >= per_q:
                break
        # 整句也加入（短题有时整句能命中）
        if len(q) <= 16:
            words.add(q.rstrip("？?。."))
    return sorted(words)


def fetch(kw: str, max_retry: int = 5) -> tuple[list[dict], str]:
    """查询单词。返回 (hits, 状态标记)。

    限流返回 HTTP 200 但 body 为 {"status":429}，需识别后退避重试。
    状态标记：ok / limited / empty / error。
    """
    for attempt in range(max_retry + 1):
        try:
            r = requests.get(API.format(kw=quote(kw)), impersonate="chrome", timeout=12)
            if r.status_code == 200:
                data = r.json()
                if data.get("status") == 429:
                    wait = 3.0 * (attempt + 1) + random.random()
                    print(f"      [限流 status=429] 等待 {wait:.1f}s 后重试 "
                          f"({attempt+1}/{max_retry})", flush=True)
                    time.sleep(wait)
                    continue
                hits = data.get("hits", []) or []
                return hits, ("ok" if hits else "empty")
            if r.status_code == 429:
                wait = 3.0 * (attempt + 1) + random.random()
                print(f"      [限流 HTTP 429] 等待 {wait:.1f}s 后重试 "
                      f"({attempt+1}/{max_retry})", flush=True)
                time.sleep(wait)
                continue
            return [], f"http_{r.status_code}"
        except Exception as exc:
            wait = 2.0 * (attempt + 1)
            print(f"      [请求异常 {type(exc).__name__}] 等待 {wait:.1f}s 后重试 "
                  f"({attempt+1}/{max_retry})", flush=True)
            time.sleep(wait)
    return [], "limited"


def load_json(path: Path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--type", type=int, default=25,
                    help="只采集的题型 id：25 房都尉(默认) / 15 乡试 / 16 会试 / 17 殿试")
    ap.add_argument("--limit-words", type=int, default=0)
    ap.add_argument("--per-q", type=int, default=3, help="每题提取的关键词数")
    ap.add_argument("--delay", type=float, default=0.4, help="每词之间的延迟秒（避免限流）")
    ap.add_argument("--only-map", action="store_true", help="跳过抓取，仅用现有池生成映射")
    args = ap.parse_args()

    t0 = time.time()
    all_bank = json.loads(BANK.read_text(encoding="utf-8"))
    bank = [x for x in all_bank if int(x.get("type", -1)) == args.type]
    kw_done = set(load_json(KEYWORDS_DONE, []))
    pool: dict[str, list[str]] = load_json(POOL, {})  # 归一化题干 -> 接口 a 数组

    print(f"题型 type={args.type}，本地该类型 {len(bank)} 道 / 全库 {len(all_bank)} 道", flush=True)
    if not bank:
        print(f"警告：题库中没有 type={args.type} 的题目，请检查 --type 参数。", flush=True)

    if not args.only_map:
        all_kw = extract_keywords(bank, args.per_q)
        if args.limit_words:
            all_kw = all_kw[: args.limit_words]
        pending = [w for w in all_kw if w not in kw_done]
        print(f"该类型题 {len(bank)} 道，关键词 {len(all_kw)} 个，待查 {len(pending)}，"
              f"接口池已有 {len(pool)} 条（串行执行）", flush=True)

        stats = {"ok": 0, "empty": 0, "limited": 0, "error": 0}
        total = len(pending)

        for n, w in enumerate(pending, 1):
            hits, state = fetch(w)
            kw_done.add(w)
            if state == "ok":
                stats["ok"] += 1
            elif state == "limited":
                stats["limited"] += 1
            else:
                stats["error"] += 1

            added = 0
            for h in hits:
                q = norm(h.get("q", ""))
                answers = [str(a).strip() for a in (h.get("a") or []) if str(a).strip()]
                if q and answers:
                    before = len(pool.get(q, []))
                    pool[q] = list(dict.fromkeys(pool.get(q, []) + answers))
                    added += len(pool[q]) - before

            el = time.time() - t0
            eta = el / n * (total - n) if n else 0
            # 逐条打印日志
            print(f"[{n}/{total}] kw={w!r:<20} 状态={state:<12} 命中={len(hits):>2} "
                  f"新增答案={added:<3} 池={len(pool):<5} "
                  f"用时={el:.0f}s 剩余≈{eta:.0f}s", flush=True)

            if args.delay:
                time.sleep(args.delay)
            if n % 50 == 0:  # 每 50 词落盘一次
                POOL.write_text(json.dumps(pool, ensure_ascii=False), encoding="utf-8")
                KEYWORDS_DONE.write_text(json.dumps(sorted(kw_done), ensure_ascii=False), encoding="utf-8")

        # 落盘中间结果
        POOL.write_text(json.dumps(pool, ensure_ascii=False), encoding="utf-8")
        KEYWORDS_DONE.write_text(json.dumps(sorted(kw_done), ensure_ascii=False), encoding="utf-8")
        print(f"抓取统计：有结果={stats['ok']} 空={stats['empty']} "
              f"限流失败={stats['limited']} 其他错误={stats['error']}", flush=True)
    else:
        print(f"仅生成映射模式：使用现有接口池 {len(pool)} 条", flush=True)

    # 把接口池与本地题库匹配，生成映射
    aliases: dict[str, list[str]] = {}
    matched = 0
    pool_keys = list(pool.keys())
    for item in bank:
        key = norm(item.get("q", ""))
        if not key:
            continue
        answers = pool.get(key)
        if answers is None:
            # 高相似兜底（接口题干可能多/少几个字）
            best, score = None, 0.0
            for pk in pool_keys:
                if abs(len(pk) - len(key)) > 6:
                    continue
                s = SequenceMatcher(None, key, pk).ratio()
                if s > score:
                    score, best = s, pk
            if best and score >= 0.93:
                answers = pool[best]
        if answers:
            # 把题库原答案也纳入候选（去重）
            orig = str(item.get("a", "")).strip()
            merged = ([orig] if orig else []) + answers
            aliases[key] = list(dict.fromkeys(merged))
            matched += 1

    OUT.write_text(json.dumps(aliases, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n完成：接口池 {len(pool)} 条，匹配本地题库 {matched}/{len(bank)} 道，"
          f"映射写入 {OUT.relative_to(ROOT)}", flush=True)
    print(f"总耗时 {time.time()-t0:.0f}s", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
