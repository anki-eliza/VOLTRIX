import uuid
from typing import Any, Dict, Optional
from fastapi import Request, Response

from models.configuration import PackConfiguration

_CONFIG_STORE: Dict[str, PackConfiguration] = {}
_DATASET_STORE: Dict[str, Dict[str, Any]] = {}
_TWIN_STORE: Dict[str, Dict[str, Any]] = {}

SESSION_COOKIE = "voltrix_sid"


def get_session_id(request: Request) -> str:
    sid = request.cookies.get(SESSION_COOKIE)
    if not sid:
        sid = getattr(request.state, "voltrix_sid", None) or uuid.uuid4().hex
        request.state.voltrix_sid = sid
    return sid


def attach_session_cookie(response: Response, sid: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE,
        value=sid,
        httponly=True,
        samesite="lax",
        max_age=86400 * 7,
    )


def get_config(request: Request) -> PackConfiguration:
    sid = get_session_id(request)
    if sid not in _CONFIG_STORE:
        _CONFIG_STORE[sid] = PackConfiguration()
    return _CONFIG_STORE[sid]


def save_config(request: Request, cfg: PackConfiguration) -> PackConfiguration:
    sid = get_session_id(request)
    _CONFIG_STORE[sid] = cfg
    return cfg


def get_dataset(request: Request) -> Optional[Dict[str, Any]]:
    sid = get_session_id(request)
    return _DATASET_STORE.get(sid)


def save_dataset(request: Request, data: Dict[str, Any]) -> None:
    sid = get_session_id(request)
    _DATASET_STORE[sid] = data


def get_twin_result(request: Request) -> Optional[Dict[str, Any]]:
    sid = get_session_id(request)
    return _TWIN_STORE.get(sid)


def save_twin_result(request: Request, res: Dict[str, Any]) -> None:
    sid = get_session_id(request)
    _TWIN_STORE[sid] = res
