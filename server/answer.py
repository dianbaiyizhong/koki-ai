"""答题业务逻辑：题干识别 -> 题库检索 -> 选项匹配 -> 自动点击。"""
from __future__ import annotations

import io
import json
import logging
from difflib import SequenceMatcher
from typing import Any

import numpy as np
from PIL import Image

from . import config, mouse, ocr
from .search import QuestionSearch

log = logging.getLogger("koki.answer")


def _norm_key(s: str) -> str:
    """与 fill_answers.py 一致的映射键归一化。"""
    if not s:
        return ""
    s = "".join(s.split()).replace("帐号", "账号").rstrip("？?。.！!：:")
    return s


class AnswerAliases:
    """答案候选映射：题干 -> [游戏选项原文, 题库答案, ...]。

    由 fill_answers.py 生成，热重载（按文件 mtime），无需重启服务。
    用于解决题库答案与屏幕选项措辞对不上导致匹配失败的问题（如 demo3）。
    """

    def __init__(self, path=config.ANSWER_ALIASES_JSON):
        from pathlib import Path

        self.path = Path(path)
        self._data: dict[str, list[str]] = {}
        self._mtime = 0.0

    def _reload_if_changed(self):
        try:
            mtime = self.path.stat().st_mtime
        except OSError:
            self._data = {}
            self._mtime = 0.0
            return
        if mtime == self._mtime:
            return
        try:
            self._data = json.loads(self.path.read_text(encoding="utf-8"))
            self._mtime = mtime
            log.info("已加载答案映射 %d 条", len(self._data))
        except Exception as exc:
            log.warning("加载答案映射失败: %s", exc)

    def get(self, question: str, original_answer: str) -> list[str]:
        """返回该题所有候选答案（原文优先，题库答案保底）。"""
        self._reload_if_changed()
        out: list[str] = []
        if original_answer:
            out.append(original_answer)
        for a in self._data.get(_norm_key(question), []):
            if a and a not in out:
                out.append(a)
        return out


def _phash(image_bytes: bytes) -> np.ndarray:
    """感知哈希，用于界面特征图的稳定性比对。"""
    import cv2

    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError("无法解码特征图")
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, (32, 32), interpolation=cv2.INTER_AREA)
    dct = cv2.dct(np.float32(small))[:8, :8]
    avg = dct[1:, :].mean()
    return dct > avg


class AnswerService:
    def __init__(self, searcher: QuestionSearch):
        self.searcher = searcher
        self.feature_cache: dict[str, np.ndarray] = {}
        self.aliases = AnswerAliases()

    # ------------------------------------------------------------ 题干检索
    def find_answer(self, image_bytes: bytes, type_id: int) -> dict[str, Any]:
        from .models import answer_item, multi

        image_text = ocr.recognize(image_bytes)
        pure_text = ocr.clean_query(image_text, fangduwei=type_id == config.TYPE_FANGDUWEI)
        log.info("题干 OCR: %s", pure_text)
        if not pure_text:
            return multi([], data={"text": ""})

        hits = self.searcher.query(
            pure_text,
            type_id=type_id,
            fangduwei=type_id == config.TYPE_FANGDUWEI,
        )
        items = [
            answer_item(h["id"], h["question"], h["answer"], h["score"]) for h in hits
        ]
        return multi(items, data={"text": pure_text})

    # ------------------------------------------------------------ 界面特征
    def detect_feature(self, image_bytes: bytes, type_id: int, question_type: str = "0") -> bool:
        # 乡试固定显示；非答题类型一律放行（与原工程一致）
        if type_id == config.TYPE_XIANGSHI:
            return True
        if type_id not in config.SUPPORTED_TYPES:
            return True

        key = f"{type_id}_{question_type}"
        cached = self.feature_cache.get(key)
        if cached is not None:
            try:
                if int(np.count_nonzero(cached != _phash(image_bytes))) < config.FEATURE_SAME_THRESHOLD:
                    return True
            except Exception:
                pass

        # 特征图通常是一小条标题，识别到考试关键字才认为是答题界面
        text = ocr.recognize(image_bytes)
        # log.info("特征 OCR: %s", text)
        if any(kw in text for kw in config.FEATURE_KEYWORDS):
            try:
                self.feature_cache[key] = _phash(image_bytes)
                if len(self.feature_cache) > config.FEATURE_CACHE_MAX:
                    self.feature_cache.clear()
            except Exception as exc:
                log.warning("特征图缓存失败: %s", exc)
            return True
        return False

    # ------------------------------------------------------------ 选项匹配
    def parse_answer(
        self,
        files: list[bytes],
        answer: str,
        question: str,
        type_id: int,
        offset: tuple[int, int] = (0, 0),
        auto_click: bool = True,
    ) -> int:
        from .models import ok  # noqa: F401  保持接口风格一致

        # 候选答案：题库原答案 + 接口补全的游戏选项原文（如有映射）
        targets = [ocr.wipe_symbols(a) for a in self.aliases.get(question, answer)]
        targets = [t for t in dict.fromkeys(targets) if t]
        if not targets:
            return -1

        candidates: list[str] = []
        # RapidOCR 实例复用，串行识别 4 张小图即可（无需并行带来的线程安全问题）
        for raw in files:
            text = ocr.recognize(raw)
            candidates.append(ocr.wipe_symbols(text))
        log.info("选项 OCR: %s", candidates)

        # 精确匹配优先：任一候选答案命中任一选项即可
        result = -1
        for i, text in enumerate(candidates):
            if text and text in targets:
                result = i
                break

        if result == -1:
            # 相似度兜底：在所有 (选项 × 候选答案) 组合里取最高分
            best = 0.0
            for i, text in enumerate(candidates):
                if not text:
                    continue
                for target in targets:
                    sim = SequenceMatcher(None, text, target).ratio()
                    if sim > best:
                        best = sim
                        result = i
            if best < 0.5:
                result = -1
        else:
            log.info("答案映射命中候选: %s", targets)

        if result >= 0 and auto_click:
            log.info("匹配到选项 %s，请求自动点击", result)
            mouse.controller.click_answer(result, type_id, question, offset=offset)
        elif result >= 0:
            log.info("匹配到选项 %s，但 autoClick=False，不点击", result)
        return result
