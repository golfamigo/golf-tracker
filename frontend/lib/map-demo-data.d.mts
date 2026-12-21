import type { MapDayDetail, MapDaySummary, MapEventItem } from "./map-geometry.mjs";

export type MapAdjustmentPayload =
  | { action: "move"; lat: number; lon: number }
  | { action: "reset" | "hide" | "show" };

export declare const DEMO_COURSE_LABEL: string;

export declare function buildDaySummary(
  date: string,
  timedEvents: readonly MapEventItem[],
  unknownTimeEvents: readonly MapEventItem[],
): MapDaySummary;

export declare function createDemoMapStore(): {
  days: MapDaySummary[];
  detailsByDate: Record<string, MapDayDetail>;
};

export declare function applyInMemoryAdjustment(
  event: MapEventItem,
  payload: MapAdjustmentPayload,
): MapEventItem;
