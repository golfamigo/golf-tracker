export interface MapEventItem {
  id: number;
  device_id: string;
  source: "phone" | "hardware";
  boot_id: number;
  seq: number;
  received_at: string;
  utc_time: string | null;
  tag_uid: string;
  tag_name: string | null;
  tag_kind: "club" | "penalty" | null;
  club_category: "wood" | "hybrid" | "iron" | "wedge" | "putter" | null;
  tag_disabled: boolean | null;
  original_lat: number | null;
  original_lon: number | null;
  current_lat: number | null;
  current_lon: number | null;
  has_location: boolean;
  is_moved: boolean;
  is_hidden: boolean;
  accuracy_m: number | null;
  hdop: number | null;
  position_updated_at: string | null;
  visibility_updated_at: string | null;
}

export interface MapDaySummary {
  date: string;
  total_events: number;
  plottable_events: number;
  hidden_events: number;
  no_location_events: number;
  unknown_time_events: number;
}

export interface MapSegment {
  from_event_id: number;
  to_event_id: number;
  distance_yards: number;
  distance_m: number;
  from_lat?: number;
  from_lon?: number;
  to_lat?: number;
  to_lon?: number;
  mid_lat?: number;
  mid_lon?: number;
}

export interface MapDayDetail {
  date: string;
  timezone: "Asia/Taipei";
  events: MapEventItem[];
  unknown_time_events: MapEventItem[];
  segments: MapSegment[];
}

export type PreviewCoordsMap = Record<number, { lat: number; lon: number }>;

export declare const TAIPEI_TIMEZONE: string;
export declare const EARTH_RADIUS_M: number;
export declare const METERS_PER_YARD: number;

export declare function sphericalDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number;

export declare function metersToDisplayYards(meters: number): number;

export declare function sphericalDistanceYards(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number;

export declare function getTaipeiDateString(isoUtc: string): string;
export declare function formatTaipeiTime(isoUtc?: string | null): string;

export declare function compareTimedEvents(
  a: Pick<MapEventItem, "id" | "utc_time">,
  b: Pick<MapEventItem, "id" | "utc_time">,
): number;

export declare function getEffectiveCoords(
  ev: Pick<MapEventItem, "id" | "has_location" | "current_lat" | "current_lon">,
  previewCoordsById?: PreviewCoordsMap | null,
): { lat: number; lon: number } | null;

export declare function getVisiblePlottableEvents(
  events: readonly MapEventItem[],
  previewCoordsById?: PreviewCoordsMap | null,
): MapEventItem[];

export declare function computeMapSegments(
  events: readonly MapEventItem[],
  previewCoordsById?: PreviewCoordsMap | null,
): MapSegment[];

export declare function computeAdjacentSegments(
  events: readonly MapEventItem[],
  targetEventId: number,
  previewCoordsById?: PreviewCoordsMap | null,
): {
  prevSegment: MapSegment | null;
  nextSegment: MapSegment | null;
  segments: MapSegment[];
};

export declare function findNearbyVisibleEvents(
  events: readonly MapEventItem[],
  targetEventId: number,
  radiusMeters?: number,
  previewCoordsById?: PreviewCoordsMap | null,
): MapEventItem[];

export declare function getMapEventLabel(
  ev: Pick<MapEventItem, "tag_name" | "tag_kind">,
): string;
