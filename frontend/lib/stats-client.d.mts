export interface ClubStat {
  club_name: string;
  club_code: string | null;
  club_category: string | null;
  shot_count: number;
  median_yards: number;
  min_yards: number;
  max_yards: number;
  side_count: number;
  left_count: number;
  right_count: number;
  median_side_yards: number | null;
}

export interface ClubStatsResponse {
  clubs: ClubStat[];
  rounds_used: number;
}

export interface RoundAnalysis {
  round_id: string;
  holes: {
    hole_number: number;
    par: number | null;
    strokes: number;
    to_par: number | null;
    putts: number | null;
    penalties: number;
    fairway: { hit: boolean; side: "left" | "right" | null } | null;
    gir: boolean | null;
  }[];
  fairway: { hit: number; total: number; miss_left: number; miss_right: number };
  gir: { hit: number; total: number };
  putts: number;
  three_putt_holes: number[];
  penalties: number;
  penalty_types: { water: number; ob: number; lost: number; hazard: number; other: number };
  worst_holes: { hole_number: number; to_par: number }[];
  shots: {
    event_id: number;
    hole_number: number;
    club_code: string | null;
    club_name: string | null;
    club_category: string | null;
    yards: number;
    side_yards: number | null;
  }[];
}

export type LeakCode =
  | "tee_penalty"
  | "other_penalty"
  | "three_putt"
  | "short_game"
  | "mishit";

export interface CoachReport {
  rounds_used: number;
  holes_used: number;
  rounds_played: number;
  min_holes: number;
  leaks: { code: LeakCode; strokes_per_18: number; count: number }[];
  trend: {
    round_id: string;
    started_at: string;
    holes_played: number;
    strokes: number | null;
    putts: number | null;
    penalty_strokes: number | null;
    to_par: number | null;
  }[];
}

export type StatsResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "error"; status: number; message: string };

export const STATS_FETCH_TIMEOUT_MS: number;
export const CLUB_STATS_KEY: string;

export function fetchClubStats(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<StatsResult<ClubStatsResponse>>;

export function fetchCoachReport(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<StatsResult<CoachReport>>;

export function fetchRoundAnalysis(
  roundId: string,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<StatsResult<RoundAnalysis>>;

export function saveClubStats(storage: Storage | null, data: { clubs: ClubStat[] }): void;
export function loadClubStats(storage: Storage | null): ClubStat[] | null;
