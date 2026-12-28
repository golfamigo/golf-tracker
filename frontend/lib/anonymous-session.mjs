/**
 * 免登入使用：新裝置自動取得匿名帳號；原本用密碼登入的裝置不動。
 * 伺服器未開放時回 null，畫面照舊顯示登入。
 */

import { fetchWithTimeout } from "./uploader.mjs";

export const ACCOUNT_KEY = "golf-tracker-account-v1";

export function readAccount(storage) {
  try {
    const value = storage?.getItem(ACCOUNT_KEY);
    return value === "owner" || value === "anon" ? value : null;
  } catch {
    return null;
  }
}

export function rememberAccount(storage, value) {
  try {
    storage?.setItem(ACCOUNT_KEY, value);
  } catch {
    // 記不住只是下次再問伺服器
  }
}

export async function ensureSession({
  storage,
  hasUploaded,
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = 10_000,
}) {
  const known = readAccount(storage);
  // 已經用密碼上傳過的手機，不可默默換成另一個帳號
  if (known === "owner" || (known === null && hasUploaded)) return null;
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      "/api/v1/auth/anonymous",
      { method: "POST", credentials: "include", cache: "no-store" },
      { timeoutMs },
    );
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    const account = body?.account === "anonymous" ? "anon" : body?.account === "owner" ? "owner" : null;
    if (account) rememberAccount(storage, account);
    return account;
  } catch {
    return null;
  }
}
