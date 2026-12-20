/**
 * @typedef {{ code: string, title: string, detail: string }} UserFacingMessage
 */

/** @type {Record<string, UserFacingMessage>} */
const ERROR_MESSAGES = {
  NFC_INSECURE_CONTEXT: {
    code: "NFC_INSECURE_CONTEXT",
    title: "請改用 HTTPS 網址開啟",
    detail:
      "目前不是安全的 HTTPS 連線，瀏覽器會封鎖 NFC 功能。請改用 https://golf.fatelie.com 重新開啟本頁。",
  },
  NFC_UNSUPPORTED: {
    code: "NFC_UNSUPPORTED",
    title: "這台裝置或瀏覽器不支援網頁 NFC",
    detail:
      "網頁刷 NFC 目前只支援 Android 手機上的 Chrome 瀏覽器（不支援 iPhone、電腦或其他瀏覽器）。請改用 Android Chrome 開啟本頁。",
  },
  NFC_DISABLED: {
    code: "NFC_DISABLED",
    title: "手機 NFC 可能沒有開啟",
    detail:
      "無法啟動 NFC 感應。請先到手機「設定 → 已連接的裝置（或連線與共享）→ NFC」將 NFC 開啟，再回到這裡按「開始刷標籤」。",
  },
  NFC_PERMISSION_DENIED: {
    code: "NFC_PERMISSION_DENIED",
    title: "尚未允許 NFC 權限",
    detail:
      "您拒絕了 NFC 使用權限，所以無法感應標籤。請點網址列左側的設定圖示，將本網站的 NFC 權限改為「允許」，重新整理網頁後再按「開始刷標籤」。",
  },
  NFC_READ_ERROR: {
    code: "NFC_READ_ERROR",
    title: "讀不到標籤內容",
    detail:
      "有感應到標籤但讀取失敗。請先把標籤移開一下，再平貼到手機背面的 NFC 感應區停留約 1 秒不要晃動。",
  },
  NFC_UID_MISSING: {
    code: "NFC_UID_MISSING",
    title: "讀不到標籤編號（UID）",
    detail:
      "標籤有反應，但手機沒有拿到標籤編號。請移開再平貼一次；若反覆出現，請換一張支援標準 NFC 唯一碼（如 NTAG213/215/216）的標籤試試。",
  },
  NFC_UID_INVALID: {
    code: "NFC_UID_INVALID",
    title: "標籤編號格式無法辨識",
    detail:
      "讀到的標籤編號不是標準十六進位格式，這筆沒有寫入。請移開標籤再平貼一次重試。",
  },
  NFC_START_FAILED: {
    code: "NFC_START_FAILED",
    title: "啟動 NFC 感應失敗",
    detail:
      "瀏覽器暫時無法啟動 NFC。請確認手機已開啟 NFC、沒有其他程式正在占用 NFC，再按一次「開始刷標籤」。",
  },
  STORAGE_UPGRADE_BLOCKED: {
    code: "STORAGE_UPGRADE_BLOCKED",
    title: "請先關閉其他舊的高爾夫分頁",
    detail:
      "有其他分頁正在使用舊版資料，本頁暫時無法升級本機儲存。請關閉其他 golf.fatelie.com 分頁後重新整理本頁，原本的紀錄不會遺失。",
  },
  STORAGE_UNAVAILABLE: {
    code: "STORAGE_UNAVAILABLE",
    title: "無法使用手機瀏覽器儲存空間",
    detail:
      "這個瀏覽器目前不允許寫入本機紀錄（常見於無痕模式或封鎖網站資料）。請改用一般視窗開啟 Chrome，並確認未封鎖網站儲存權限。",
  },
  STORAGE_QUOTA_EXCEEDED: {
    code: "STORAGE_QUOTA_EXCEEDED",
    title: "手機儲存空間不足，這筆沒有存下來",
    detail:
      "瀏覽器儲存空間已滿，這筆刷卡沒有寫入成功。請先清理手機空間後，再重新刷一次標籤。",
  },
  STORAGE_FAILED: {
    code: "STORAGE_FAILED",
    title: "紀錄儲存失敗，這筆沒有存下來",
    detail:
      "寫入手機瀏覽器時發生錯誤，這筆刷卡沒有記下來。請確認手機還有空間且未開啟無痕模式，稍後再刷一次標籤。",
  },
  STORAGE_LOAD_FAILED: {
    code: "STORAGE_LOAD_FAILED",
    title: "讀取既有紀錄失敗",
    detail:
      "無法從手機瀏覽器載入先前紀錄。請確認沒有開啟無痕模式或封鎖網站資料，重新整理網頁後再試一次。",
  },
};

/**
 * @param {string} code
 * @returns {UserFacingMessage}
 */
export function getErrorMessage(code) {
  return ERROR_MESSAGES[code] ?? ERROR_MESSAGES.NFC_START_FAILED;
}

/**
 * @param {unknown} error
 * @returns {UserFacingMessage}
 */
export function classifyNfcStartError(error) {
  const name = typeof error === "object" && error !== null && "name" in error
    ? String(error.name)
    : "";
  const message = typeof error === "object" && error !== null && "message" in error
    ? String(error.message).toLowerCase()
    : "";

  if (name === "NotAllowedError" || name === "SecurityError") {
    return ERROR_MESSAGES.NFC_PERMISSION_DENIED;
  }

  if (
    name === "NotSupportedError" ||
    name === "NotReadableError" ||
    message.includes("disabled") ||
    message.includes("turned off") ||
    message.includes("nfc adapter")
  ) {
    return ERROR_MESSAGES.NFC_DISABLED;
  }

  return ERROR_MESSAGES.NFC_START_FAILED;
}

/**
 * @param {unknown} error
 * @returns {UserFacingMessage}
 */
export function classifyStorageError(error) {
  const name = typeof error === "object" && error !== null && "name" in error
    ? String(error.name)
    : "";
  const code = typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
  const message = typeof error === "object" && error !== null && "message" in error
    ? String(error.message).toLowerCase()
    : "";

  if (name === "UpgradeBlockedError" || code === "STORAGE_UPGRADE_BLOCKED") {
    return ERROR_MESSAGES.STORAGE_UPGRADE_BLOCKED;
  }

  if (name === "QuotaExceededError" || message.includes("quota")) {
    return ERROR_MESSAGES.STORAGE_QUOTA_EXCEEDED;
  }

  if (name === "SecurityError" || message.includes("indexeddb unavailable")) {
    return ERROR_MESSAGES.STORAGE_UNAVAILABLE;
  }

  return ERROR_MESSAGES.STORAGE_FAILED;
}

/**
 * @param {string} status
 * @returns {string}
 */
export function describeLocationStatus(status) {
  switch (status) {
    case "permission_denied":
      return "未授權定位";
    case "timeout":
      return "定位逾時";
    case "stale":
      return "位置過舊未採用";
    case "unsupported":
      return "瀏覽器不支援定位";
    case "unavailable":
      return "尚未取得定位";
    default:
      return "無定位";
  }
}
