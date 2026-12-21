import type { EventAdjustmentPostResult } from "./map-client.mjs";
import type { MapAdjustmentPayload } from "./map-demo-data.mjs";
import type { MapEventItem } from "./map-geometry.mjs";

export type AdjustmentSubmitResult =
  | { kind: "ok"; event: MapEventItem; superseded: false }
  | { kind: "superseded" }
  | { kind: "unauthenticated"; message: string; rolledBackEvent: MapEventItem }
  | {
      kind: "error";
      message: string;
      rolledBackEvent: MapEventItem;
      retryRequest: { eventId: number; payload: MapAdjustmentPayload } | null;
    };

export interface MapAdjustmentManager {
  seedConfirmedEvents(events: readonly MapEventItem[]): void;
  getLastConfirmed(eventId: number): MapEventItem | null;
  submit(params: {
    event: MapEventItem;
    payload: MapAdjustmentPayload;
    onOptimistic?: (updated: MapEventItem) => void;
  }): Promise<AdjustmentSubmitResult>;
  abortAll(): void;
}

export declare function createMapAdjustmentManager(options?: {
  isDemoMode?: boolean;
  postAdjustment?: (params: {
    eventId: number;
    payload: MapAdjustmentPayload;
    controller: AbortController;
  }) => Promise<EventAdjustmentPostResult>;
}): MapAdjustmentManager;
