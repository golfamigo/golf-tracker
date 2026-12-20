"""可重複執行之網頁登入設定腳本（由產品負責人在自己終端機以隱藏輸入執行）。

行為保證：
- 隱藏輸入密碼兩次；空白、兩次不一致或雜湊失敗時不改動 .env。
- 雜湊以冒號分隔，絕不含 $（避免 Docker Compose .env 變數展開誤清）。
- 更新既有鍵值而非重複附加；SESSION_SECRET 不存在時才自動產生。
- 寫入時維持 .env 權限 600，全程不顯示密碼、雜湊或 SESSION_SECRET。
"""

import getpass
import os
from pathlib import Path
import secrets
import sys
import tempfile
from typing import Callable

from security import hash_password

DEFAULT_ENV_PATH = Path("/opt/apps/golf-tracker/.env")
DEFAULT_ALLOWED_ORIGIN = "https://golf.fatelie.com"
MAX_PASSWORD_LENGTH = 256


def configure_env_file(
    env_path: Path,
    *,
    read_password: Callable[[str], str] = getpass.getpass,
    default_allowed_origin: str = DEFAULT_ALLOWED_ORIGIN,
) -> tuple[bool, str]:
    first = read_password("請輸入網頁登入密碼（輸入時不顯示）: ")
    if not first or not first.strip():
        return False, "密碼不可為空，未更動 .env。"
    if len(first) > MAX_PASSWORD_LENGTH:
        return False, f"密碼長度不可超過 {MAX_PASSWORD_LENGTH} 字，未更動 .env。"
    second = read_password("請再次輸入確認: ")
    if first != second:
        return False, "兩次輸入不一致，未更動 .env。"

    try:
        pw_hash = hash_password(first)
    except Exception:
        return False, "產生密碼雜湊失敗，未更動 .env。"

    if "$" in pw_hash:
        return False, "雜湊格式異常（含 $），未更動 .env。"

    existing_lines: list[str] = []
    if env_path.exists():
        existing_lines = env_path.read_text(encoding="utf-8").splitlines()

    has_session_secret = False
    has_allowed_origin = False
    replaced_hash = False
    output_lines: list[str] = []

    for line in existing_lines:
        stripped = line.strip()
        if stripped.startswith("WEB_PASSWORD_HASH="):
            if not replaced_hash:
                output_lines.append(f"WEB_PASSWORD_HASH={pw_hash}")
                replaced_hash = True
            continue
        if stripped.startswith("SESSION_SECRET="):
            value = stripped.split("=", 1)[1].strip()
            if value and not has_session_secret:
                output_lines.append(line)
                has_session_secret = True
            continue
        if stripped.startswith("ALLOWED_ORIGIN="):
            value = stripped.split("=", 1)[1].strip()
            if value and not has_allowed_origin:
                output_lines.append(line)
                has_allowed_origin = True
            continue
        output_lines.append(line)

    if not replaced_hash:
        output_lines.append(f"WEB_PASSWORD_HASH={pw_hash}")
    if not has_session_secret:
        output_lines.append(f"SESSION_SECRET={secrets.token_hex(32)}")
    if not has_allowed_origin:
        output_lines.append(f"ALLOWED_ORIGIN={default_allowed_origin}")

    content = "\n".join(output_lines) + "\n"
    env_path.parent.mkdir(parents=True, exist_ok=True)

    fd, tmp_name = tempfile.mkstemp(prefix=".env.tmp.", dir=str(env_path.parent))
    tmp_path = Path(tmp_name)
    try:
        try:
            os.chmod(tmp_path, 0o600)
        except OSError:
            pass
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
        try:
            os.chmod(tmp_path, 0o600)
        except OSError:
            pass
        os.replace(tmp_path, env_path)
        try:
            os.chmod(env_path, 0o600)
        except OSError:
            pass
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        return False, "寫入 .env 失敗，已保留原檔。"

    return True, f"已更新 {env_path} 的網頁登入設定（權限 600）。"


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    target = Path(args[0]) if args else DEFAULT_ENV_PATH
    ok, message = configure_env_file(target)
    stream = sys.stdout if ok else sys.stderr
    print(message, file=stream)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
