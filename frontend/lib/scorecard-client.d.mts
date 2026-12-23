export type ScorecardErrorKind =
  | "offline"
  | "network"
  | "unauthenticated"
  | "forbidden"
  | "conflict"
  | "server"
  | "client"
  | "aborted";

export interface ScorecardApiError {
  kind: ScorecardErrorKind;
  status: number;
  message: string;
}

export interface ProvisionalReason {
  code:
    | "unknown_course"
    | "uncertain_events"
    | "pending_suggestions"
    | "unbound_tags"
    | "missing_holes"
    | "repeated_holes"
    | "invalid_hole_strokes";
  label: string;
  count: number;
  holes: number[];
  event_ids: number[];
  tag_uids: string[];
}

export interface RoundSummary {
  round_id: string;
  started_at: string;
  ended_at: string;
  local_date: string;
  spans_multiple_days: boolean;
  course_id: string | null;
  course_name: string | null;
  course_status: "matched" | "unknown_course";
  course_message: string | null;
  course_hole_count: 9 | 18 | null;
  holes_played: number;
  total_strokes: number | null;
  total_putts: number | null;
  total_penalties: number | null;
  played_par: number | null;
  to_par: number | null;
  event_count: number;
  visible_event_count: number;
  pending_count: number;
  is_provisional: boolean;
  provisional_reasons: ProvisionalReason[];
}

export interface RoundsListResponse {
  timezone: "Asia/Taipei";
  session_gap_seconds: 10800;
  unknown_time_event_count: number;
  rounds: RoundSummary[];
}

export interface RoundCourseInfo {
  course_id: string;
  name: string;
  hole_count: 9 | 18;
  source: string;
  attribution: string;
  confidence: "high" | "medium" | "low";
}

export interface ScorecardTotals {
  holes_played: number;
  strokes: number | null;
  putts: number | null;
  penalties: number | null;
  course_par: number | null;
  played_par: number | null;
  to_par: number | null;
}

export interface HoleGreenPoint {
  label: "single" | "left" | "right";
  lat: number;
  lon: number;
}

export interface ScorecardHole {
  hole_number: number;
  par: number | null;
  route: [number, number][] | null;
  greens: HoleGreenPoint[];
  has_record: boolean;
  strokes: number | null;
  club_strokes: number;
  penalty_strokes: number;
  putts: number | null;
  manual_delta: number;
  has_manual_adjustment: boolean;
  to_par: number | null;
  event_ids: number[];
}

export interface ScorecardEventItem {
  id: number;
  device_id: string;
  source: "phone" | "hardware";
  boot_id: number;
  seq: number;
  received_at: string;
  utc_time: string;
  tag_uid: string;
  tag_name: string | null;
  tag_kind: "club" | "penalty" | null;
  club_code: string | null;
  club_category: "wood" | "hybrid" | "iron" | "wedge" | "putter" | null;
  tag_disabled: boolean | null;
  original_lat: number | null;
  original_lon: number | null;
  current_lat: number | null;
  current_lon: number | null;
  has_location: boolean;
  is_moved: boolean;
  is_hidden: boolean;
  accuracy_m: number | null;
  hdop: number | null;
  position_updated_at: string | null;
  visibility_updated_at: string | null;
  auto_hole: number | null;
  auto_status: "assigned" | "off_course" | "uncertain" | "hidden" | "unknown_course";
  auto_confidence: number;
  inferred_without_location: boolean;
  drift_guarded: boolean;
  manual_hole: number | null;
  is_hole_overridden: boolean;
  effective_hole: number | null;
  counts_as_stroke: boolean;
  hole_override_updated_at: string | null;
}

export interface ScorecardSuggestion {
  suggestion_type: "club_switch" | "provisional_merge";
  target_event_id: number;
  paired_event_id: number;
  hole_number: number | null;
  status: "pending" | "accepted" | "rejected";
  distance_m: number;
  time_diff_seconds: number;
  reason: string;
  updated_at: string | null;
}

export interface UnboundTagNotice {
  tag_uid: string;
  event_count: number;
  event_ids: number[];
}

export interface RoundScorecard {
  round_id: string;
  timezone: "Asia/Taipei";
  session_gap_seconds: 10800;
  started_at: string;
  ended_at: string;
  local_date: string;
  spans_multiple_days: boolean;
  course: RoundCourseInfo | null;
  course_status: "matched" | "unknown_course";
  course_message: string | null;
  is_provisional: boolean;
  provisional_reasons: ProvisionalReason[];
  summary: {
    front9: ScorecardTotals;
    back9: ScorecardTotals;
    total: ScorecardTotals;
  };
  holes: ScorecardHole[];
  events: ScorecardEventItem[];
  pending_suggestions: ScorecardSuggestion[];
  resolved_suggestions: ScorecardSuggestion[];
  unbound_tags: UnboundTagNotice[];
}

export type HoleOverridePayload =
  | { action: "set"; hole_number: number }
  | { action: "reset"; hole_number?: null };

export type HoleStrokesPayload =
  | { action: "set"; manual_delta: number }
  | { action: "reset"; manual_delta?: null };

export interface SuggestionResolvePayload {
  suggestion_type: "club_switch" | "provisional_merge";
  target_event_id: number;
  paired_event_id: number;
  action: "accept" | "reject" | "reset";
}

export const SCORECARD_FETCH_TIMEOUT_MS: number;
export const SCORECARD_WRITE_TIMEOUT_MS: number;

export function fetchRoundsList(params?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; data: RoundsListResponse } | ScorecardApiError>;

export function fetchRoundScorecard(params: {
  roundId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; scorecard: RoundScorecard } | ScorecardApiError>;

export function postEventHoleOverride(params: {
  eventId: number;
  payload: HoleOverridePayload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; result: Record<string, unknown> } | ScorecardApiError>;

export function postRoundHoleStrokes(params: {
  roundId: string;
  holeNumber: number;
  payload: HoleStrokesPayload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; result: Record<string, unknown> } | ScorecardApiError>;

export type CourseOutlineKind =
  | "grass"
  | "fairway"
  | "green"
  | "green2"
  | "bunker"
  | "water"
  | "tee"
  | "trees"
  | "path"
  | "patharea"
  | "unsure";

export interface CourseOutlineShape {
  hole: number;
  kind: CourseOutlineKind;
  certain: boolean;
  points: [number, number][];
  est_error_m?: number;
  width?: number;
}

export interface CourseMapSummary {
  course_id: string;
  name: string;
  hole_count: 9 | 18;
  outline_hole_count: number;
  source: string;
  attribution: string;
  confidence: "high" | "medium" | "low";
}

export interface CourseMapsListResponse {
  courses: CourseMapSummary[];
}

export interface CourseMapHole {
  hole: number;
  par: number;
  route: [number, number][];
  greens: HoleGreenPoint[];
}

export interface CourseMapDetail {
  course_id: string;
  name: string;
  hole_count: 9 | 18;
  source: string;
  attribution: string;
  confidence: "high" | "medium" | "low";
  has_outlines: boolean;
  holes: CourseMapHole[];
  outlines: CourseOutlineShape[];
}

export function postSuggestionResolve(params: {
  payload: SuggestionResolvePayload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; result: Record<string, unknown> } | ScorecardApiError>;

export function fetchCourseMapsList(params?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; data: CourseMapsListResponse } | ScorecardApiError>;

export function fetchCourseMapDetail(params: {
  courseId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController | null;
}): Promise<{ kind: "ok"; courseMap: CourseMapDetail } | ScorecardApiError>;
