export const MAX_LOCATION_AGE_MS = 10_000;
export const MAX_FUTURE_SKEW_MS = 5_000;
// 定位燈號：誤差 5 公尺內綠燈、10 公尺內黃燈，再大或還沒定到位就是紅燈
export const GOOD_ACCURACY_M = 5;
export const FAIR_ACCURACY_M = 10;
// 誤差超過這個值的紀錄照常保存，但不拿來算距離（要與 backend/round_analysis.py 一致）
export const MAX_DISTANCE_ACCURACY_M = 15;

/**
 * @param {number} meters 定位誤差
 * @returns {{ light: "green" | "yellow" | "red", label: string, text: string }}
 */
export function describeFix(meters) {
  const value = `目前誤差 ±${formatAccuracyMeters(meters)} 公尺`;
  if (meters <= GOOD_ACCURACY_M) {
    return { light: "green", label: "定位良好", text: `${value}，可以記桿` };
  }
  if (meters <= FAIR_ACCURACY_M) {
    return { light: "yellow", label: "定位普通", text: `${value}，能記桿，距離會比較不準` };
  }
  if (meters <= MAX_DISTANCE_ACCURACY_M) {
    return { light: "red", label: "定位不準", text: `${value}，建議等一下再記` };
  }
  return { light: "red", label: "定位不準", text: `${value}，照樣能記桿，但這一筆不算距離` };
}

/**
 * 驗證定位資料是否完整且在新鮮度視窗內，絕不採用過舊位置冒充當下位置。
 * 提示狀態框與刷卡存檔共用同一個新鮮度判斷。
 *
 * @param {any} position
 * @param {number} nowMs
 * @param {number} [maxAgeMs]
 */
export function validatePositionSnapshot(
  position,
  nowMs,
  maxAgeMs = MAX_LOCATION_AGE_MS,
) {
  if (!position || typeof position !== "object" || !position.coords) {
    return { ok: false, status: "unavailable" };
  }

  const { latitude, longitude, accuracy } = position.coords;
  const timestamp = position.timestamp;

  if (
    typeof latitude !== "number" ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== "number" ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180 ||
    typeof accuracy !== "number" ||
    !Number.isFinite(accuracy) ||
    accuracy < 0
  ) {
    return { ok: false, status: "unavailable" };
  }

  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
    return { ok: false, status: "stale" };
  }

  const ageMs = nowMs - timestamp;
  if (ageMs > maxAgeMs || ageMs < -MAX_FUTURE_SKEW_MS) {
    return { ok: false, status: "stale" };
  }

  return {
    ok: true,
    status: "ok",
    lat: latitude,
    lon: longitude,
    accuracy_m: Math.round(accuracy * 10) / 10,
    fix_timestamp_ms: timestamp,
  };
}

/**
 * @param {any} error
 * @returns {"permission_denied" | "timeout" | "unavailable"}
 */
function mapGeolocationError(error) {
  const code = typeof error === "object" && error !== null && "code" in error
    ? Number(error.code)
    : 0;
  if (code === 1) {
    return "permission_denied";
  }
  if (code === 3) {
    return "timeout";
  }
  return "unavailable";
}

/**
 * 背景追蹤當下定位：
 * - 提示狀態框與刷卡存檔共用同一個 validatePositionSnapshot 新鮮度判斷。
 * - 位置滿 10 秒自動更新提示，停止感應時清除計時器。
 * - 刷卡時僅同步讀取手上已有的新鮮定位，絕不等待新定位請求。
 */
export class LocationTracker {
  /**
   * @param {{
   *   geolocation?: Geolocation | null,
   *   now?: () => number,
   *   maxAgeMs?: number,
   *   setTimer?: (fn: () => void, ms: number) => any,
   *   clearTimer?: (handle: any) => void,
   *   onStatusChange?: (notice: import("./location.mjs").LocationNotice) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.geolocation = options.geolocation ?? null;
    this.now = options.now ?? (() => Date.now());
    this.maxAgeMs = options.maxAgeMs ?? MAX_LOCATION_AGE_MS;
    this.setTimer = options.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => globalThis.clearTimeout(handle));
    this.onStatusChange = options.onStatusChange ?? null;
    this.watchId = null;
    this.lastPosition = null;
    this.lastErrorStatus = null;
    this._expiryTimer = null;
    this._running = false;
  }

  start() {
    this.stop();
    this._running = true;

    if (!this.geolocation) {
      this.lastErrorStatus = "unsupported";
      this._emit({
        kind: "warning",
        text: "這個瀏覽器不支援定位，記桿時仍會存檔並標記為「無定位」。",
      });
      return;
    }

    this._emit({
      kind: "waiting",
      text: "正在背景取得定位… 尚未定位時記桿仍會立刻存檔並標記為「無定位」。",
    });

    try {
      this.watchId = this.geolocation.watchPosition(
        (position) => {
          if (!this._running) {
            return;
          }
          this.lastPosition = position;
          this.lastErrorStatus = null;
          this.refreshNotice();
        },
        (error) => {
          if (!this._running) {
            return;
          }
          const status = mapGeolocationError(error);
          this.lastErrorStatus = status;
          if (status === "permission_denied") {
            this.lastPosition = null;
          }
          // 錯誤處理改走同一個 refreshNotice()，確保 10 秒內仍有效的舊位置提示與實際存檔一致
          this.refreshNotice();
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
        },
      );
    } catch {
      this.lastErrorStatus = "unavailable";
      this._emit({
        kind: "warning",
        text: "無法啟動定位，記桿時仍會立刻存檔並標記為「無定位」。",
      });
    }
  }

  stop() {
    this._running = false;
    this._clearExpiryTimer();
    if (this.watchId !== null && this.geolocation) {
      try {
        this.geolocation.clearWatch(this.watchId);
      } catch {
        // Ignore clearWatch errors on teardown.
      }
    }
    this.watchId = null;
    this.lastPosition = null;
    this.lastErrorStatus = null;
  }

  /**
   * 依與 getCurrentSnapshot() 完全相同的規則刷新定位狀態提示，並排程 10 秒到期通知。
   */
  refreshNotice() {
    if (!this._running) {
      return;
    }
    this._clearExpiryTimer();

    const snapshot = this.getCurrentSnapshot();
    if (snapshot.location_status === "ok" && snapshot.accuracy_m !== null && this.lastPosition) {
      this._emit({ kind: "ready", ...describeFix(snapshot.accuracy_m) });
      const ageMs = this.now() - this.lastPosition.timestamp;
      const delayMs = Math.max(1, this.maxAgeMs - ageMs + 1);
      this._expiryTimer = this.setTimer(() => {
        this._expiryTimer = null;
        this.refreshNotice();
      }, delayMs);
      return;
    }

    if (snapshot.location_status === "stale") {
      this._emit({
        kind: "warning",
        text: "定位已超過 10 秒未更新，目前記桿將記為「無定位」。",
      });
      return;
    }

    if (snapshot.location_status === "permission_denied") {
      this._emit({
        kind: "warning",
        text: "未開啟定位權限，記桿時仍會立刻存檔並標記為「無定位」。若要記錄位置，請在網址列左側允許定位。",
      });
      return;
    }

    this._emit({
      kind: "waiting",
      text: "目前定位訊號不足，記桿仍會立刻存檔並標記為「無定位」。",
    });
  }

  /**
   * 同步讀取當下刷卡瞬間手上已有的新鮮定位；
   * 絕不發起等待中的定位請求，也絕不拿過舊位置冒充。
   *
   * @returns {{
   *   lat: number | null,
   *   lon: number | null,
   *   accuracy_m: number | null,
   *   location_status: "ok" | "permission_denied" | "timeout" | "stale" | "unsupported" | "unavailable"
   * }}
   */
  getCurrentSnapshot() {
    if (!this.geolocation) {
      return {
        lat: null,
        lon: null,
        accuracy_m: null,
        location_status: "unsupported",
      };
    }

    if (this.lastErrorStatus === "permission_denied") {
      return {
        lat: null,
        lon: null,
        accuracy_m: null,
        location_status: "permission_denied",
      };
    }

    if (this.lastPosition) {
      const checked = validatePositionSnapshot(
        this.lastPosition,
        this.now(),
        this.maxAgeMs,
      );
      if (checked.ok) {
        return {
          lat: checked.lat,
          lon: checked.lon,
          accuracy_m: checked.accuracy_m,
          location_status: "ok",
        };
      }
      return {
        lat: null,
        lon: null,
        accuracy_m: null,
        location_status: checked.status === "stale" ? "stale" : "unavailable",
      };
    }

    if (this.lastErrorStatus === "timeout") {
      return {
        lat: null,
        lon: null,
        accuracy_m: null,
        location_status: "timeout",
      };
    }

    return {
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
    };
  }

  _clearExpiryTimer() {
    if (this._expiryTimer !== null) {
      try {
        this.clearTimer(this._expiryTimer);
      } catch {
        // Ignore timer cleanup errors.
      }
      this._expiryTimer = null;
    }
  }

  /**
   * 沒有可用定位時一律紅燈。
   *
   * @param {{ kind: "ready" | "waiting" | "warning", text: string, light?: "green" | "yellow" | "red", label?: string }} notice
   */
  _emit(notice) {
    if (this.onStatusChange) {
      this.onStatusChange({
        light: "red",
        label: notice.kind === "waiting" ? "定位中" : "沒有定位",
        ...notice,
      });
    }
  }
}

/**
 * @param {number} meters
 * @returns {string}
 */
export function formatAccuracyMeters(meters) {
  if (!Number.isFinite(meters)) {
    return "-";
  }
  // 進位而不是四捨五入：10.4 不能顯示成 10，否則數字和燈號對不起來
  if (meters >= 10) {
    return String(Math.ceil(meters));
  }
  return String(Math.round(meters * 10) / 10);
}
