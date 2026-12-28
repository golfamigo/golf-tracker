import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from collections import deque

COOKIE_NAME = "golf_session"
SESSION_TTL_SECONDS = 7_776_000  # 90 days
SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32


def _const_eq(left: str, right: str) -> bool:
    """安全常數時間字串比對：將字串轉為 UTF-8 位元組，避免非 ASCII 字元觸發 TypeError。"""
    try:
        return hmac.compare_digest(left.encode("utf-8"), right.encode("utf-8"))
    except UnicodeEncodeError:
        return False


def hash_password(password: str, salt: bytes | None = None) -> str:
    if not isinstance(password, str) or not password:
        raise ValueError("Password must be a non-empty string")
    try:
        password_bytes = password.encode("utf-8", errors="strict")
    except UnicodeEncodeError as exc:
        raise ValueError("Password contains invalid Unicode characters") from exc
    actual_salt = salt if salt is not None else secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password_bytes,
        salt=actual_salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    # 使用冒號分隔，完全不含 $，避免 Docker Compose .env 變數展開誤清雜湊
    return f"scrypt:{SCRYPT_N}:{SCRYPT_R}:{SCRYPT_P}:{actual_salt.hex()}:{derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    if not isinstance(password, str) or not password or not isinstance(stored_hash, str):
        return False
    try:
        password_bytes = password.encode("utf-8", errors="strict")
    except UnicodeEncodeError:
        return False
    parts = stored_hash.strip().split(":")
    if len(parts) != 6 or parts[0] != "scrypt":
        return False
    try:
        n = int(parts[1])
        r = int(parts[2])
        p = int(parts[3])
        salt = bytes.fromhex(parts[4])
        expected = bytes.fromhex(parts[5])
    except ValueError:
        return False
    if n <= 0 or r <= 0 or p <= 0 or len(salt) < 8 or len(expected) < 16:
        return False
    try:
        actual = hashlib.scrypt(
            password_bytes,
            salt=salt,
            n=n,
            r=r,
            p=p,
            dklen=len(expected),
        )
    except ValueError:
        return False
    return hmac.compare_digest(actual, expected)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode((text + padding).encode("ascii"))


def create_session_token(
    secret: str,
    now_ts: float | None = None,
    ttl_seconds: int = SESSION_TTL_SECONDS,
    subject: str | None = None,
) -> str:
    if not secret:
        raise ValueError("SESSION_SECRET missing")
    issued = int(time.time() if now_ts is None else now_ts)
    payload = {"iat": issued, "exp": issued + int(ttl_seconds)}
    if subject is not None:
        payload["sub"] = subject
    payload_bytes = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload_b64 = _b64url_encode(payload_bytes)
    sig = hmac.new(secret.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_session_token(
    token: str | None,
    secret: str,
    now_ts: float | None = None,
) -> bool:
    return session_claims(token, secret, now_ts) is not None


def session_claims(
    token: str | None,
    secret: str,
    now_ts: float | None = None,
) -> dict | None:
    """簽章與期限都正確時回傳內容；匿名帳號另有 sub。"""
    if not token or not secret or "." not in token:
        return None
    parts = token.split(".")
    if len(parts) != 2:
        return None
    payload_b64, sig_b64 = parts
    try:
        payload_b64_bytes = payload_b64.encode("ascii")
        expected_sig = hmac.new(
            secret.encode("utf-8"),
            payload_b64_bytes,
            hashlib.sha256,
        ).digest()
        actual_sig = _b64url_decode(sig_b64)
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        return None
    if not hmac.compare_digest(actual_sig, expected_sig):
        return None
    if not isinstance(payload, dict):
        return None
    exp = payload.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, int):
        return None
    current = time.time() if now_ts is None else now_ts
    return payload if current < exp else None


def verify_hardware_api_key(
    authorization_header: str | None,
    api_key_header: str | None,
    expected_api_key: str,
) -> bool:
    if not expected_api_key:
        return False
    if api_key_header is not None:
        return _const_eq(api_key_header, expected_api_key)
    if authorization_header is not None:
        prefix = "Bearer "
        if authorization_header.startswith(prefix):
            token = authorization_header[len(prefix):]
            if token:
                return _const_eq(token, expected_api_key)
    return False


def verify_origin(origin_header: str | None, allowed_origin: str) -> bool:
    if not origin_header or not allowed_origin:
        return False
    if "\n" in origin_header or "\r" in origin_header:
        return False
    return _const_eq(origin_header, allowed_origin.rstrip("/"))


class LoginRateLimiter:
    """In-memory sliding-window login failure limiter."""

    def __init__(self, max_attempts: int = 5, window_seconds: int = 300) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._attempts: dict[str, deque[float]] = {}

    def _prune(self, bucket: deque[float], now_ts: float) -> None:
        cutoff = now_ts - self.window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

    def is_limited(self, client_key: str, now_ts: float | None = None) -> bool:
        now_val = time.monotonic() if now_ts is None else now_ts
        with self._lock:
            bucket = self._attempts.get(client_key)
            if not bucket:
                return False
            self._prune(bucket, now_val)
            return len(bucket) >= self.max_attempts

    def record_failure(self, client_key: str, now_ts: float | None = None) -> None:
        now_val = time.monotonic() if now_ts is None else now_ts
        with self._lock:
            bucket = self._attempts.setdefault(client_key, deque())
            self._prune(bucket, now_val)
            bucket.append(now_val)

    def clear(self, client_key: str) -> None:
        with self._lock:
            self._attempts.pop(client_key, None)

    def reset(self) -> None:
        with self._lock:
            self._attempts.clear()
