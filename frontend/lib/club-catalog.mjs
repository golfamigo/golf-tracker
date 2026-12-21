import catalogData from "./club_catalog.json" with { type: "json" };

export const CLUB_CATALOG = catalogData;
export const CLUB_CATEGORIES = Object.freeze([...catalogData.categories]);
export const CATEGORY_LABELS = Object.freeze({ ...catalogData.category_labels });
export const BUILTIN_CLUBS = Object.freeze(
  [...catalogData.clubs].sort((a, b) => Number(a.sort_order) - Number(b.sort_order)),
);
export const CLUBS_BY_CODE = Object.freeze(
  Object.fromEntries(BUILTIN_CLUBS.map((club) => [club.code, club])),
);

export const PENALTY_DISPLAY_NAME = "罰桿貼紙";
export const MAX_CUSTOM_CLUB_NAME_LENGTH = 20;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\p{Cf}]/u;

/**
 * 驗證自訂球桿名稱（去頭尾空白後 1~20 字、不含控制字元）。
 *
 * @param {string} rawName
 * @returns {{ ok: true, name: string } | { ok: false, message: string }}
 */
export function validateCustomClubName(rawName) {
  if (typeof rawName !== "string") {
    return { ok: false, message: "請輸入自訂球桿名稱。" };
  }
  if (CONTROL_CHAR_RE.test(rawName)) {
    return { ok: false, message: "自訂名稱不可包含換行或控制字元。" };
  }
  const trimmed = rawName.trim();
  const codePointLength = Array.from(trimmed).length;
  if (codePointLength < 1) {
    return { ok: false, message: "請輸入自訂球桿名稱（不可全為空白）。" };
  }
  if (codePointLength > MAX_CUSTOM_CLUB_NAME_LENGTH) {
    return {
      ok: false,
      message: `自訂球桿名稱不可超過 ${MAX_CUSTOM_CLUB_NAME_LENGTH} 字。`,
    };
  }
  return { ok: true, name: trimmed };
}
