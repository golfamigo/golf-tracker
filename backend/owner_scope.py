"""目前請求屬於誰。None 代表密碼登入者或硬體（資料 owner_id 為 'owner'）。

免登入的匿名帳號靠資料庫 RLS（005_owner_scope.sql）分開；RLS 沒有生效時一律不開放。
"""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar, Token
import re

from sqlalchemy import text
from sqlalchemy.engine import Connection

OWNER_RE = re.compile(r"\Au_[0-9a-f]{32}\Z")
_current: ContextVar[str | None] = ContextVar("golf_owner", default=None)

_RLS_READY_SQL = text(
    """
    SELECT
        COUNT(*) = 7
        AND BOOL_AND(
            c.relrowsecurity
            AND (pg_get_userbyid(c.relowner) <> current_user OR c.relforcerowsecurity)
        )
        AND NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
    FROM pg_class c
    WHERE c.oid IN (
        to_regclass('public.raw_events'),
        to_regclass('public.tag_bindings'),
        to_regclass('public.event_adjustments'),
        to_regclass('public.event_hole_overrides'),
        to_regclass('public.hole_stroke_adjustments'),
        to_regclass('public.suggestion_resolutions'),
        to_regclass('public.course_revisions')
    )
    """
)
_SET_OWNER_SQL = text("SELECT set_config('app.owner_id', :owner, false)")


def use_owner(owner: str) -> Token[str | None]:
    if not OWNER_RE.match(owner):
        raise ValueError("invalid owner")
    return _current.set(owner)


def reset_owner(token: Token[str | None]) -> None:
    _current.reset(token)


def current_owner() -> str | None:
    return _current.get()


@contextmanager
def as_owner():
    """暫時以擁有者身分連線：只用於寫入公開球場圖前的查重。"""
    token = _current.set(None)
    try:
        yield
    finally:
        _current.reset(token)


def apply_owner(conn: Connection) -> None:
    """匿名請求的每個資料庫連線都要先呼叫；連線用完即關閉，不會帶到下一個請求。"""
    owner = _current.get()
    if owner is not None:
        conn.execute(_SET_OWNER_SQL, {"owner": owner})


def rls_ready(conn: Connection) -> bool:
    return conn.execute(_RLS_READY_SQL).scalar_one() is True
