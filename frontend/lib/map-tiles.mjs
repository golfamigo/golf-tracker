/**
 * 第 4 步衛星地圖空照圖來源集中設定。
 *
 * 預設使用內政部國土測繪中心（NLSC）免申請 WMTS 正射影像圖層 PHOTO2（最大層級 19）；
 * 備用圖資為 Esri World Imagery（無須帳號或金鑰）。
 * 所有圖磚均直接向圖資來源請求，Service Worker 嚴禁快取空照圖。
 */

export const DEFAULT_TILE_SOURCE_ID = "nlsc_photo2";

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
  }),
  Object.freeze({
    id: "esri_imagery",
    name: "Esri World Imagery（備用）",
    shortName: "Esri 備用",
    tileUrl:
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution:
      "圖資來源：Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    maxZoom: 19,
    minZoom: 1,
    tileSize: 256,
    isBackup: true,
  }),
]);

export const AERIAL_TILE_HOSTS = Object.freeze([
  "wmts.nlsc.gov.tw",
  "server.arcgisonline.com",
  "services.arcgisonline.com",
]);

/**
 * 依 ID 取得空照圖來源設定；未知 ID 時回傳預設國土測繪 PHOTO2。
 *
 * @param {string | null | undefined} sourceId
 */
export function getMapTileSource(sourceId) {
  const found = MAP_TILE_SOURCES.find((item) => item.id === sourceId);
  return found ?? MAP_TILE_SOURCES[0];
}

/**
 * 取得下一個備用圖資來源（供切換或錯誤提示使用）。
 *
 * @param {string | null | undefined} currentId
 */
export function getAlternateTileSource(currentId) {
  const current = getMapTileSource(currentId);
  return MAP_TILE_SOURCES.find((item) => item.id !== current.id) ?? current;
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
 * 產生 MapLibre GL JS 專用的點陣空照圖樣式物件。
 * source.maxzoom 設為圖資官方最大層級（19），layer.maxzoom 設為 22，
 * 讓近距離推桿可放大至 20–21 級而不發送無效的 20 級圖磚請求。
 *
 * @param {{
 *   tileUrl: string,
 *   attribution: string,
 *   maxZoom: number,
 *   minZoom?: number,
 *   tileSize?: number,
 * }} source
 */
export function buildRasterMapStyle(source) {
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
    ],
  };
}
