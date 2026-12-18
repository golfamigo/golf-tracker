export declare const TAG_UID_PATTERN: RegExp;

export type NormalizeTagUidResult =
  | { ok: true; uid: string }
  | { ok: false; code: "NFC_UID_MISSING" | "NFC_UID_INVALID" };

export declare function normalizeTagUid(rawUid: unknown): NormalizeTagUidResult;
