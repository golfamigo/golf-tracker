import type {
  CourseMapDetail,
  CourseMapsListResponse,
  HoleOverridePayload,
  HoleStrokesPayload,
  RoundScorecard,
  RoundsListResponse,
  SuggestionResolvePayload,
} from "./scorecard-client.mjs";

export const DEMO_SCORECARD_BADGE: string;

export interface DemoScorecardStore {
  getRoundsList(): RoundsListResponse;
  getScorecard(roundId: string): RoundScorecard | null;
  getCourseMapsList(): CourseMapsListResponse;
  getCourseMap(courseId: string): CourseMapDetail | null;
  applyHoleOverride(
    roundId: string,
    eventId: number,
    payload: HoleOverridePayload,
  ): { ok: true; scorecard: RoundScorecard } | { ok: false; message: string };
  applyHoleStrokes(
    roundId: string,
    holeNumber: number,
    payload: HoleStrokesPayload,
  ): { ok: true; scorecard: RoundScorecard } | { ok: false; message: string };
  applySuggestionResolve(
    roundId: string,
    payload: SuggestionResolvePayload,
  ): { ok: true; scorecard: RoundScorecard } | { ok: false; message: string };
  applyEventVisibility(
    roundId: string,
    eventId: number,
    action: "hide" | "show",
  ): { ok: true; scorecard: RoundScorecard } | { ok: false; message: string };
}

export function createDemoScorecardStore(): DemoScorecardStore;
