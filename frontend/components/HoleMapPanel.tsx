"use client";

import { useEffect, useMemo, useState } from "react";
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
import { placeDistanceLabels, roundedPath } from "../lib/hole-map-art.mjs";
import { formatDistance, getUnit } from "../lib/units.mjs";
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
  /** 距離單位；沒給就用使用者上次的選擇。 */
  unit?: "yd" | "m";
}

/** 果嶺旗桿：旗子立在果嶺中心。 */
function Flag({ x, y }: { x: number; y: number }) {
  return (
    <g aria-hidden="true">
      <ellipse cx={x} cy={y} rx="3.4" ry="1.8" fill="#0f2a1c" />
      <line x1={x} y1={y} x2={x} y2={y - 17} stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
      <path d={`M${x + 0.6},${y - 17} L${x + 11},${y - 13.6} L${x + 0.6},${y - 10.2} Z`} fill="#ef4444" />
    </g>
  );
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
  unit,
}: HoleMapPanelProps) {
  const { t } = useLang();
  // 繪製後才讀瀏覽器設定，伺服器與瀏覽器第一次畫出的內容才會一致
  const [savedUnit, setSavedUnit] = useState<"yd" | "m">("yd");
  useEffect(() => setSavedUnit(getUnit()), []);
  const shownUnit = unit ?? savedUnit;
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

  const distanceLabels = placeDistanceLabels(
    shownPoints,
    (yards) => t(formatDistance(yards, shownUnit)),
    activeProjection,
  );

  const id = (name: string) => `holeMap-${name}-${hole.hole_number}`;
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
          className="w-full h-auto block rounded-xl"
          role="img"
          aria-label={
            isOutlineMode
              ? t(activeProjection.shotPoints.length > 0 ? "第 {n} 洞球道圖與每一桿落點" : "第 {n} 洞球道圖", { n: hole.hole_number })
              : t("第 {n} 洞路線與每一桿落點圖", { n: hole.hole_number })
          }
          data-testid="hole-map-svg"
          data-map-mode={isOutlineMode ? "outline" : "schematic"}
        >
          <defs>
            {/* 深草區：大小不一的樹冠，對比放低才不會像圓點 */}
            <pattern id={id("rough")} width="72" height="68" patternUnits="userSpaceOnUse">
              <rect width="72" height="68" fill="#1c4731" />
              <circle cx="9" cy="11" r="9" fill="#1f4c35" />
              <circle cx="7" cy="9" r="4" fill="#224f37" />
              <circle cx="36" cy="6" r="6" fill="#1f4c35" />
              <circle cx="35" cy="5" r="3" fill="#224f37" />
              <circle cx="58" cy="19" r="10" fill="#1f4c35" />
              <circle cx="56" cy="17" r="5" fill="#224f37" />
              <circle cx="24" cy="31" r="7" fill="#1f4c35" />
              <circle cx="23" cy="30" r="3" fill="#224f37" />
              <circle cx="47" cy="40" r="11" fill="#1f4c35" />
              <circle cx="45" cy="38" r="5" fill="#224f37" />
              <circle cx="7" cy="49" r="8" fill="#1f4c35" />
              <circle cx="5" cy="47" r="4" fill="#224f37" />
              <circle cx="30" cy="58" r="9" fill="#1f4c35" />
              <circle cx="28" cy="56" r="4" fill="#224f37" />
              <circle cx="63" cy="57" r="7" fill="#1f4c35" />
              <circle cx="62" cy="56" r="3" fill="#224f37" />
            </pattern>
            {/* 球道割草紋 */}
            <pattern id={id("mow")} width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
              <rect width="22" height="22" fill="#7fc457" />
              <rect width="11" height="22" fill="#76bb50" />
            </pattern>
            <pattern id={id("trees")} width="13" height="13" patternUnits="userSpaceOnUse">
              <rect width="13" height="13" fill="#17432c" />
              <circle cx="4" cy="4.4" r="3.8" fill="#2b6842" />
              <circle cx="3" cy="3.2" r="1.7" fill="#3c7f52" />
              <circle cx="10" cy="10" r="3.2" fill="#255c3b" />
            </pattern>
            <linearGradient id={id("water")} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#62bfe6" />
              <stop offset="1" stopColor="#2a7fbd" />
            </linearGradient>
            <linearGradient id={id("sand")} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#e6cb86" />
              <stop offset="1" stopColor="#f8e8ba" />
            </linearGradient>
          </defs>
          <rect x="0" y="0" width={activeProjection.width} height={activeProjection.height} fill={`url(#${id("rough")})`} />

          {isOutlineMode && outlineProjection ? (
            <>
              {/* 依圖層順序繪製球道圖外框，轉角修成曲線 */}
              {outlineProjection.shapes.map((shape, idx) => {
                const meta = OUTLINE_LEGEND_META[shape.kind];
                const d = roundedPath(shape.points, { closed: !shape.isLine });
                const unsureEdge = (
                  <path
                    data-outline-certain="false"
                    d={d}
                    fill="none"
                    stroke="#ff8a7a"
                    strokeWidth="1.5"
                    strokeDasharray="5 4"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                );
                if (shape.kind === "unsure") {
                  return (
                    <g key={`outline-${idx}`} data-outline-kind="unsure">
                      {unsureEdge}
                    </g>
                  );
                }
                if (shape.kind === "path") {
                  return (
                    <g key={`outline-${idx}`} data-outline-kind="path">
                      <path
                        d={d}
                        fill="none"
                        stroke="#e4dcc6"
                        strokeOpacity="0.85"
                        strokeWidth={shape.strokeWidthPx}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                      {!shape.certain && unsureEdge}
                    </g>
                  );
                }

                const fill =
                  shape.kind === "fairway"
                    ? `url(#${id("mow")})`
                    : shape.kind === "trees" || shape.kind === "water"
                      ? `url(#${id(shape.kind)})`
                      : shape.kind === "bunker"
                        ? `url(#${id("sand")})`
                        : (meta?.fill ?? "#569848");
                const outline = shape.kind === "patharea" ? "none" : (meta?.stroke ?? "none");
                // 草地與果嶺外圍多一圈過渡色，層次才分得出來
                const rim =
                  shape.kind === "grass"
                    ? { color: "#3f7f3f", width: 9 }
                    : shape.kind === "green" || shape.kind === "green2"
                      ? { color: "#8bcb62", width: 8 }
                      : null;

                return (
                  <g
                    key={`outline-${idx}`}
                    data-outline-kind={shape.kind}
                    data-outline-certain={shape.certain ? "true" : "false"}
                  >
                    {shape.kind === "grass" && (
                      <path d={d} transform="translate(0 4)" fill="#000000" fillOpacity="0.22" />
                    )}
                    {rim && <path d={d} fill="none" stroke={rim.color} strokeWidth={rim.width} strokeLinejoin="round" />}
                    <path
                      d={d}
                      fill={fill}
                      stroke={outline}
                      strokeWidth={outline === "none" ? 0 : shape.kind === "green" ? 1.4 : 1.1}
                      strokeLinejoin="round"
                    />
                    {!shape.certain && unsureEdge}
                  </g>
                );
              })}

              {/* 淡色參考路線 */}
              {routePath && (
                <path
                  d={roundedPath(outlineProjection.routePoints, { closed: false, radius: 30 })}
                  fill="none"
                  stroke="#ffffff"
                  strokeOpacity="0.35"
                  strokeWidth="1.4"
                  strokeDasharray="1 6"
                  strokeLinecap="round"
                />
              )}
            </>
          ) : (
            <>
              {/* 沒有外框時：沿路線畫出簡化球道與果嶺 */}
              {routePath && (
                <g fill="none" strokeLinecap="round" strokeLinejoin="round">
                  <path d={roundedPath(activeProjection.routePoints, { closed: false, radius: 30 })} stroke="#3f7f3f" strokeWidth="44" />
                  <path d={roundedPath(activeProjection.routePoints, { closed: false, radius: 30 })} stroke="#569848" strokeWidth="36" />
                  <path d={roundedPath(activeProjection.routePoints, { closed: false, radius: 30 })} stroke="#76bb50" strokeWidth="20" />
                </g>
              )}
              {activeProjection.greenPoints.map((g, idx) => (
                <circle key={`ground-${g.label}-${idx}`} cx={g.x} cy={g.y} r="14" fill="#bdec8c" stroke="#8bcb62" strokeWidth="4" />
              ))}
              {activeProjection.routePoints.length > 0 && (
                <g>
                  <rect
                    x={activeProjection.routePoints[0].x - 8}
                    y={activeProjection.routePoints[0].y - 8}
                    width="16"
                    height="16"
                    rx="5"
                    fill="#a9dc78"
                    stroke="#eafbd6"
                    strokeWidth="1.5"
                  />
                  <text
                    x={activeProjection.routePoints[0].x}
                    y={activeProjection.routePoints[0].y + 3.5}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="bold"
                    fill="#14432b"
                  >
                    T
                  </text>
                </g>
              )}
            </>
          )}

          {activeProjection.greenPoints.map((g, idx) => (
            <g key={`green-pin-${g.label}-${idx}`}>
              <Flag x={g.x} y={g.y} />
              {activeProjection.greenPoints.length > 1 && (
                <text
                  x={g.x}
                  y={g.y - 21}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="bold"
                  fill="#ffffff"
                  stroke="#0f2a1c"
                  strokeWidth="3"
                  paintOrder="stroke"
                >
                  {t(g.label === "left" ? "左" : g.label === "right" ? "右" : "主")}
                </text>
              )}
            </g>
          ))}

          {/* 實際擊球連線（沿原始投影位置連接） */}
          {shownPoints.length >= 2 && (
            <g fill="none" strokeLinecap="round" strokeLinejoin="round">
              <path d={shotPath} stroke="#0b1f17" strokeOpacity="0.45" strokeWidth="4.6" />
              <path d={shotPath} stroke="#ffffff" strokeWidth="2" />
            </g>
          )}

          {/* 重疊群組的真實落點錨點與指引線 */}
          {activeProjection.shotPoints
            .filter((pt) => pt.isOffset && shownIds.has(pt.event.id))
            .map((pt) => (
              <line
                key={`leader-${pt.event.id}`}
                x1={pt.rawX}
                y1={pt.rawY}
                x2={pt.x}
                y2={pt.y}
                stroke={pt.event.id === selectedEventId ? "#fde047" : "#ffffff"}
                strokeWidth="1.4"
                strokeDasharray="2 2"
              />
            ))}
          {shownClusters.map((cluster, idx) => (
            <circle
              key={`cluster-anchor-${idx}`}
              cx={cluster.anchorX}
              cy={cluster.anchorY}
              r="3"
              fill="#ffffff"
              stroke="#0b1f17"
              strokeWidth="1.2"
            />
          ))}

          {/* 落點之間的距離 */}
          {distanceLabels.map((label) => (
            <g key={`distance-${label.key}`} data-testid={`hole-map-distance-${label.order}`} aria-hidden="true">
              <rect x={label.x} y={label.y} width={label.w} height={label.h} rx="7.5" fill="#0b1f17" fillOpacity="0.82" />
              <text x={label.cx} y={label.cy + 3.4} textAnchor="middle" fontSize="9.5" fontWeight="bold" fill="#ffffff">
                {label.text}
              </text>
            </g>
          ))}

          {/* 每一桿落點標記（白底深字，在草地、水、沙上都看得清楚） */}
          {orderedShotPoints.map((pt) => {
            const isSelected = pt.event.id === selectedEventId;
            const isPenalty = pt.event.tag_kind === "penalty";
            const isUnbound = pt.event.tag_kind === null;

            const fill = isSelected ? "#fde047" : isPenalty ? "#dc2626" : isUnbound ? "#78716c" : "#ffffff";
            const stroke = isSelected || isPenalty || isUnbound ? "#ffffff" : "#0b1f17";
            const textColor = !isSelected && (isPenalty || isUnbound) ? "#ffffff" : "#0b1f17";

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
                {isSelected && <circle cx={pt.x} cy={pt.y} r="17" fill="#fde047" fillOpacity="0.35" />}
                <circle cx={pt.x} cy={pt.y + 2} r="11" fill="#000000" fillOpacity="0.3" />
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isSelected ? 11.5 : 10.5}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isSelected ? 2.5 : 1.8}
                />
                <text
                  x={pt.x}
                  y={pt.y + 3.5}
                  textAnchor="middle"
                  fontSize="10.5"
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
              {t("白圈 球桿 · 紅圈 罰桿 · 黃圈 已選取")}
            </p>
          )}
        </div>
      )}

      <div
        data-testid="hole-map-attribution"
        className="px-3.5 py-2 bg-emerald-950/90 border-t border-emerald-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-200/90"
      >
        {!isOutlineMode && !browseOnly && (
          <span>{t("T 發球台 · 紅旗 果嶺 · 白圈 球桿 · 紅圈 罰桿 · 黃圈 已選取")}</span>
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
