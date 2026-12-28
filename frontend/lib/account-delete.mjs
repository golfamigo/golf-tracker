/**
 * 免登入帳號刪除全部資料：先刪伺服器，成功後才清本機。
 * 伺服器沒確認刪除時，本機資料一律不動。
 */

import { clearLocalData } from "./storage.mjs";
import { LANG_KEY } from "./i18n.mjs";
import { UNIT_KEY } from "./units.mjs";
import { fetchWithTimeout } from "./uploader.mjs";

const KEEP = new Set([LANG_KEY, UNIT_KEY]);

export function clearLocalSettings(storage) {
  const keys = [];
  for (let i = 0; i < (storage?.length ?? 0); i += 1) keys.push(storage.key(i));
  for (const key of keys) {
    if (key?.startsWith("golf-tracker-") && !KEEP.has(key)) storage.removeItem(key);
  }
}

/**
 * @returns {Promise<"done" | "server_failed" | "local_failed">}
 */
export async function deleteMyData({
  storage,
  fetchImpl = (...args) => globalThis.fetch(...args),
  clearData = clearLocalData,
  timeoutMs = 70_000,
}) {
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      "/api/v1/account/delete",
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "delete" }),
      },
      { timeoutMs },
    );
    if (!response.ok) return "server_failed";
  } catch {
    return "server_failed";
  }
  try {
    await clearData();
    clearLocalSettings(storage);
  } catch {
    return "local_failed";
  }
  return "done";
}
