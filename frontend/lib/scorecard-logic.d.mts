import type {
  HoleStrokesPayload,
  ProvisionalReason,
  RoundScorecard,
  ScorecardEventItem,
  ScorecardHole,
  ScorecardSuggestion,
} from "./scorecard-client.mjs";

export const OSM_ATTRIBUTION: string;

export function formatScoreCell(value: number | null | undefined): string;
export function formatToPar(toPar: number | null | undefined): string;
export function formatTaipeiDateRange(
  startedAt: string,
  endedAt: string,
  localDate: string,
  spansMultipleDays: boolean,
): string;
export function getShotDisplayName(event: ScorecardEventItem | null | undefined): string;

export function describeSuggestionPrompt(
  suggestion: ScorecardSuggestion,
  eventsById: Map<number, ScorecardEventItem>,
): {
  title: string;
  detail: string;
  acceptLabel: string;
  rejectLabel: string;
};

export function describeProvisionalReason(
  reason: ProvisionalReason,
  courseHoleCount?: number | null,
): string;

export function hasRepeatedHolesWarning(scorecard: RoundScorecard | null): boolean;

export function getUnaccountedEvents(scorecard: RoundScorecard | null): {
  all: ScorecardEventItem[];
  uncertain: ScorecardEventItem[];
  offCourse: ScorecardEventItem[];
  unbound: ScorecardEventItem[];
};

export function computeNextStrokeAdjustmentPayload(
  hole: ScorecardHole,
  deltaStep: number,
):
  | { ok: true; payload: HoleStrokesPayload; nextDelta: number }
  | { ok: false; reason: string };

export interface HoleSvgProjection {
  width: number;
  height: number;
  routePoints: Array<{ x: number; y: number }>;
  greenPoints: Array<{ label: string; x: number; y: number }>;
  shotPoints: Array<{
    event: ScorecardEventItem;
    order: number;
    rawX: number;
    rawY: number;
    x: number;
    y: number;
    isOffset: boolean;
    clusterIndex: number;
  }>;
  clusters: Array<{
    anchorX: number;
    anchorY: number;
    orders: number[];
  }>;
}

export function computeHoleSvgProjection(
  hole: ScorecardHole | null | undefined,
  holeEvents: ScorecardEventItem[],
  width?: number,
  height?: number,
  pad?: number,
): HoleSvgProjection | null;
