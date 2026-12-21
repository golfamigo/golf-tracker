export interface MapTileSource {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly tileUrl: string;
  readonly attribution: string;
  readonly maxZoom: number;
  readonly minZoom: number;
  readonly tileSize: number;
  readonly isBackup: boolean;
  readonly enabled: boolean;
}

export declare const DEFAULT_TILE_SOURCE_ID: string;
export declare const ROUTE_SOURCE_ID: string;
export declare const ROUTE_CASING_LAYER_ID: string;
export declare const ROUTE_LINE_LAYER_ID: string;
export declare const MAP_TILE_SOURCES: readonly MapTileSource[];
export declare const AERIAL_TILE_HOSTS: readonly string[];

export declare function getEnabledMapTileSources(): MapTileSource[];

export declare function getMapTileSource(
  sourceId?: string | null,
): MapTileSource;

export declare function getAlternateTileSource(
  currentId?: string | null,
): MapTileSource | null;

export declare function isAerialTileUrl(requestUrl: string): boolean;

export declare function buildRasterMapStyle(
  source: MapTileSource,
  initialRouteData?: unknown,
): {
  version: 8;
  sources: Record<string, unknown>;
  layers: Array<Record<string, unknown>>;
};
