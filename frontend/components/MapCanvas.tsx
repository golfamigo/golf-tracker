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
import { buildRasterMapStyle, type MapTileSource } from "../lib/map-tiles.mjs";

export interface FocusRequest {
  eventId: number;
  nonce: number;
}

interface MapCanvasProps {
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
  onTileLoadState: (state: "ok" | "error") => void;
}

const ROUTE_SOURCE_ID = "golf-route-source";
const ROUTE_CASING_LAYER_ID = "golf-route-casing";
const ROUTE_LINE_LAYER_ID = "golf-route-line";

// 預設台灣中心（尚無點位時顯示）
const DEFAULT_CENTER: [number, number] = [121.15704, 24.8825];
const DEFAULT_ZOOM = 16.5;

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

function ensureRouteLayers(
  map: maplibregl.Map,
  visibleEvents: MapEventItem[],
  previewCoordsById: PreviewCoordsMap,
) {
  const geojson = buildRouteGeoJson(visibleEvents, previewCoordsById);
  const existing = map.getSource(ROUTE_SOURCE_ID) as
    | maplibregl.GeoJSONSource
    | undefined;
  if (existing) {
    existing.setData(geojson);
    return;
  }
  map.addSource(ROUTE_SOURCE_ID, {
    type: "geojson",
    data: geojson,
  });
  map.addLayer({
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
  });
  map.addLayer({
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
  });
}

function createShotMarkerElement(
  ev: MapEventItem,
  orderIndex: number,
  isSelected: boolean,
): { wrapper: HTMLDivElement; button: HTMLButtonElement } {
  // 外層交給 MapLibre 管理 position: absolute 與 transform: translate(...)，絕不覆蓋 position/transform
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
    `第 ${orderIndex + 1} 點 ${label}${ev.is_moved ? "（已微調位置）" : ""}`,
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
  text.textContent = label;

  btn.appendChild(badge);
  btn.appendChild(text);

  if (ev.is_moved) {
    const movedDot = document.createElement("span");
    movedDot.title = "已微調位置";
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

function createDistanceLabelElement(yards: number): HTMLDivElement {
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
  el.textContent = `${yards} 碼`;
  return el;
}

export default function MapCanvas({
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
  const lastFittedDayKeyRef = useRef<string>("");
  const visibleEventsRef = useRef<MapEventItem[]>(visibleEvents);
  visibleEventsRef.current = visibleEvents;
  const previewCoordsRef = useRef<PreviewCoordsMap>(previewCoordsById);
  previewCoordsRef.current = previewCoordsById;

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

  // 建立 MapLibre 實例（依圖資來源或手動重試重建底圖樣式）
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

    const map = new maplibregl.Map({
      container,
      style: buildRasterMapStyle(tileSource) as maplibregl.StyleSpecification,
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

    const handleLoad = () => {
      ensureRouteLayers(map, visibleEventsRef.current, previewCoordsRef.current);
    };

    const handleSourceData = (ev: maplibregl.MapSourceDataEvent) => {
      if (ev.sourceId === "aerial" && ev.isSourceLoaded) {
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
        callbacksRef.current.onTileLoadState("error");
      }
    };

    map.on("load", handleLoad);
    map.on("sourcedata", handleSourceData);
    map.on("error", handleError);
    mapRef.current = map;

    return () => {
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
  }, [tileSource, tileReloadNonce]);

  // 輔助函式：立即更新 GeoJSON 連線與中點碼數標籤（拖曳中同步呼叫）
  const syncRouteAndLabels = (
    map: maplibregl.Map,
    events: MapEventItem[],
    previewMap: PreviewCoordsMap,
  ) => {
    if (map.isStyleLoaded()) {
      ensureRouteLayers(map, events, previewMap);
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
      const el = createDistanceLabelElement(seg.distance_yards);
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
      const { wrapper, button: el } = createShotMarkerElement(ev, index, isSelected);

      // 手機 360px 單指拖曳防護：手指碰觸標記時立即停用地圖平移，放開後必然恢復
      const restoreMapPan = () => {
        if (mapRef.current === map) {
          map.dragPan.enable();
          map.touchZoomRotate.enable();
        }
      };

      const onTouchStart = (touchEvent: TouchEvent) => {
        if (touchEvent.touches.length === 1) {
          touchEvent.stopPropagation();
          map.dragPan.disable();
          map.touchZoomRotate.disable();
        }
      };

      const onTouchEndOrCancel = () => {
        if (draggingEventIdRef.current !== ev.id) {
          restoreMapPan();
        }
      };

      wrapper.addEventListener("touchstart", onTouchStart, { passive: false });
      wrapper.addEventListener("touchend", onTouchEndOrCancel, { passive: true });
      wrapper.addEventListener("touchcancel", onTouchEndOrCancel, { passive: true });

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
        restoreMapPan();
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
        setTimeout(() => {
          didMoveDuringDragRef.current = false;
        }, 0);
      });

      shotMarkersRef.current.set(ev.id, marker);
    });
  }, [visibleEvents, selectedEventId, previewCoordsById, tileSource, tileReloadNonce]);

  // 切換日期時自動縮放涵蓋當日所有可見點位
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !dayKey || visibleEvents.length === 0) {
      return;
    }
    const fitKey = `${dayKey}:${tileSource.id}:${tileReloadNonce}`;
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
  }, [dayKey, visibleEvents, tileSource.id, tileReloadNonce]);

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
