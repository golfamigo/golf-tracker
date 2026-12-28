"use client";

import { useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  computeMapSegments,
  getEffectiveCoords,
  getMapEventLabel,
  type MapEventItem,
  type PreviewCoordsMap,
} from "../lib/map-geometry.mjs";
import { formatDistance, type DistanceUnit } from "../lib/units.mjs";
import {
  buildRasterMapStyle,
  ROUTE_CASING_LAYER_ID,
  ROUTE_LINE_LAYER_ID,
  ROUTE_SOURCE_ID,
  type MapTileSource,
} from "../lib/map-tiles.mjs";
import { useLang } from "./useLang";

type Translate = ReturnType<typeof useLang>["t"];

export interface FocusRequest {
  eventId: number;
  nonce: number;
}

export type TileLoadState = "loading" | "ok" | "slow" | "error";

interface MapCanvasProps {
  distanceUnit: DistanceUnit;
  tileSource: MapTileSource;
  tileReloadNonce: number;
  dayKey: string;
  visibleEvents: MapEventItem[];
  selectedEventId: number | null;
  previewCoordsById: PreviewCoordsMap;
  focusRequest: FocusRequest | null;
  onSelectEvent: (eventId: number) => void;
  onDragPreview: (eventId: number, lat: number, lon: number) => void;
  onDragCommit: (eventId: number, lat: number, lon: number) => void;
  onDragCancel: (eventId: number) => void;
  onTileLoadState: (state: TileLoadState) => void;
}

const DEFAULT_CENTER: [number, number] = [121.15704, 24.8825];
const DEFAULT_ZOOM = 16.5;
const TILE_LOAD_TIMEOUT_MS = 5000;

function buildRouteGeoJson(
  visibleEvents: MapEventItem[],
  previewCoordsById: PreviewCoordsMap,
) {
  const coordinates: Array<[number, number]> = [];
  for (const ev of visibleEvents) {
    const coords = getEffectiveCoords(ev, previewCoordsById);
    if (coords) {
      coordinates.push([coords.lon, coords.lat]);
    }
  }
  return {
    type: "FeatureCollection" as const,
    features:
      coordinates.length >= 2
        ? [
            {
              type: "Feature" as const,
              properties: {},
              geometry: {
                type: "LineString" as const,
                coordinates,
              },
            },
          ]
        : [],
  };
}

function createShotMarkerElement(
  ev: MapEventItem,
  orderIndex: number,
  isSelected: boolean,
  t: Translate,
): { wrapper: HTMLDivElement; button: HTMLButtonElement } {
  // 外層交由 MapLibre 管理 position: absolute 與 transform: translate(...)，絕不攔截 touchstart 冒泡
  const wrapper = document.createElement("div");
  wrapper.style.touchAction = "none";
  wrapper.style.userSelect = "none";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.eventId = String(ev.id);
  btn.dataset.markerKind = ev.tag_kind === "penalty" ? "penalty" : "shot";
  const label = getMapEventLabel(ev);
  btn.setAttribute(
    "aria-label",
    t(ev.is_moved ? "第 {n} 點 {label}（已微調位置）" : "第 {n} 點 {label}", { n: orderIndex + 1, label: t(label) }),
  );
  btn.style.touchAction = "none";
  btn.style.userSelect = "none";
  btn.style.webkitUserSelect = "none";
  btn.style.cursor = "grab";
  btn.style.position = "relative";
  btn.style.display = "inline-flex";
  btn.style.alignItems = "center";
  btn.style.gap = "4px";
  btn.style.padding = "3px 8px 3px 4px";
  btn.style.borderRadius = "9999px";
  btn.style.fontSize = "12px";
  btn.style.fontWeight = "700";
  btn.style.lineHeight = "1.1";
  btn.style.whiteSpace = "nowrap";
  btn.style.transition = "transform 120ms ease, box-shadow 120ms ease";

  const isPenalty = ev.tag_kind === "penalty";
  const isUnbound = !ev.tag_name && !isPenalty;

  if (isPenalty) {
    btn.style.background = "#fef3c7";
    btn.style.color = "#7c2d12";
    btn.style.border = isSelected ? "2.5px solid #dc2626" : "2px solid #d97706";
  } else if (isUnbound) {
    btn.style.background = "#f1f5f9";
    btn.style.color = "#334155";
    btn.style.border = isSelected ? "2.5px solid #facc15" : "2px dashed #475569";
  } else {
    btn.style.background = isSelected ? "#064e3b" : "#ffffff";
    btn.style.color = isSelected ? "#ffffff" : "#064e3b";
    btn.style.border = isSelected ? "2.5px solid #facc15" : "2px solid #065f46";
  }

  btn.style.boxShadow = isSelected
    ? "0 0 0 3px rgba(250,204,21,0.75), 0 4px 12px rgba(0,0,0,0.45)"
    : "0 2px 6px rgba(0,0,0,0.38)";
  if (isSelected) {
    btn.style.transform = "scale(1.08)";
  }

  const badge = document.createElement("span");
  badge.style.display = "inline-flex";
  badge.style.alignItems = "center";
  badge.style.justifyContent = "center";
  badge.style.minWidth = "20px";
  badge.style.height = "20px";
  badge.style.padding = "0 4px";
  badge.style.borderRadius = "9999px";
  badge.style.fontSize = "11px";
  badge.style.fontWeight = "800";

  if (isPenalty) {
    badge.style.background = "#dc2626";
    badge.style.color = "#ffffff";
    badge.textContent = "▲";
  } else {
    badge.style.background = isSelected ? "#facc15" : "#065f46";
    badge.style.color = isSelected ? "#022c22" : "#ffffff";
    badge.textContent = String(orderIndex + 1);
  }

  const text = document.createElement("span");
  text.textContent = t(label);

  btn.appendChild(badge);
  btn.appendChild(text);

  if (ev.is_moved) {
    const movedDot = document.createElement("span");
    movedDot.title = t("已微調位置");
    movedDot.style.width = "8px";
    movedDot.style.height = "8px";
    movedDot.style.borderRadius = "9999px";
    movedDot.style.background = "#f59e0b";
    movedDot.style.border = "1.5px solid #ffffff";
    movedDot.style.marginLeft = "1px";
    btn.appendChild(movedDot);
  }

  wrapper.appendChild(btn);
  return { wrapper, button: btn };
}

function createDistanceLabelElement(yards: number, unit: DistanceUnit, t: Translate): HTMLDivElement {
  const el = document.createElement("div");
  el.dataset.distanceLabel = "true";
  el.style.pointerEvents = "none";
  el.style.userSelect = "none";
  el.style.background = "rgba(2, 44, 34, 0.9)";
  el.style.color = "#fef08a";
  el.style.border = "1px solid rgba(250, 204, 21, 0.7)";
  el.style.borderRadius = "9999px";
  el.style.padding = "1px 7px";
  el.style.fontSize = "11px";
  el.style.fontWeight = "800";
  el.style.lineHeight = "1.35";
  el.style.whiteSpace = "nowrap";
  el.style.boxShadow = "0 1px 4px rgba(0,0,0,0.4)";
  el.textContent = t(formatDistance(yards, unit));
  return el;
}

export default function MapCanvas({
  distanceUnit,
  tileSource,
  tileReloadNonce,
  dayKey,
  visibleEvents,
  selectedEventId,
  previewCoordsById,
  focusRequest,
  onSelectEvent,
  onDragPreview,
  onDragCommit,
  onDragCancel,
  onTileLoadState,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const shotMarkersRef = useRef<Map<number, maplibregl.Marker>>(new Map());
  const labelMarkersRef = useRef<maplibregl.Marker[]>([]);
  const draggingEventIdRef = useRef<number | null>(null);
  const didMoveDuringDragRef = useRef<boolean>(false);
  const pendingTileReloadRef = useRef<boolean>(false);
  const aerialTileLoadedRef = useRef<boolean>(false);
  const tileTimeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFittedDayKeyRef = useRef<string>("");
  const lastAppliedReloadNonceRef = useRef<number>(0);

  const visibleEventsRef = useRef<MapEventItem[]>(visibleEvents);
  visibleEventsRef.current = visibleEvents;
  const previewCoordsRef = useRef<PreviewCoordsMap>(previewCoordsById);
  previewCoordsRef.current = previewCoordsById;
  const tileSourceRef = useRef<MapTileSource>(tileSource);
  tileSourceRef.current = tileSource;
  const distanceUnitRef = useRef<DistanceUnit>(distanceUnit);
  distanceUnitRef.current = distanceUnit;
  const { lang, t } = useLang();
  const tRef = useRef<Translate>(t);
  tRef.current = t;

  const callbacksRef = useRef({
    onSelectEvent,
    onDragPreview,
    onDragCommit,
    onDragCancel,
    onTileLoadState,
  });
  callbacksRef.current = {
    onSelectEvent,
    onDragPreview,
    onDragCommit,
    onDragCancel,
    onTileLoadState,
  };

  const clearTileTimeout = () => {
    if (tileTimeoutIdRef.current !== null) {
      clearTimeout(tileTimeoutIdRef.current);
      tileTimeoutIdRef.current = null;
    }
  };

  const startTileLoadTimer = () => {
    clearTileTimeout();
    aerialTileLoadedRef.current = false;
    tileTimeoutIdRef.current = setTimeout(() => {
      tileTimeoutIdRef.current = null;
      if (!aerialTileLoadedRef.current) {
        callbacksRef.current.onTileLoadState("slow");
      }
    }, TILE_LOAD_TIMEOUT_MS);
  };

  const reflectCameraState = (map: maplibregl.Map) => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const c = map.getCenter();
    container.dataset.mapCenterLng = c.lng.toFixed(6);
    container.dataset.mapCenterLat = c.lat.toFixed(6);
    container.dataset.mapZoom = map.getZoom().toFixed(3);
  };

  // 更新折線 GeoJSON 與中點碼數標籤：絕不等待圖磚或 map.isStyleLoaded()
  const syncRouteAndLabels = (
    map: maplibregl.Map,
    events: MapEventItem[],
    previewMap: PreviewCoordsMap,
  ) => {
    const geojson = buildRouteGeoJson(events, previewMap);
    const routeSource = map.getSource(ROUTE_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (routeSource) {
      routeSource.setData(geojson);
    }

    const container = containerRef.current;
    if (container) {
      const coords =
        geojson.features.length > 0 ? geojson.features[0].geometry.coordinates : [];
      container.dataset.routeLayer = map.getLayer(ROUTE_LINE_LAYER_ID) ? "true" : "false";
      container.dataset.routeVertices = String(coords.length);
      container.dataset.firstVertex =
        coords.length > 0 ? `${coords[0][0].toFixed(6)},${coords[0][1].toFixed(6)}` : "";
    }

    for (const oldLabel of labelMarkersRef.current) {
      oldLabel.remove();
    }
    labelMarkersRef.current = [];

    const segments = computeMapSegments(events, previewMap);
    for (const seg of segments) {
      if (typeof seg.mid_lon !== "number" || typeof seg.mid_lat !== "number") {
        continue;
      }
      const el = createDistanceLabelElement(seg.distance_yards, distanceUnitRef.current, tRef.current);
      const marker = new maplibregl.Marker({
        element: el,
        anchor: "center",
        draggable: false,
      })
        .setLngLat([seg.mid_lon, seg.mid_lat])
        .addTo(map);
      marker.getElement().style.zIndex = "5";
      labelMarkersRef.current.push(marker);
    }
  };

  // 僅重新載入空照圖磚來源，保留地圖視角、縮放、折線圖層與標記（不重建整張地圖）
  const reloadAerialSourceInPlace = (map: maplibregl.Map) => {
    const src = tileSourceRef.current;
    try {
      if (map.getLayer("aerial-layer")) {
        map.removeLayer("aerial-layer");
      }
      if (map.getSource("aerial")) {
        map.removeSource("aerial");
      }
      map.addSource("aerial", {
        type: "raster",
        tiles: [src.tileUrl],
        tileSize: src.tileSize,
        minzoom: src.minZoom,
        maxzoom: src.maxZoom,
        attribution: src.attribution,
      });
      const beforeLayer = map.getLayer(ROUTE_CASING_LAYER_ID)
        ? ROUTE_CASING_LAYER_ID
        : undefined;
      map.addLayer(
        {
          id: "aerial-layer",
          type: "raster",
          source: "aerial",
          minzoom: 0,
          maxzoom: 22,
        },
        beforeLayer,
      );
      startTileLoadTimer();
    } catch {
      callbacksRef.current.onTileLoadState("error");
    }
  };

  // 建立 MapLibre 實例（僅在切換圖資來源時重建，恢復網路或手動重載不重建地圖）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const prevMap = mapRef.current;
    const prevCenter = prevMap
      ? ([prevMap.getCenter().lng, prevMap.getCenter().lat] as [number, number])
      : DEFAULT_CENTER;
    const prevZoom = prevMap ? prevMap.getZoom() : DEFAULT_ZOOM;

    const initialGeoJson = buildRouteGeoJson(
      visibleEventsRef.current,
      previewCoordsRef.current,
    );

    const map = new maplibregl.Map({
      container,
      style: buildRasterMapStyle(
        tileSource,
        initialGeoJson,
      ) as maplibregl.StyleSpecification,
      center: prevCenter,
      zoom: prevZoom,
      minZoom: 5,
      maxZoom: 21,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "top-right",
    );

    startTileLoadTimer();
    reflectCameraState(map);

    const handleStyleData = () => {
      // 樣式解析完成即同步路線資料，絕不等待空照圖磚
      if (map.getSource(ROUTE_SOURCE_ID)) {
        syncRouteAndLabels(map, visibleEventsRef.current, previewCoordsRef.current);
      }
    };

    const handleLoad = () => {
      syncRouteAndLabels(map, visibleEventsRef.current, previewCoordsRef.current);
      reflectCameraState(map);
    };

    const handleSourceData = (ev: maplibregl.MapSourceDataEvent) => {
      if (ev.sourceId !== "aerial") {
        return;
      }
      const tileState = (ev as { tile?: { state?: string } }).tile?.state;
      if (tileState === "loaded" || ev.isSourceLoaded) {
        aerialTileLoadedRef.current = true;
        clearTileTimeout();
        callbacksRef.current.onTileLoadState("ok");
      }
    };

    const handleError = (ev: maplibregl.ErrorEvent) => {
      const msg = String(ev?.error?.message ?? "").toLowerCase();
      if (
        (ev as { sourceId?: string }).sourceId === "aerial" ||
        msg.includes("tile") ||
        msg.includes("failed to fetch") ||
        msg.includes("network") ||
        msg.includes("status") ||
        msg.includes("load")
      ) {
        clearTileTimeout();
        callbacksRef.current.onTileLoadState("error");
      }
    };

    const handleCameraUpdate = () => reflectCameraState(map);

    map.on("styledata", handleStyleData);
    map.on("load", handleLoad);
    map.on("sourcedata", handleSourceData);
    map.on("error", handleError);
    map.on("moveend", handleCameraUpdate);
    map.on("zoomend", handleCameraUpdate);
    mapRef.current = map;

    return () => {
      clearTileTimeout();
      // 卸載或重建時必清拖曳狀態，避免殘留 draggingEventIdRef 造成後續點位停止更新
      const stuckDragId = draggingEventIdRef.current;
      draggingEventIdRef.current = null;
      didMoveDuringDragRef.current = false;
      pendingTileReloadRef.current = false;
      if (stuckDragId !== null) {
        callbacksRef.current.onDragCancel(stuckDragId);
      }
      for (const marker of shotMarkersRef.current.values()) {
        marker.remove();
      }
      shotMarkersRef.current.clear();
      for (const label of labelMarkersRef.current) {
        label.remove();
      }
      labelMarkersRef.current = [];
      map.remove();
      if (mapRef.current === map) {
        mapRef.current = null;
      }
    };
  }, [tileSource]);

  // 手動重載或恢復網路時：僅原地重載空照圖磚，若正在拖曳則延後至拖曳結束後執行
  useEffect(() => {
    if (tileReloadNonce === 0 || tileReloadNonce === lastAppliedReloadNonceRef.current) {
      return;
    }
    lastAppliedReloadNonceRef.current = tileReloadNonce;
    const map = mapRef.current;
    if (!map) {
      return;
    }
    if (draggingEventIdRef.current !== null) {
      pendingTileReloadRef.current = true;
      return;
    }
    reloadAerialSourceInPlace(map);
  }, [tileReloadNonce]);

  // 同步點位標記、連線與碼數（拖曳進行中由 drag 事件即時更新連線與碼數，避免重建 DOM 標記中斷觸控）
  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    if (draggingEventIdRef.current !== null) {
      return;
    }

    syncRouteAndLabels(map, visibleEvents, previewCoordsById);

    const validIds = new Set(visibleEvents.map((ev) => ev.id));
    for (const [id, marker] of shotMarkersRef.current.entries()) {
      if (!validIds.has(id)) {
        marker.remove();
        shotMarkersRef.current.delete(id);
      }
    }

    visibleEvents.forEach((ev, index) => {
      const coords = getEffectiveCoords(ev, previewCoordsById);
      if (!coords) {
        return;
      }

      const existing = shotMarkersRef.current.get(ev.id);
      if (existing) {
        existing.remove();
        shotMarkersRef.current.delete(ev.id);
      }

      const isSelected = ev.id === selectedEventId;
      const { wrapper, button: el } = createShotMarkerElement(ev, index, isSelected, tRef.current);

      el.addEventListener("click", (clickEvent) => {
        clickEvent.stopPropagation();
        if (didMoveDuringDragRef.current) {
          didMoveDuringDragRef.current = false;
          return;
        }
        callbacksRef.current.onSelectEvent(ev.id);
      });

      const marker = new maplibregl.Marker({
        element: wrapper,
        anchor: "center",
        draggable: true,
      })
        .setLngLat([coords.lon, coords.lat])
        .addTo(map);

      const wrapperEl = marker.getElement();
      wrapperEl.style.zIndex = isSelected ? "50" : String(15 + (index % 20));
      wrapperEl.style.touchAction = "none";

      marker.on("dragstart", () => {
        draggingEventIdRef.current = ev.id;
        didMoveDuringDragRef.current = true;
        map.dragPan.disable();
        map.touchZoomRotate.disable();
        el.style.cursor = "grabbing";
        wrapperEl.style.zIndex = "60";
        callbacksRef.current.onSelectEvent(ev.id);
      });

      marker.on("drag", () => {
        const lngLat = marker.getLngLat();
        const nextPreview: PreviewCoordsMap = {
          ...previewCoordsRef.current,
          [ev.id]: { lat: lngLat.lat, lon: lngLat.lng },
        };
        previewCoordsRef.current = nextPreview;
        syncRouteAndLabels(map, visibleEventsRef.current, nextPreview);
        callbacksRef.current.onDragPreview(ev.id, lngLat.lat, lngLat.lng);
      });

      marker.on("dragend", () => {
        const lngLat = marker.getLngLat();
        draggingEventIdRef.current = null;
        el.style.cursor = "grab";
        if (mapRef.current === map) {
          map.dragPan.enable();
          map.touchZoomRotate.enable();
        }
        if (
          Number.isFinite(lngLat.lat) &&
          Number.isFinite(lngLat.lng) &&
          lngLat.lat >= -90 &&
          lngLat.lat <= 90 &&
          lngLat.lng >= -180 &&
          lngLat.lng <= 180
        ) {
          callbacksRef.current.onDragCommit(ev.id, lngLat.lat, lngLat.lng);
        } else {
          callbacksRef.current.onDragCancel(ev.id);
        }
        if (pendingTileReloadRef.current && mapRef.current === map) {
          pendingTileReloadRef.current = false;
          reloadAerialSourceInPlace(map);
        }
        setTimeout(() => {
          didMoveDuringDragRef.current = false;
        }, 0);
      });

      shotMarkersRef.current.set(ev.id, marker);
    });
  }, [visibleEvents, selectedEventId, previewCoordsById, tileSource, distanceUnit, lang]);

  // 切換日期時自動縮放涵蓋當日所有可見點位（重載圖資時不重設縮放）
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !dayKey || visibleEvents.length === 0) {
      return;
    }
    const fitKey = `${dayKey}:${tileSource.id}`;
    if (lastFittedDayKeyRef.current === fitKey) {
      return;
    }
    const coordsList = visibleEvents
      .map((ev) => getEffectiveCoords(ev, null))
      .filter((c): c is { lat: number; lon: number } => c !== null);
    if (coordsList.length === 0) {
      return;
    }
    lastFittedDayKeyRef.current = fitKey;

    if (coordsList.length === 1) {
      map.jumpTo({
        center: [coordsList[0].lon, coordsList[0].lat],
        zoom: 18,
      });
      reflectCameraState(map);
      return;
    }
    const bounds = new maplibregl.LngLatBounds(
      [coordsList[0].lon, coordsList[0].lat],
      [coordsList[0].lon, coordsList[0].lat],
    );
    for (const c of coordsList.slice(1)) {
      bounds.extend([c.lon, c.lat]);
    }
    map.fitBounds(bounds, {
      padding: { top: 44, bottom: 52, left: 36, right: 36 },
      maxZoom: 18.5,
      duration: 350,
    });
  }, [dayKey, visibleEvents, tileSource.id]);

  // 清單點選或按鈕「定位到此點」時平滑聚焦並適度放大（方便選取很近的點）
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusRequest) {
      return;
    }
    const target = visibleEventsRef.current.find(
      (ev) => ev.id === focusRequest.eventId,
    );
    if (!target) {
      return;
    }
    const coords = getEffectiveCoords(target, previewCoordsRef.current);
    if (!coords) {
      return;
    }
    map.easeTo({
      center: [coords.lon, coords.lat],
      zoom: Math.max(map.getZoom(), 18.5),
      duration: 350,
    });
  }, [focusRequest]);

  return (
    <div
      ref={containerRef}
      data-testid="maplibre-canvas"
      className="w-full h-full"
    />
  );
}
