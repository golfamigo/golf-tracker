export declare const MAX_LOCATION_AGE_MS: number;
export declare const MAX_FUTURE_SKEW_MS: number;
export declare const GOOD_ACCURACY_M: number;
export declare const FAIR_ACCURACY_M: number;
export declare const MAX_DISTANCE_ACCURACY_M: number;

export type GpsLightColor = "green" | "yellow" | "red";

export declare function describeFix(meters: number): { light: GpsLightColor; label: string; text: string };

export type LocationStatus =
  | "ok"
  | "permission_denied"
  | "timeout"
  | "stale"
  | "unsupported"
  | "unavailable";

export interface LocationNotice {
  kind: "ready" | "waiting" | "warning";
  light: GpsLightColor;
  label: string;
  text: string;
}

export interface LocationSnapshot {
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  location_status: LocationStatus;
}

export type ValidatedPosition =
  | {
      ok: true;
      status: "ok";
      lat: number;
      lon: number;
      accuracy_m: number;
      fix_timestamp_ms: number;
    }
  | {
      ok: false;
      status: "stale" | "unavailable";
    };

export declare function validatePositionSnapshot(
  position: unknown,
  nowMs: number,
  maxAgeMs?: number,
): ValidatedPosition;

export declare class LocationTracker {
  constructor(options?: {
    geolocation?: Geolocation | null;
    now?: () => number;
    maxAgeMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    onStatusChange?: (notice: LocationNotice) => void;
  });
  start(): void;
  stop(): void;
  refreshNotice(): void;
  getCurrentSnapshot(): LocationSnapshot;
}

export declare function formatAccuracyMeters(meters: number): string;
