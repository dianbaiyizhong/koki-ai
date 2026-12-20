"""与原 Java 服务保持一致的轻量级响应封装（前端无需改动取值路径）。"""
from __future__ import annotations

from typing import Any, Iterable


def ok(data: Any = None, message: str | None = None) -> dict:
    """对应原 ResultVO：{code, data}。"""
    body: dict[str, Any] = {"code": 0, "data": data}
    if message:
        body["message"] = message
    return body


def fail(message: str, code: int = 1) -> dict:
    return {"code": code, "message": message, "data": None}


def multi(result: Iterable[dict] | None, data: Any = None) -> dict:
    """对应原 ResultMultiVO：{total, result, data}。"""
    items = list(result or [])
    body: dict[str, Any] = {"total": len(items), "result": items}
    if data is not None:
        body["data"] = data
    return body


def answer_item(row_id: Any, question: str, answer: str, score: float) -> dict:
    """对应原 AnswerVO：{id, question, answer, score}。"""
    return {
        "id": str(row_id),
        "question": question,
        "answer": answer,
        "score": round(float(score), 4),
    }
