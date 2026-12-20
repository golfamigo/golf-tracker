"""供產品負責人於終端機以隱藏輸入產生 WEB_PASSWORD_HASH（絕不回顯或記錄明文密碼）。"""

import getpass
import sys

from security import hash_password


def main() -> int:
    first = getpass.getpass("請輸入網頁登入密碼（輸入時不顯示）: ")
    if not first:
        print("密碼不可為空。", file=sys.stderr)
        return 1
    second = getpass.getpass("請再次輸入確認: ")
    if first != second:
        print("兩次輸入不一致，請重試。", file=sys.stderr)
        return 1
    print(hash_password(first))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
