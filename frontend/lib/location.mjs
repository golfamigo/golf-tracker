export const MAX_LOCATION_AGE_MS = 10_000;
export const MAX_FUTURE_SKEW_MS = 5_000;

/**
 * 驗證定位資料是否完整且在新鮮度視窗內，絕不採用過舊位置冒充當下位置。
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
 * 背景追蹤當下定位，刷卡時僅同步讀取手上已有的新鮮定位；
 * 沒有新鮮定位就立刻回傳無定位，絕不等待新的定位請求，也不拿過舊位置冒充。
 */
export class LocationTracker {
  /**
   * @param {{
   *   geolocation?: Geolocation | null,
   *   now?: () => number,
   *   maxAgeMs?: number,
   *   onStatusChange?: (notice: { kind: "ready" | "waiting" | "warning", text: string }) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.geolocation = options.geolocation ?? null;
    this.now = options.now ?? (() => Date.now());
    this.maxAgeMs = options.maxAgeMs ?? MAX_LOCATION_AGE_MS;
    this.onStatusChange = options.onStatusChange ?? null;
    this.watchId = null;
    this.lastPosition = null;
    this.lastErrorStatus = null;
  }

  start() {
    this.stop();
    if (!this.geolocation) {
      this.lastErrorStatus = "unsupported";
      this._emit({
        kind: "warning",
        text: "這個瀏覽器不支援定位，刷標籤時仍會存檔並標記為「無定位」。",
      });
      return;
    }

    this._emit({
      kind: "waiting",
      text: "正在背景取得定位… 尚未定位時刷標籤仍會立刻存檔並標記為「無定位」。",
    });

    try {
      this.watchId = this.geolocation.watchPosition(
        (position) => {
          this.lastPosition = position;
          this.lastErrorStatus = null;
          const validated = validatePositionSnapshot(
            position,
            this.now(),
            this.maxAgeMs,
          );
          if (validated.ok) {
            this._emit({
              kind: "ready",
              text: `定位已就緒（目前誤差 ±${formatAccuracyMeters(validated.accuracy_m)} 公尺）`,
            });
          }
        },
        (error) => {
          const status = mapGeolocationError(error);
          this.lastErrorStatus = status;
          if (status === "permission_denied") {
            this.lastPosition = null;
            this._emit({
              kind: "warning",
              text: "未開啟定位權限，刷標籤時仍會立刻存檔並標記為「無定位」。若要記錄位置，請在網址列左側允許定位。",
            });
          } else {
            this._emit({
              kind: "waiting",
              text: "目前定位訊號不足，刷標籤仍會立刻存檔並標記為「無定位」。",
            });
          }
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
        text: "無法啟動定位，刷標籤時仍會立刻存檔並標記為「無定位」。",
      });
    }
  }

  stop() {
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

  /** @param {{ kind: "ready" | "waiting" | "warning", text: string }} notice */
  _emit(notice) {
    if (this.onStatusChange) {
      this.onStatusChange(notice);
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
  if (meters >= 10) {
    return String(Math.round(meters));
  }
  return String(Math.round(meters * 10) / 10);
}
