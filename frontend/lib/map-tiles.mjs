/**
 * 第 4 步衛星地圖空照圖來源集中設定。
 *
 * 預設啟用內政部國土測繪中心（NLSC）免申請 WMTS 正射影像圖層 PHOTO2（最大層級 19）。
 * Esri World Imagery 僅保留為備用設定且預設停用（畫面不提供切換），待日後確認官方授權條款與存取金鑰規範後再啟用。
 * 所有圖磚均直接向圖資來源請求，Service Worker 嚴禁快取空照圖。
 */

export const DEFAULT_TILE_SOURCE_ID = "nlsc_photo2";
export const ROUTE_SOURCE_ID = "golf-route-source";
export const ROUTE_CASING_LAYER_ID = "golf-route-casing";
export const ROUTE_LINE_LAYER_ID = "golf-route-line";

export const MAP_TILE_SOURCES = Object.freeze([
  Object.freeze({
    id: "nlsc_photo2",
    name: "內政部國土測繪中心 正射影像 (PHOTO2)",
    shortName: "國土測繪 PHOTO2",
    tileUrl:
      "https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}",
    attribution: "圖資來源：內政部國土測繪中心（正射影像圖 PHOTO2）",
    maxZoom: 19,
    minZoom: 6,
    tileSize: 256,
    isBackup: false,
    enabled: true,
  }),
  Object.freeze({
    id: "esri_imagery",
    name: "Esri World Imagery（備用，預設停用）",
    shortName: "Esri 備用",
    tileUrl:
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution:
      "圖資來源：Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    maxZoom: 19,
    minZoom: 1,
    tileSize: 256,
    isBackup: true,
    enabled: false,
  }),
]);

export const AERIAL_TILE_HOSTS = Object.freeze([
  "wmts.nlsc.gov.tw",
  "server.arcgisonline.com",
  "services.arcgisonline.com",
]);

/**
 * 取得目前已啟用之空照圖來源清單（預設僅含國土測繪 PHOTO2）。
 */
export function getEnabledMapTileSources() {
  return MAP_TILE_SOURCES.filter((item) => item.enabled);
}

/**
 * 依 ID 取得空照圖來源設定；未知或停用 ID 時回傳預設國土測繪 PHOTO2。
 *
 * @param {string | null | undefined} sourceId
 */
export function getMapTileSource(sourceId) {
  const found = MAP_TILE_SOURCES.find(
    (item) => item.id === sourceId && item.enabled,
  );
  return found ?? MAP_TILE_SOURCES[0];
}

/**
 * 取得下一個已啟用之備用圖資來源；若無其他啟用來源則回傳 null。
 *
 * @param {string | null | undefined} currentId
 */
export function getAlternateTileSource(currentId) {
  const current = getMapTileSource(currentId);
  return (
    MAP_TILE_SOURCES.find((item) => item.enabled && item.id !== current.id) ??
    null
  );
}

/**
 * 判斷網址是否屬於空照圖圖磚來源（供 Service Worker 排除快取防呆使用）。
 *
 * @param {string} requestUrl
 * @returns {boolean}
 */
export function isAerialTileUrl(requestUrl) {
  try {
    const parsed = new URL(requestUrl);
    if (AERIAL_TILE_HOSTS.includes(parsed.hostname.toLowerCase())) {
      return true;
    }
    if (
      parsed.pathname.includes("/wmts/") ||
      parsed.pathname.includes("/MapServer/tile/")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * 產生 MapLibre GL JS 專用的點陣空照圖與路線圖層樣式物件。
 * 將 golf-route-source 與折線圖層直接內建於初始 style，
 * 確保即使空照圖磚載入緩慢、逾時或失敗，點位連線依然立即繪製與更新，不等待圖磚完成。
 *
 * @param {{
 *   tileUrl: string,
 *   attribution: string,
 *   maxZoom: number,
 *   minZoom?: number,
 *   tileSize?: number,
 * }} source
 * @param {any} [initialRouteData]
 */
export function buildRasterMapStyle(source, initialRouteData = null) {
  const routeData = initialRouteData ?? {
    type: "FeatureCollection",
    features: [],
  };
  return {
    version: 8,
    sources: {
      aerial: {
        type: "raster",
        tiles: [source.tileUrl],
        tileSize: source.tileSize ?? 256,
        minzoom: source.minZoom ?? 0,
        maxzoom: source.maxZoom,
        attribution: source.attribution,
      },
      [ROUTE_SOURCE_ID]: {
        type: "geojson",
        data: routeData,
      },
    },
    layers: [
      {
        id: "aerial-background",
        type: "background",
        paint: {
          "background-color": "#0c1f17",
        },
      },
      {
        id: "aerial-layer",
        type: "raster",
        source: "aerial",
        minzoom: 0,
        maxzoom: 22,
      },
      {
        id: ROUTE_CASING_LAYER_ID,
        type: "line",
        source: ROUTE_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
        },
        paint: {
          "line-color": "#022c22",
          "line-width": 6,
          "line-opacity": 0.9,
        },
      },
      {
        id: ROUTE_LINE_LAYER_ID,
        type: "line",
        source: ROUTE_SOURCE_ID,
        layout: {
          "line-join": "round",
          "line-cap": "round",
        },
        paint: {
          "line-color": "#facc15",
          "line-width": 3,
          "line-opacity": 0.95,
        },
      },
    ],
  };
}
