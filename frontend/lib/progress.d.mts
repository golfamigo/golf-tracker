import type { CoachReport } from "./stats-client.mjs";

export type ProgressRow = CoachReport["trend"][number] & { per18: number };

export const MAX_COMPARE_ROUNDS: number;
export function progressRows(trend: CoachReport["trend"], minHoles: number): ProgressRow[];
export function progressText(rows: { per18: number }[], minHoles: number): string;
