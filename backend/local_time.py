"""使用者所在時區：由瀏覽器寫入的 golf_tz cookie 決定日期分組；沒有或無效時用台北時間。"""

from __future__ import annotations

from contextvars import ContextVar, Token
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

TZ_COOKIE_NAME = "golf_tz"
DEFAULT_TZ_NAME = "Asia/Taipei"
_NAME_RE = re.compile(r"\A[A-Za-z_]+(?:/[A-Za-z0-9_+\-]+){0,2}\Z")
# 部分瀏覽器仍回報舊名稱；執行環境（Python 與資料庫）不一定認得，統一換成現行名稱。
_RENAMED = {
    "Africa/Asmera": "Africa/Asmara",
    "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
    "America/Catamarca": "America/Argentina/Catamarca",
    "America/Coral_Harbour": "America/Atikokan",
    "America/Cordoba": "America/Argentina/Cordoba",
    "America/Godthab": "America/Nuuk",
    "America/Indianapolis": "America/Indiana/Indianapolis",
    "America/Jujuy": "America/Argentina/Jujuy",
    "America/Louisville": "America/Kentucky/Louisville",
    "America/Mendoza": "America/Argentina/Mendoza",
    "Asia/Calcutta": "Asia/Kolkata",
    "Asia/Katmandu": "Asia/Kathmandu",
    "Asia/Rangoon": "Asia/Yangon",
    "Asia/Saigon": "Asia/Ho_Chi_Minh",
    "Atlantic/Faeroe": "Atlantic/Faroe",
    "Europe/Kiev": "Europe/Kyiv",
    "Pacific/Enderbury": "Pacific/Kanton",
    "Pacific/Ponape": "Pacific/Pohnpei",
    "Pacific/Truk": "Pacific/Chuuk",
}
_current: ContextVar[str] = ContextVar("golf_tz", default=DEFAULT_TZ_NAME)


def valid_tz_name(value: object) -> str:
    if not isinstance(value, str) or len(value) > 64 or not _NAME_RE.match(value):
        return DEFAULT_TZ_NAME
    # 只收「區域/城市」與 UTC；localtime、posix/… 這類名稱資料庫不認得。
    if value == "GMT":
        value = "UTC"
    if value != "UTC" and ("/" not in value or value.startswith(("posix/", "right/"))):
        return DEFAULT_TZ_NAME
    value = _RENAMED.get(value, value)
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return DEFAULT_TZ_NAME
    return value


def use_tz(value: object) -> Token[str]:
    return _current.set(valid_tz_name(value))


def reset_tz(token: Token[str]) -> None:
    _current.reset(token)


def tz_name() -> str:
    return _current.get()


def tz() -> ZoneInfo:
    return ZoneInfo(_current.get())
