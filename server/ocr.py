"""OCR：本机直接推理，支持两种后端。

- ocrmac（默认）：调用 macOS Vision 框架，快且准，仅 macOS 可用。
- rapidocr：rapidocr_onnxruntime，跨平台。

通过 KOKI_OCR_BACKEND 切换。统一返回 [[box, text, score], ...]，
不再像原工程那样通过 HTTP 请求 127.0.0.1:8000/ocr，省掉一个进程。
"""
from __future__ import annotations

import hashlib
import io
import re
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any
import logging

import numpy as np

from . import config
log = logging.getLogger("ocr")

_engine: Any = None
_engine_lock = threading.Lock()
_cache: OrderedDict[str, tuple[float, str]] = OrderedDict()
_cache_lock = threading.Lock()


class _OcrMacEngine:
    """把 ocrmac 包装成与 RapidOCR 相同的调用签名：输入 BGR ndarray，返回 (result, elapse)。

    ocrmac 每条结果是 (text, confidence, bbox)，这里转成 rapidocr 的 [box, text, score]，
    这样 recognize() 的消费逻辑无需关心后端差异。
    """

    def __init__(self) -> None:
        from ocrmac import ocrmac

        self._ocrmac = ocrmac
        self._langs = config.OCR_OCRMAC_LANGS or ["zh-Hans", "en-US"]
        self._level = config.OCR_OCRMAC_LEVEL
        log.info("OCR 后端=ocrmac，语言=%s，级别=%s", self._langs, self._level)

    def __call__(self, bgr: np.ndarray):
        import cv2
        from PIL import Image

        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        image = Image.fromarray(rgb)
        # ocrmac.OCR 每次绑定一张图，recognize() 才真正推理
        ocr = self._ocrmac.OCR(
            image,
            recognition_level=self._level,
            language_preference=self._langs,
        )
        lines = ocr.recognize()
        # Vision 的 confidence 语义与 rapidocr 不同：大量行恰好是 0.5 甚至更低，
        # 直接沿用 OCR_CONFIDENCE(0.5) 会把正确文字整行误杀，导致「识别不出题」。
        # Vision 返回的都是它已认定的文字，这里统一给 1.0 绕过二次过滤。
        result = [[bbox, text, 1.0] for text, _score, bbox in lines]
        return result, None


class _RapidEngine:
    """rapidocr_onnxruntime 包装，保持与 _OcrMacEngine 一致。

    若存在 PP-OCRv4 server 版模型（scripts/download_rapid_models.py 下载到
    server/models/，或用 KOKI_RAPID_DET_MODEL / KOKI_RAPID_REC_MODEL 指定），
    会替代内置的 mobile 版，识别精度显著更好。
    """

    def __init__(self) -> None:
        from rapidocr_onnxruntime import RapidOCR

        kwargs: dict[str, Any] = {}
        if config.OCR_USE_COREML:
            kwargs = dict(det_use_coreml=True, cls_use_coreml=True, rec_use_coreml=True)
        if config.OCR_USE_CUDA:
            kwargs.update(det_use_cuda=True, cls_use_cuda=True, rec_use_cuda=True)
        if config.OCR_USE_DML:
            kwargs.update(det_use_dml=True, cls_use_dml=True, rec_use_dml=True)
        det = Path(config.OCR_RAPID_DET_MODEL)
        rec = Path(config.OCR_RAPID_REC_MODEL)
        if det.is_file():
            kwargs["det_model_path"] = str(det)
        if rec.is_file():
            kwargs["rec_model_path"] = str(rec)
        self._ocr = RapidOCR(**kwargs)
        used_det = "server" if det.is_file() else "mobile"
        used_rec = "server" if rec.is_file() else "mobile"
        accel = "CoreML" if config.OCR_USE_COREML else ("CUDA" if config.OCR_USE_CUDA else ("DirectML" if config.OCR_USE_DML else "CPU"))
        log.info(
            "OCR 后端=rapidocr（det=%s, rec=%s, 加速=%s）",
            used_det, used_rec, accel,
        )

    def __call__(self, bgr: np.ndarray):
        return self._ocr(bgr)


class _PaddleEngine:
    """paddleocr（2.7.x）包装，输出与 rapidocr 相同的 [box, text, score] 结构。

    paddleocr 2.7 的 ocr.ocr() 返回 [[box, (text, score)], ...]，
    个别版本会多包一层 batch 维度，这里做了归一化。
    """

    def __init__(self) -> None:
        try:
            from paddleocr import PaddleOCR
        except ImportError as exc:
            raise RuntimeError(
                "OCR 后端为 paddle 但环境里没有 paddleocr。"
                "请在所用 Python 环境安装 paddlepaddle + paddleocr 2.7（见 requirements-paddle.txt），"
                "或在设置里改用其他 OCR 后端。"
            ) from exc

        kwargs = dict(use_angle_cls=True, lang="ch")
        try:
            self._ocr = PaddleOCR(show_log=False, **kwargs)
        except TypeError:
            # 新版本移除了 show_log 参数
            self._ocr = PaddleOCR(**kwargs)
        log.info("OCR 后端=paddleocr")

    def __call__(self, bgr: np.ndarray):
        result = self._ocr.ocr(bgr, cls=True)
        lines = result or []
        # 归一化 batch 包裹：[[box,(t,s)],...] vs [[[box,(t,s)],...]]
        if (
            len(lines) == 1
            and isinstance(lines[0], list)
            and lines[0]
            and isinstance(lines[0][0], list)
            and lines[0][0]
            and isinstance(lines[0][0][0], list)
        ):
            lines = lines[0]
        normalized: list[list[Any]] = []
        for item in lines:
            if not item or len(item) < 2:
                continue
            box, text_score = item[0], item[1]
            text = str(text_score[0])
            try:
                score = float(text_score[1])
            except (IndexError, TypeError, ValueError):
                score = 1.0
            normalized.append([box, text, score])
        return normalized, None


def get_engine():
    """懒加载选中的 OCR 引擎。传入的 image 为 BGR numpy 数组。"""
    global _engine
    if _engine is None:
        with _engine_lock:
            if _engine is None:
                backend = config.OCR_BACKEND
                if backend == "ocrmac":
                    _engine = _OcrMacEngine()
                elif backend in ("rapidocr", "rapidocr_onnxruntime"):
                    _engine = _RapidEngine()
                elif backend in ("paddle", "paddleocr"):
                    _engine = _PaddleEngine()
                else:
                    raise ValueError(
                        f"未知 OCR_BACKEND={backend!r}，可选：ocrmac / rapidocr / paddle"
                    )
    return _engine


def _to_bgr(image: Any) -> np.ndarray:
    """把 bytes / PIL.Image / 路径 / ndarray 统一成 BGR ndarray。"""
    import cv2

    if isinstance(image, (bytes, bytearray)):
        arr = np.frombuffer(image, dtype=np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError("无法解码图片字节流")
        return bgr
    if isinstance(image, np.ndarray):
        return image
    if isinstance(image, Path):
        image = str(image)
    if isinstance(image, str):
        bgr = cv2.imread(image, cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError(f"无法读取图片: {image}")
        return bgr
    # PIL.Image 或其他具备 save 接口的对象
    from PIL import Image

    if not isinstance(image, Image.Image):
        image = Image.open(io.BytesIO(image)) if isinstance(image, io.BytesIO) else Image.open(image)
    return cv2.cvtColor(np.asarray(image.convert("RGB")), cv2.COLOR_RGB2BGR)


def convert_white(bgr: np.ndarray) -> np.ndarray:
    """移植原 ImageUtil.convertWhite：非深色像素置白，保留深色（白字）文字。"""
    h, w = bgr.shape[:2]
    rgba = np.dstack([bgr, np.full((h, w), 255, dtype=np.uint8)])
    argb = (
        (rgba[:, :, 3].astype(np.int64) << 24)
        | (rgba[:, :, 0].astype(np.int64) << 16)
        | (rgba[:, :, 1].astype(np.int64) << 8)
        | rgba[:, :, 2].astype(np.int64)
    )
    signed = np.where(argb >= 1 << 31, argb - (1 << 32), argb)
    mask = np.abs(signed) < 3_000_000
    out = rgba.copy()
    out[mask] = (255, 255, 255, 255)
    return out[:, :, :3]


# ----------------------------------------------------------------- 文本纠错
# OCR 常把 aq 识别成「知」、com 识别成「c0m」，不能写死网址，按语义匹配整段提示。
_RE_FANGDUWEI_TAIL = re.compile(r"[（(]?\s*可登录.{0,40}寻找正确答案\s*[）)]?")
_RE_EXAM_PREFIX = re.compile(r"御前科举大赛.*?题目")
_RE_TEN = re.compile(r"中国十大.*?之一")
_RE_BLANK = re.compile(r"[\s\t\r\n]+")

# 人工纠错表，沿用原工程 optimizeText 的规则
_REPLACEMENTS = (
    ("鸽占", "鸮卣"),
    ("古代成语", ""),
    ("龙开茶", "龙井茶"),
    ("美轮美英", "美轮美奂"),
    ("于字文", "千字文"),
    ("民族的民歌", ""),
    ("救勒歌", "敕勒歌"),
    ("收藏于山西博物院的卤", "收藏于山西博物院的鸮卣"),
    ("老壹之年", "耄耋之年"),
    ("乳钧纹盒", "乳钉纹簋(gui)"),
)


def optimize_text(text: str) -> str:
    if not text:
        return ""
    text = _RE_EXAM_PREFIX.sub("", text)
    text = _RE_TEN.sub("", text)
    for old, new in _REPLACEMENTS:
        text = text.replace(old, new)
    if text == "貼怪":
        text = "骷髅怪"
    if text.endswith("G"):
        text = text[:-1]
    return text.strip()


def normalize_text(text: str) -> str:
    """统一题库与 OCR 之间的常见异体写法（账号/帐号、帐户/账户）。"""
    if not text:
        return ""
    return text.replace("帐号", "账号").replace("帐户", "账户")


def clean_query(text: str, *, fangduwei: bool = False) -> str:
    """题干检索前的清洗（对应原 StringUtil.replaceBlank + 房都尉特判）。"""
    if not text:
        return ""
    text = normalize_text(_RE_BLANK.sub("", text))
    if fangduwei:
        text = _RE_FANGDUWEI_TAIL.sub("", text).replace("（）", "")
    return text


def wipe_symbols(text: str) -> str:
    """去掉所有标点，用于选项匹配（对应原 StringUtil.wipeAllSpecialSymbol）。"""
    if not text:
        return ""
    text = normalize_text(text)
    return re.sub(
        r"[\n`~!@#$%^&*()+=|{}':;',\[\].<>/?~！@#￥%……&*（）——+|{}【】‘；：”“’。， 、？《》]",
        "",
        text,
    )


# ----------------------------------------------------------------- 缓存
def _cache_get(key: str) -> str | None:
    with _cache_lock:
        item = _cache.get(key)
        if not item:
            return None
        ts, text = item
        if time.time() - ts > config.OCR_CACHE_TTL:
            _cache.pop(key, None)
            return None
        _cache.move_to_end(key)
        return text


def _cache_put(key: str, text: str) -> None:
    with _cache_lock:
        _cache[key] = (time.time(), text)
        _cache.move_to_end(key)
        while len(_cache) > config.OCR_CACHE_MAX:
            _cache.popitem(last=False)


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def recognize(image: Any, *, is_white: bool = False, use_cache: bool = True, optimize: bool = True) -> str:
    """识别图片中的全部文字并拼接。image 可为 bytes / PIL / 路径 / ndarray。

    optimize=False 时跳过题干专用的纠错清洗，保留原始识别文字（BGM 等通用场景使用）。
    """
    bgr = _to_bgr(image)
    cache_key = hashlib.md5(bgr.tobytes()).hexdigest() + ("_w" if is_white else "") + ("_o" if optimize else "")
    if use_cache:
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached

    if is_white:
        bgr = convert_white(bgr)

    # 补白边：PP-OCR 检测模型对贴边文字容易整行丢失，四周留白可消除裁剪框
    # 差 1 像素就「整行消失」的敏感问题
    if config.OCR_PAD > 0:
        import cv2

        bgr = cv2.copyMakeBorder(
            bgr, config.OCR_PAD, config.OCR_PAD, config.OCR_PAD, config.OCR_PAD,
            cv2.BORDER_CONSTANT, value=(255, 255, 255),
        )

    result, _ = get_engine()(bgr)
    parts: list[str] = []
    if result:
        for item in result:
            # rapidocr 返回 [box, text, score]
            if len(item) < 2:
                continue
            text = str(item[1])
            score = float(item[2]) if len(item) > 2 else 1.0
            if score >= config.OCR_CONFIDENCE:
                parts.append(text)

    text = "".join(parts)
    if optimize:
        text = optimize_text(text)
    if use_cache:
        _cache_put(cache_key, text)
    log.info("特征 OCR: %s", text)
    return text


# ----------------------------------------------------------------- 自检
_SELFTEST_TEXT = "梦幻西游答题器OCR自检千里之堤毁于蚁穴"

# 渲染自检图用的中文字体候选（macOS / Windows / Linux 各取常见路径）
_SELFTEST_FONTS = (
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/STHeiti Light.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
)


def self_test() -> dict[str, Any]:
    """渲染一张含固定中文的测试图并走一遍真实 OCR，验证引擎是否可用。

    不走缓存，每次都是真实推理；首次调用会顺带触发引擎懒加载，
    因此也能暴露依赖缺失（ocrmac / rapidocr 装不上）这类问题。
    """
    started = time.time()
    info: dict[str, Any] = {
        "ok": False,
        "backend": config.OCR_BACKEND,
        "expected": _SELFTEST_TEXT,
        "recognized": "",
        "elapsedMs": 0,
        "error": "",
    }
    try:
        from PIL import Image, ImageDraw, ImageFont

        font = None
        for path in _SELFTEST_FONTS:
            if Path(path).exists():
                try:
                    font = ImageFont.truetype(path, 32)
                    break
                except Exception:
                    continue
        if font is None:
            info["error"] = "系统中未找到可用中文字体，无法渲染自检图"
            return info

        img = Image.new("RGB", (660, 96), (255, 255, 255))
        draw = ImageDraw.Draw(img)
        draw.text((20, 30), _SELFTEST_TEXT, fill=(25, 25, 25), font=font)

        import cv2

        bgr = cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)
        text = recognize(bgr, use_cache=False)
        info["recognized"] = text
        clean = text.replace(" ", "").replace("：", "").replace(":", "")
        info["ok"] = _SELFTEST_TEXT in clean
        info["elapsedMs"] = int((time.time() - started) * 1000)
        log.info("OCR 自检: ok=%s 耗时=%sms 识别=%s", info["ok"], info["elapsedMs"], text)
    except Exception as exc:
        info["error"] = str(exc)
        info["elapsedMs"] = int((time.time() - started) * 1000)
        log.exception("OCR 自检失败")
    return info
