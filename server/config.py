"""服务配置。所有项均可通过 KOKI_* 环境变量覆盖，方便部署到不同机器。"""
from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
SOURCE_DIR = DATA_DIR / "source"
# 题库唯一加载源：由 merge_bank.py 汇总所有 JSON+SQL 去重后生成
BANK_JSON = DATA_DIR / "all_questions.json"
DB_PATH = DATA_DIR / "bank.sqlite"
# 答案候选映射（由 scripts/fill_answers.py 从 s.175dt.com 补全生成，可选）
ANSWER_ALIASES_JSON = DATA_DIR / "answer_aliases.json"


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, str(default)))
    except ValueError:
        return default


# ---------------------------------------------------------------- 服务
# 默认监听所有网卡，便于局域网访问；只在本机用时可设 KOKI_HOST=127.0.0.1
SERVER_HOST = os.getenv("KOKI_HOST", "0.0.0.0")
SERVER_PORT = _env_int("KOKI_PORT", 8088)
API_PREFIX = os.getenv("KOKI_PREFIX", "/koki")

# ---------------------------------------------------------------- 活动类型
TYPE_XIANGSHI = 15   # 乡试
TYPE_HUISHI = 16     # 会试
TYPE_DIANSHI = 17    # 殿试
TYPE_FANGDUWEI = 25  # 房都尉
SUPPORTED_TYPES = (TYPE_XIANGSHI, TYPE_HUISHI, TYPE_DIANSHI, TYPE_FANGDUWEI)
EXAM_TYPES = (TYPE_XIANGSHI, TYPE_HUISHI, TYPE_DIANSHI)

# ---------------------------------------------------------------- 鼠标自动化
AUTO_CLICK_ENABLED = os.getenv("KOKI_AUTO_CLICK", "1") == "1"
# uvicorn 访问日志（/feature 等高频请求会刷屏），默认关闭，KOKI_ACCESS_LOG=1 打开
ACCESS_LOG = os.getenv("KOKI_ACCESS_LOG", "0") == "1"
AUTO_CLICK_TYPES = {
    int(x) for x in os.getenv("KOKI_AUTO_CLICK_TYPES", "15,16,17,25").split(",")
    if x.strip().isdigit()
}
WINDOW_OFFSET_X = _env_int("KOKI_OFFSET_X", 0)
WINDOW_OFFSET_Y = _env_int("KOKI_OFFSET_Y", 0)
CLICK_DELAY = _env_float("KOKI_CLICK_DELAY", 0.12)

# 屏幕绝对坐标，来自原工程 RealTimeAnswer；如窗口位置不同请用 OFFSET 调整
CLICK_COORDS = {
    TYPE_FANGDUWEI: [(377, 440), (641, 440), (377, 518), (641, 518)],
}
DEFAULT_CLICK_COORDS = [(545, 479), (729, 479), (561, 556), (721, 558)]

# ---------------------------------------------------------------- OCR
OCR_CACHE_MAX = _env_int("KOKI_OCR_CACHE_MAX", 512)
OCR_CACHE_TTL = _env_int("KOKI_OCR_CACHE_TTL", 3600)
OCR_CONFIDENCE = _env_float("KOKI_OCR_CONFIDENCE", 0.5)
# OCR 前给图片四周补白边（像素）：裁剪框切到文字边缘时，检测模型会把整行丢掉；
# 补白后文字永不贴边，校准不再需要抠到像素级。0 可关闭。
OCR_PAD = _env_int("KOKI_OCR_PAD", 12)
# OCR 后端：ocrmac（macOS Vision，快且准，仅 macOS） / rapidocr（ONNX Runtime，跨平台）
#          / paddle（paddleocr 2.7.x，需要 venv 里装有 paddlepaddle + paddleocr）
OCR_BACKEND = os.getenv("KOKI_OCR_BACKEND", "ocrmac").strip().lower()
# ocrmac 必须显式指定中文，否则中文会识别成乱码；fast 模式不支持中文，只能用 accurate
OCR_OCRMAC_LANGS = [x.strip() for x in os.getenv("KOKI_OCR_LANGS", "zh-Hans,en-US").split(",") if x.strip()]
OCR_OCRMAC_LEVEL = os.getenv("KOKI_OCR_LEVEL", "accurate")
# Mac 上可设为 1 开启 CoreML 加速（仅 rapidocr 后端需要，实测提速不明显）
OCR_USE_COREML = os.getenv("KOKI_OCR_COREML", "0") == "1"
# Windows 上 rapidocr 的 GPU 加速（需对应 onnxruntime 包支持，失败会自动回退 CPU）：
#   KOKI_OCR_DML=1  → DirectML，任意 DX12 显卡（N/A/I），pip install onnxruntime-directml
#   KOKI_OCR_CUDA=1 → CUDA，NVIDIA 显卡，pip install onnxruntime-gpu 并装好 CUDA/cuDNN
OCR_USE_DML = os.getenv("KOKI_OCR_DML", "0") == "1"
OCR_USE_CUDA = os.getenv("KOKI_OCR_CUDA", "0") == "1"
# rapidocr 自定义模型：默认自动检测 server/models/ 下的 PP-OCRv4 server 版
# （由 scripts/download_rapid_models.py 下载），也可用环境变量显式指定路径
OCR_RAPID_DET_MODEL = os.getenv(
    "KOKI_RAPID_DET_MODEL",
    str(BASE_DIR / "models" / "ch_PP-OCRv4_det_server.onnx"),
)
OCR_RAPID_REC_MODEL = os.getenv(
    "KOKI_RAPID_REC_MODEL",
    str(BASE_DIR / "models" / "ch_PP-OCRv4_rec_server.onnx"),
)

# ---------------------------------------------------------------- 检索
SEARCH_TOP_K = _env_int("KOKI_SEARCH_TOP_K", 5)
ANSWER_MIN_SCORE = _env_float("KOKI_ANSWER_MIN_SCORE", 5.0)

# ---------------------------------------------------------------- 界面特征
FEATURE_KEYWORDS = (
    "会试", "答题", "殿试", "乡试", "房都尉", "股试", "看图说话", "科举", "选择答案",
)
FEATURE_SAME_THRESHOLD = _env_int("KOKI_FEATURE_SAME_THRESHOLD", 10)
FEATURE_CACHE_MAX = 64
