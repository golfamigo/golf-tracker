export const TAG_UID_PATTERN = /^(?:[0-9a-fA-F]{2})+$/;

const HEX_BYTE_PATTERN = /^[0-9a-fA-F]{2}$/;

/**
 * 將 Web NFC 回傳的 serialNumber（通常為冒號分隔十六進位）
 * 正規化為 shared/event_schema.json 的 tag_uid 格式（不含冒號、偶數長度大寫十六進位）。
 *
 * @param {unknown} rawUid
 * @returns {{ ok: true, uid: string } | { ok: false, code: "NFC_UID_MISSING" | "NFC_UID_INVALID" }}
 */
export function normalizeTagUid(rawUid) {
  if (typeof rawUid !== "string") {
    return { ok: false, code: "NFC_UID_MISSING" };
  }

  const trimmed = rawUid.trim();
  if (!trimmed) {
    return { ok: false, code: "NFC_UID_MISSING" };
  }

  let normalized;
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
    if (parts.some((part) => !HEX_BYTE_PATTERN.test(part))) {
      return { ok: false, code: "NFC_UID_INVALID" };
    }
    normalized = parts.join("").toUpperCase();
  } else {
    if (!TAG_UID_PATTERN.test(trimmed)) {
      return { ok: false, code: "NFC_UID_INVALID" };
    }
    normalized = trimmed.toUpperCase();
  }

  if (!TAG_UID_PATTERN.test(normalized)) {
    return { ok: false, code: "NFC_UID_INVALID" };
  }

  return { ok: true, uid: normalized };
}
