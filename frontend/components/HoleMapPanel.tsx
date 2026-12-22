"use client";

import { useMemo } from "react";
import type { ScorecardEventItem, ScorecardHole } from "../lib/scorecard-client.mjs";
import {
  computeHoleSvgProjection,
  getShotDisplayName,
  OSM_ATTRIBUTION,
} from "../lib/scorecard-logic.mjs";

interface HoleMapPanelProps {
  hole: ScorecardHole;
  holeEvents: ScorecardEventItem[];
  selectedEventId: number | null;
  onSelectEvent: (eventId: number) => void;
  courseAttribution: string | null;
}

function formatClusterOrders(orders: number[]): string {
  if (orders.length === 0) return "";
  if (orders.length === 1) return `#${orders[0]}`;
  const isContiguous = orders.every((val, i) => i === 0 || val === orders[i - 1] + 1);
  if (isContiguous) {
    return `#${orders[0]}–${orders[orders.length - 1]}`;
  }
  return orders.map((n) => `#${n}`).join("、");
}

export default function HoleMapPanel({
  hole,
  holeEvents,
  selectedEventId,
  onSelectEvent,
  courseAttribution,
}: HoleMapPanelProps) {
  const projection = useMemo(
    () => computeHoleSvgProjection(hole, holeEvents, 320, 220, 28),
    [hole, holeEvents],
  );

  const selectedShot = useMemo(() => {
    if (!projection || selectedEventId === null) return null;
    return projection.shotPoints.find((pt) => pt.event.id === selectedEventId) ?? null;
  }, [projection, selectedEventId]);

  if (!projection) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 text-sm text-stone-600 space-y-2">
        <p>這一洞目前沒有路線或定位點可繪製地圖。</p>
        <p className="text-xs text-stone-500">{courseAttribution ?? OSM_ATTRIBUTION}</p>
      </div>
    );
  }

  const routePath = projection.routePoints
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x},${pt.y}`)
    .join(" ");

  // 實際擊球軌跡折線採用真實投影座標 (rawX, rawY)
  const shotPath = projection.shotPoints
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.rawX},${pt.rawY}`)
    .join(" ");

  // 將已選取的標記排在最後繪製，確保永遠位於最上層
  const orderedShotPoints = [...projection.shotPoints].sort((a, b) => {
    const aSel = a.event.id === selectedEventId ? 1 : 0;
    const bSel = b.event.id === selectedEventId ? 1 : 0;
    return aSel - bSel || a.order - b.order;
  });

  return (
    <div
      className="rounded-2xl border border-emerald-900/20 bg-emerald-950 text-white overflow-hidden shadow-sm"
      data-testid="hole-map-panel"
    >
      <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-1 text-xs text-emerald-200 border-b border-emerald-800/70">
        <span className="font-bold">第 {hole.hole_number} 洞路線與落點示意圖</span>
        {selectedShot ? (
          <span
            data-testid="hole-map-selected-badge"
            className="px-2 py-0.5 rounded-full bg-amber-400 text-stone-950 font-extrabold"
          >
            已選：#{selectedShot.order} {getShotDisplayName(selectedShot.event)}
          </span>
        ) : (
          <span>點擊桿次標記可檢視</span>
        )}
      </div>

      <div className="p-2 bg-emerald-950">
        <svg
          viewBox={`0 0 ${projection.width} ${projection.height}`}
          className="w-full h-auto block rounded-xl bg-emerald-900/80"
          role="img"
          aria-label={`第 ${hole.hole_number} 洞路線與每一桿落點圖`}
        >
          <defs>
            <pattern id="fairwayGrid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path
                d="M 32 0 L 0 0 0 32"
                fill="none"
                stroke="rgba(255,255,255,0.06)"
                strokeWidth="1"
              />
            </pattern>
          </defs>
          <rect
            x="0"
            y="0"
            width={projection.width}
            height={projection.height}
            fill="url(#fairwayGrid)"
          />

          {/* 球道中心路線（發球台 → 果嶺） */}
          {routePath && (
            <path
              d={routePath}
              fill="none"
              stroke="rgba(167,243,208,0.45)"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="6 6"
            />
          )}

          {/* 發球台標記 */}
          {projection.routePoints.length > 0 && (
            <g>
              <rect
                x={projection.routePoints[0].x - 7}
                y={projection.routePoints[0].y - 7}
                width="14"
                height="14"
                rx="3"
                fill="#065f46"
                stroke="#a7f3d0"
                strokeWidth="1.5"
              />
              <text
                x={projection.routePoints[0].x}
                y={projection.routePoints[0].y + 3.5}
                textAnchor="middle"
                fontSize="9"
                fontWeight="bold"
                fill="#ecfdf5"
              >
                T
              </text>
            </g>
          )}

          {/* 果嶺中心（單果嶺或左右雙果嶺） */}
          {projection.greenPoints.map((g, idx) => (
            <g key={`${g.label}-${idx}`}>
              <circle
                cx={g.x}
                cy={g.y}
                r="11"
                fill="rgba(52,211,153,0.28)"
                stroke="#34d399"
                strokeWidth="1.5"
              />
              <text
                x={g.x}
                y={g.y + 3.5}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="bold"
                fill="#d1fae5"
              >
                {g.label === "left" ? "L" : g.label === "right" ? "R" : "G"}
              </text>
            </g>
          ))}

          {/* 實際擊球連線（沿原始投影位置連接） */}
          {projection.shotPoints.length >= 2 && (
            <path
              d={shotPath}
              fill="none"
              stroke="#fbbf24"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* 重疊群組的真實落點錨點與指引線 */}
          {projection.shotPoints
            .filter((pt) => pt.isOffset)
            .map((pt) => (
              <line
                key={`leader-${pt.event.id}`}
                x1={pt.rawX}
                y1={pt.rawY}
                x2={pt.x}
                y2={pt.y}
                stroke={pt.event.id === selectedEventId ? "#fef08a" : "rgba(255,255,255,0.65)"}
                strokeWidth={pt.event.id === selectedEventId ? "1.8" : "1.2"}
                strokeDasharray="2 2"
              />
            ))}
          {projection.clusters.map((cluster, idx) => (
            <circle
              key={`cluster-anchor-${idx}`}
              cx={cluster.anchorX}
              cy={cluster.anchorY}
              r="3.2"
              fill="#fbbf24"
              stroke="#022c22"
              strokeWidth="1"
            />
          ))}

          {/* 每一桿落點標記（已自動錯開不重疊，每桿皆顯示桿次編號且可獨立點選） */}
          {orderedShotPoints.map((pt) => {
            const isSelected = pt.event.id === selectedEventId;
            const isPenalty = pt.event.tag_kind === "penalty";
            const isUnbound = pt.event.tag_kind === null;
            const fill = isSelected
              ? "#f59e0b"
              : isPenalty
                ? "#dc2626"
                : isUnbound
                  ? "#a8a29e"
                  : "#ffffff";
            const textColor = isSelected || isPenalty ? "#ffffff" : "#064e3b";

            return (
              <g
                key={pt.event.id}
                data-testid={`hole-map-shot-${pt.event.id}`}
                data-order={pt.order}
                data-selected={isSelected ? "true" : "false"}
                onClick={() => onSelectEvent(pt.event.id)}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-label={`第 ${pt.order} 筆：${getShotDisplayName(pt.event)}`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectEvent(pt.event.id);
                  }
                }}
              >
                {isSelected && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r="15.5"
                    fill="none"
                    stroke="#fef08a"
                    strokeWidth="2.5"
                  />
                )}
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isSelected ? 11.5 : 10}
                  fill={fill}
                  stroke={isSelected ? "#ffffff" : isPenalty ? "#fecaca" : "#022c22"}
                  strokeWidth={isSelected ? 2 : 1.5}
                />
                <text
                  x={pt.x}
                  y={pt.y + 3.5}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontWeight="bold"
                  fill={textColor}
                >
                  {pt.order}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {projection.clusters.length > 0 && (
        <div
          data-testid="hole-map-cluster-note"
          className="px-3.5 py-1.5 bg-emerald-900/90 border-t border-emerald-800/70 text-[11px] text-amber-200 font-semibold"
        >
          近距離桿次已自動錯開顯示（
          {projection.clusters.map((c) => formatClusterOrders(c.orders)).join("、")}
          ），每桿皆可直接點選
        </div>
      )}

      <div className="px-3.5 py-2 bg-emerald-950/90 border-t border-emerald-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-200/90">
        <span>T 發球台 · G/L/R 果嶺 · 白圈 球桿 · 紅圈 罰桿 · 橘圈 已選取</span>
        <span>{OSM_ATTRIBUTION}</span>
      </div>
    </div>
  );
}
