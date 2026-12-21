import type { MapAdjustmentPayload } from "./map-demo-data.mjs";
import type { MapDayDetail, MapDaySummary, MapEventItem } from "./map-geometry.mjs";

export declare const MAP_FETCH_TIMEOUT_MS: number;
export declare const MAP_ADJUST_TIMEOUT_MS: number;

export type MapDaysFetchResult =
  | { kind: "ok"; timezone: string; days: MapDaySummary[] }
  | { kind: "unauthenticated"; message: string }
  | { kind: "aborted"; message: string }
  | { kind: "error"; status: number; message: string };

export type MapDayDetailFetchResult =
  | { kind: "ok"; detail: MapDayDetail }
  | { kind: "unauthenticated"; message: string }
  | { kind: "aborted"; message: string }
  | { kind: "error"; status: number; message: string };

export type EventAdjustmentPostResult =
  | { kind: "ok"; event: MapEventItem; adjustment_id: number | null; changed: boolean }
  | { kind: "unauthenticated"; status: 401; message: string }
  | { kind: "aborted"; status: 0; message: string }
  | { kind: "error"; status: number; message: string };

export declare function fetchMapDays(params?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<MapDaysFetchResult>;

export declare function fetchMapDayDetail(params: {
  date: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<MapDayDetailFetchResult>;

export declare function postEventAdjustment(params: {
  eventId: number;
  payload: MapAdjustmentPayload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<EventAdjustmentPostResult>;
