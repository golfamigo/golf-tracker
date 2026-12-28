export interface MapPoint {
  x: number;
  y: number;
}

export function roundedPath(points: MapPoint[], options?: { closed?: boolean; radius?: number }): string;

export interface DistanceLabel {
  key: number;
  order: number;
  yards: number;
  text: string;
  cx: number;
  cy: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function placeDistanceLabels(
  shots: unknown[],
  format: (yards: number) => string,
  bounds: { width: number; height: number },
): DistanceLabel[];
