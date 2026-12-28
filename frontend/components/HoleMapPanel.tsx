"use client";

import { useMemo } from "react";
import type {
  CourseOutlineShape,
  ScorecardEventItem,
  ScorecardHole,
} from "../lib/scorecard-client.mjs";
import {
  computeHoleOutlineProjection,
  computeHoleSvgProjection,
  getShotDisplayName,
  OSM_ATTRIBUTION,
  OUTLINE_LEGEND_META,
  PHOTO2_ATTRIBUTION,
} from "../lib/scorecard-logic.mjs";
import { useLang } from "./useLang";

export type HoleMapHoleInput = Pick<
  ScorecardHole,
  "hole_number" | "par" | "route" | "greens"
>;

interface HoleMapPanelProps {
  hole: HoleMapHoleInput;
  holeEvents?: ScorecardEventItem[];
  holeOutlines?: CourseOutlineShape[] | null;
  outlineStatus?: "idle" | "loading" | "ready" | "error";
  selectedEventId?: number | null;
  onSelectEvent?: (eventId: number) => void;
  courseAttribution?: string | null;
  browseOnly?: boolean;
  /** 回放用：只畫出前幾個落點；null 代表全部。 */
  revealCount?: number | null;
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
  holeEvents = [],
  holeOutlines = null,
  outlineStatus = "idle",
  selectedEventId = null,
  onSelectEvent,
  courseAttribution = null,
  browseOnly = false,
  revealCount = null,
}: HoleMapPanelProps) {
  const { t } = useLang();
  const outlineProjection = useMemo(
    () =>
      computeHoleOutlineProjection(hole as ScorecardHole, holeOutlines, holeEvents, {
        width: 320,
        minHeight: 280,
        maxHeight: 460,
        pad: 26,
      }),
    [hole, holeOutlines, holeEvents],
  );

  const schematicProjection = useMemo(
    () =>
      outlineProjection
        ? null
        : computeHoleSvgProjection(hole as ScorecardHole, holeEvents, 320, 220, 28),
    [outlineProjection, hole, holeEvents],
  );

  const activeProjection = outlineProjection ?? schematicProjection;

  const selectedShot = useMemo(() => {
    if (!activeProjection || selectedEventId === null) return null;
    return activeProjection.shotPoints.find((pt) => pt.event.id === selectedEventId) ?? null;
  }, [activeProjection, selectedEventId]);

  if (!activeProjection) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 text-sm text-stone-600 space-y-2">
        <p>{t("這一洞目前沒有路線或定位點可繪製地圖。")}</p>
        <p className="text-xs text-stone-500">{t(courseAttribution ?? OSM_ATTRIBUTION)}</p>
      </div>
    );
  }

  const isOutlineMode = outlineProjection !== null;

  const routePath = activeProjection.routePoints
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x},${pt.y}`)
    .join(" ");

  const shownPoints =
    revealCount === null
      ? activeProjection.shotPoints
      : activeProjection.shotPoints.slice(0, revealCount);
  const shownIds = new Set(shownPoints.map((pt) => pt.event.id));
  const shownOrders = new Set(shownPoints.map((pt) => pt.order));
  const shownClusters = activeProjection.clusters.filter((c) =>
    c.orders.some((order) => shownOrders.has(order)),
  );

  // 實際擊球軌跡折線採用真實投影座標 (rawX, rawY)
  const shotPath = shownPoints
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.rawX},${pt.rawY}`)
    .join(" ");

  // 將已選取的標記排在最後繪製，確保永遠位於最上層
  const orderedShotPoints = [...shownPoints].sort((a, b) => {
    const aSel = a.event.id === selectedEventId ? 1 : 0;
    const bSel = b.event.id === selectedEventId ? 1 : 0;
    return aSel - bSel || a.order - b.order;
  });

  const treePatternId = `holeMapTrees-${hole.hole_number}`;
  const gridPatternId = `fairwayGrid-${hole.hole_number}`;
  const headingText = isOutlineMode
    ? browseOnly
      ? t("第 {n} 洞球道圖", { n: hole.hole_number })
      : t("第 {n} 洞球道圖與落點", { n: hole.hole_number })
    : browseOnly
      ? t("第 {n} 洞路線示意圖", { n: hole.hole_number })
      : t("第 {n} 洞路線與落點示意圖", { n: hole.hole_number });

  return (
    <div
      className="rounded-2xl border border-emerald-900/20 bg-emerald-950 text-white overflow-hidden shadow-sm"
      data-testid="hole-map-panel"
      data-map-mode={isOutlineMode ? "outline" : "schematic"}
    >
      <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-1 text-xs text-emerald-200 border-b border-emerald-800/70">
        <span className="font-bold">{headingText}</span>
        {!browseOnly &&
          (selectedShot ? (
            <span
              data-testid="hole-map-selected-badge"
              className="px-2 py-0.5 rounded-full bg-amber-400 text-stone-950 font-extrabold"
            >
              {t("已選：#{n} {name}", { n: selectedShot.order, name: t(getShotDisplayName(selectedShot.event)) })}
            </span>
          ) : activeProjection.shotPoints.length > 0 ? (
            <span>{t("點擊桿次標記可檢視")}</span>
          ) : null)}
        {browseOnly && (
          <span className="text-emerald-200/90">
            {t(isOutlineMode ? "發球台在下 · 果嶺在上" : "此洞暫無外框，顯示路線示意圖")}
          </span>
        )}
      </div>

      <div className="p-2 bg-emerald-950">
        <svg
          viewBox={`0 0 ${activeProjection.width} ${activeProjection.height}`}
          className="w-full h-auto block rounded-xl bg-emerald-900/80"
          role="img"
          aria-label={
            isOutlineMode
              ? t(activeProjection.shotPoints.length > 0 ? "第 {n} 洞球道圖與每一桿落點" : "第 {n} 洞球道圖", { n: hole.hole_number })
              : t("第 {n} 洞路線與每一桿落點圖", { n: hole.hole_number })
          }
          data-testid="hole-map-svg"
          data-map-mode={isOutlineMode ? "outline" : "schematic"}
        >
          {isOutlineMode && outlineProjection ? (
            <>
              <defs>
                <pattern
                  id={treePatternId}
                  width="12"
                  height="12"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="12" height="12" fill="#2f6240" />
                  <circle cx="3.2" cy="3.4" r="2.6" fill="#3b7550" />
                  <circle cx="9.1" cy="8.8" r="2.8" fill="#37704b" />
                </pattern>
              </defs>

              {/* 樹林底圖 */}
              <rect
                x="0"
                y="0"
                width={outlineProjection.width}
                height={outlineProjection.height}
                fill={`url(#${treePatternId})`}
              />

              {/* 依圖層順序繪製球道圖外框 */}
              {outlineProjection.shapes.map((shape, idx) => {
                const meta = OUTLINE_LEGEND_META[shape.kind];
                if (shape.kind === "unsure") {
                  return (
                    <path
                      key={`outline-${idx}`}
                      data-outline-kind="unsure"
                      data-outline-certain="false"
                      d={shape.d}
                      fill="none"
                      stroke="#ff5a4d"
                      strokeWidth="2.2"
                      strokeDasharray="6 4"
                      strokeLinecap="round"
                    />
                  );
                }
                if (shape.kind === "path") {
                  return (
                    <g key={`outline-${idx}`} data-outline-kind="path">
                      <path
                        d={shape.d}
                        fill="none"
                        stroke="#d9d6cc"
                        strokeWidth={shape.strokeWidthPx}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                      {!shape.certain && (
                        <path
                          data-outline-certain="false"
                          d={shape.d}
                          fill="none"
                          stroke="#ff5a4d"
                          strokeWidth="2"
                          strokeDasharray="6 4"
                          strokeLinecap="round"
                        />
                      )}
                    </g>
                  );
                }

                const fill =
                  shape.kind === "trees"
                    ? `url(#${treePatternId})`
                    : (meta?.fill ?? "#8fc265");
                const stroke =
                  shape.kind === "trees" || shape.kind === "patharea"
                    ? "none"
                    : (meta?.stroke ?? "none");
                const strokeWidth =
                  shape.kind === "green"
                    ? 1.8
                    : shape.kind === "green2" ||
                        shape.kind === "bunker" ||
                        shape.kind === "water" ||
                        shape.kind === "tee"
                      ? 1.2
                      : 0.9;

                return (
                  <g
                    key={`outline-${idx}`}
                    data-outline-kind={shape.kind}
                    data-outline-certain={shape.certain ? "true" : "false"}
                  >
                    <path
                      d={shape.d}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={stroke === "none" ? 0 : strokeWidth}
                      strokeLinejoin="round"
                    />
                    {!shape.certain && (
                      <path
                        d={shape.d}
                        fill="none"
                        stroke="#ff5a4d"
                        strokeWidth="2"
                        strokeDasharray="6 4"
                        strokeLinejoin="round"
                      />
                    )}
                  </g>
                );
              })}

              {/* 淡色參考路線與果嶺中心點 */}
              {routePath && (
                <path
                  d={routePath}
                  fill="none"
                  stroke="rgba(15,23,42,0.22)"
                  strokeWidth="1.6"
                  strokeDasharray="4 4"
                  strokeLinecap="round"
                />
              )}

              {outlineProjection.greenPoints.map((g, idx) => (
                <g key={`green-pin-${g.label}-${idx}`}>
                  <circle
                    cx={g.x}
                    cy={g.y}
                    r="3.2"
                    fill="#dc2626"
                    stroke="#ffffff"
                    strokeWidth="1.2"
                  />
                  {outlineProjection.greenPoints.length > 1 && (
                    <text
                      x={g.x}
                      y={g.y - 6}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="bold"
                      fill="#0f172a"
                      stroke="#ffffff"
                      strokeWidth="2.8"
                      paintOrder="stroke"
                    >
                      {t(g.label === "left" ? "左" : g.label === "right" ? "右" : "主")}
                    </text>
                  )}
                </g>
              ))}
            </>
          ) : (
            <>
              <defs>
                <pattern id={gridPatternId} width="32" height="32" patternUnits="userSpaceOnUse">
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
                width={activeProjection.width}
                height={activeProjection.height}
                fill={`url(#${gridPatternId})`}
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
              {activeProjection.routePoints.length > 0 && (
                <g>
                  <rect
                    x={activeProjection.routePoints[0].x - 7}
                    y={activeProjection.routePoints[0].y - 7}
                    width="14"
                    height="14"
                    rx="3"
                    fill="#065f46"
                    stroke="#a7f3d0"
                    strokeWidth="1.5"
                  />
                  <text
                    x={activeProjection.routePoints[0].x}
                    y={activeProjection.routePoints[0].y + 3.5}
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
              {activeProjection.greenPoints.map((g, idx) => (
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
            </>
          )}

          {/* 實際擊球連線（沿原始投影位置連接；球道圖模式下加暗色外框提升對比） */}
          {shownPoints.length >= 2 && (
            <>
              {isOutlineMode && (
                <path
                  d={shotPath}
                  fill="none"
                  stroke="#0f172a"
                  strokeOpacity="0.8"
                  strokeWidth="4.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              <path
                d={shotPath}
                fill="none"
                stroke="#fbbf24"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          )}

          {/* 重疊群組的真實落點錨點與指引線 */}
          {activeProjection.shotPoints
            .filter((pt) => pt.isOffset && shownIds.has(pt.event.id))
            .map((pt) => (
              <g key={`leader-${pt.event.id}`}>
                {isOutlineMode && (
                  <line
                    x1={pt.rawX}
                    y1={pt.rawY}
                    x2={pt.x}
                    y2={pt.y}
                    stroke="#0f172a"
                    strokeOpacity="0.75"
                    strokeWidth="3.2"
                  />
                )}
                <line
                  x1={pt.rawX}
                  y1={pt.rawY}
                  x2={pt.x}
                  y2={pt.y}
                  stroke={pt.event.id === selectedEventId ? "#fef08a" : "#ffffff"}
                  strokeWidth={pt.event.id === selectedEventId ? "1.8" : "1.4"}
                  strokeDasharray="2 2"
                />
              </g>
            ))}
          {shownClusters.map((cluster, idx) => (
            <circle
              key={`cluster-anchor-${idx}`}
              cx={cluster.anchorX}
              cy={cluster.anchorY}
              r="3.4"
              fill="#fbbf24"
              stroke="#0f172a"
              strokeWidth="1.2"
            />
          ))}

          {/* 每一桿落點標記（高對比配色，確保在淺綠、藍、沙色上皆清楚可辨） */}
          {orderedShotPoints.map((pt) => {
            const isSelected = pt.event.id === selectedEventId;
            const isPenalty = pt.event.tag_kind === "penalty";
            const isUnbound = pt.event.tag_kind === null;

            const fill = isSelected
              ? "#f59e0b"
              : isPenalty
                ? "#dc2626"
                : isUnbound
                  ? "#57534e"
                  : isOutlineMode
                    ? "#0f172a"
                    : "#ffffff";
            const stroke = isSelected
              ? isOutlineMode
                ? "#0f172a"
                : "#ffffff"
              : isOutlineMode
                ? "#ffffff"
                : isPenalty
                  ? "#fecaca"
                  : "#022c22";
            const textColor = isSelected
              ? isOutlineMode
                ? "#0f172a"
                : "#ffffff"
              : isPenalty || isOutlineMode || isUnbound
                ? "#ffffff"
                : "#064e3b";

            return (
              <g
                key={pt.event.id}
                data-testid={`hole-map-shot-${pt.event.id}`}
                data-order={pt.order}
                data-selected={isSelected ? "true" : "false"}
                onClick={() => onSelectEvent?.(pt.event.id)}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-label={t("第 {n} 筆：{name}", { n: pt.order, name: t(getShotDisplayName(pt.event)) })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectEvent?.(pt.event.id);
                  }
                }}
              >
                {isSelected && (
                  <>
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r="16"
                      fill="none"
                      stroke={isOutlineMode ? "#ffffff" : "#fef08a"}
                      strokeWidth={isOutlineMode ? "3.5" : "2.5"}
                    />
                    {isOutlineMode && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r="14.5"
                        fill="none"
                        stroke="#0f172a"
                        strokeWidth="1.6"
                      />
                    )}
                  </>
                )}
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isSelected ? 11.5 : 10.5}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isOutlineMode ? 2.2 : isSelected ? 2 : 1.5}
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

      {activeProjection.clusters.length > 0 && (
        <div
          data-testid="hole-map-cluster-note"
          className="px-3.5 py-1.5 bg-emerald-900/90 border-t border-emerald-800/70 text-[11px] text-amber-200 font-semibold"
        >
          {t("近距離桿次已自動錯開顯示（{list}），每桿皆可直接點選", { list: activeProjection.clusters.map((c) => formatClusterOrders(c.orders)).join("、") })}
        </div>
      )}

      {!isOutlineMode && outlineStatus === "error" && (
        <div
          data-testid="hole-map-fallback-note"
          className="px-3.5 py-1.5 bg-amber-950/70 border-t border-amber-700/60 text-[11px] text-amber-200 font-semibold"
        >
          {t("球道圖暫時無法讀取，已改顯示路線示意圖，成績與點選照常可用。")}
        </div>
      )}

      {isOutlineMode && outlineProjection && (
        <div
          data-testid="hole-map-legend"
          className="px-3.5 py-2 bg-emerald-950/95 border-t border-emerald-800/70 space-y-1.5 text-[11px] text-emerald-100"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {outlineProjection.legendItems.map((item) => (
              <span key={item.key} className="inline-flex items-center gap-1.5">
                {item.dashed ? (
                  <span
                    aria-hidden="true"
                    className="inline-block w-4 h-0 border-t-2 border-dashed border-[#ff5a4d]"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="inline-block w-3 h-3 rounded-[3px] border"
                    style={{ backgroundColor: item.fill, borderColor: item.stroke }}
                  />
                )}
                <span>{t(item.label)}</span>
              </span>
            ))}
          </div>
          {!browseOnly && outlineProjection.shotPoints.length > 0 && (
            <p className="text-emerald-200/90">
              {t("深圈 球桿 · 紅圈 罰桿 · 橘圈 已選取")}
            </p>
          )}
        </div>
      )}

      <div
        data-testid="hole-map-attribution"
        className="px-3.5 py-2 bg-emerald-950/90 border-t border-emerald-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-200/90"
      >
        {!isOutlineMode && !browseOnly && (
          <span>{t("T 發球台 · G/L/R 果嶺 · 白圈 球桿 · 紅圈 罰桿 · 橘圈 已選取")}</span>
        )}
        <span>
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            {t(OSM_ATTRIBUTION)}
          </a>
          {/* 自動從 OpenStreetMap 載入的球場（標示含 ODbL）沒有使用 PHOTO2 */}
          {isOutlineMode && !courseAttribution?.includes("ODbL") && ` · ${t(PHOTO2_ATTRIBUTION)}`}
        </span>
      </div>
    </div>
  );
}
