"""纯 Python 答题服务（FastAPI）。接口路径与返回结构与原 Java 服务一致。"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from . import config, mouse
from .answer import AnswerService
from .models import fail, ok
from .search import QuestionSearch

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("koki")

_state: dict[str, Any] = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("加载题库...")
    state = QuestionSearch()
    _state["searcher"] = state
    _state["service"] = AnswerService(state)
    log.info("题库加载完成，共 %s 道题", state.size)
    yield
    _state.clear()


app = FastAPI(title="梦幻西游答题器（Python 版）", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

api = FastAPI()
api.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def service() -> AnswerService:
    return _state["service"]


@api.post("/answer/find")
async def find_answer(
    file: UploadFile = File(...),
    type: int = Form(...),
):
    try:
        raw = await file.read()
        return service().find_answer(raw, type)
    except Exception as exc:
        log.exception("题干识别失败")
        return fail(str(exc))


@api.post("/answer/parse")
async def parse_answer(
    file: list[UploadFile] = File(...),
    answer: str = Form(...),
    question: str = Form(...),
    typeId: int = Form(...),
    offsetX: int = Form(0),
    offsetY: int = Form(0),
    autoClick: bool = Form(True),
):
    try:
        images = [await item.read() for item in file]
        index = service().parse_answer(
            images,
            answer,
            question,
            typeId,
            offset=(offsetX, offsetY),
            auto_click=autoClick,
        )
        return ok(index)
    except Exception as exc:
        log.exception("选项识别失败")
        return fail(str(exc))


@api.post("/answer/parse/mobile")
async def parse_answer_mobile(file: list[UploadFile] = File(...)):
    # 原接口预留，保留兼容性
    return ok(None)


@api.post("/feature")
async def feature(
    file: UploadFile = File(...),
    type: int = Form(...),
    questionType: str = Form("0"),
):
    try:
        raw = await file.read()
        return ok(service().detect_feature(raw, type, questionType))
    except Exception as exc:
        log.exception("特征识别失败")
        return ok(False)


@api.get("/test")
async def test():
    return "success"


@api.get("/ocr/selftest")
async def ocr_selftest():
    """渲染一张中文测试图走一遍真实 OCR，验证引擎可用性。"""
    from . import ocr

    try:
        return ok(ocr.self_test())
    except Exception as exc:
        log.exception("OCR 自检接口异常")
        return fail(str(exc))


@api.post("/ocr/recognize")
async def ocr_recognize(
    file: UploadFile = File(...),
    isWhite: bool = Form(False),
    optimize: bool = Form(True),
    useCache: bool = Form(True),
):
    """通用 OCR：只返回图片中的文字，不做题库检索。

    供 BGM 场景监听等自定义区域识别使用。返回 {code, data: {text}}。
    """
    from . import ocr

    try:
        raw = await file.read()
        text = ocr.recognize(raw, is_white=isWhite, optimize=optimize, use_cache=useCache)
        return ok({"text": text})
    except Exception as exc:
        log.exception("通用 OCR 失败")
        return fail(str(exc))


@api.get("/click")
async def click():
    mouse.controller.click()
    return ok("success")


@api.get("/clickRight")
async def click_right():
    mouse.controller.click(button="right")
    return ok("success")


@api.get("/move")
async def move():
    mouse.controller.move(1660, 413 + 436)
    return ok("success")


@api.post("/refresh")
@api.get("/refresh")
async def refresh():
    # 原服务在此调用外部 8000 端口刷新窗口；Python 版已内置鼠标控制，无需额外进程
    return ok("success")


@api.post("/login")
async def login(request: Request):
    # 扫码登录由原工程的外部脚本提供，当前版本仅兼容接口
    try:
        await request.json()
    except Exception:
        pass
    return ok("success")


app.mount(config.API_PREFIX, api)


def main() -> None:
    import uvicorn

    # 业务日志（题干 OCR、自动点击等）保留输出；uvicorn 的每请求访问日志默认关闭
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run(
        "server.app:app",
        host=config.SERVER_HOST,
        port=config.SERVER_PORT,
        log_level="info",
        access_log=config.ACCESS_LOG,
    )


if __name__ == "__main__":
    main()
