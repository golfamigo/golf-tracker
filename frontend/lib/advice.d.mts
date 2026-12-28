import type { ClubStat } from "./stats-client.mjs";

export const MIN_SHOTS_FOR_ADVICE: number;
export const ON_GREEN_YARDS: number;
export const OFF_COURSE_METERS: number;
export function offCourseMessage(courseCount: number): string;

export function nearestHole(
  holes: { hole: number; route: [number, number][] }[],
  lat: number,
  lon: number,
): number | null;

export function greenDistances(
  hole: { greens: { label: "single" | "left" | "right"; lat: number; lon: number }[] } | undefined,
  lat: number,
  lon: number,
): { label: "single" | "left" | "right"; yards: number }[];

export function isOnGreen(
  outlines: { hole: number; kind: string; points: [number, number][] }[],
  holeNumber: number,
  lat: number,
  lon: number,
): boolean;

export function sideTendency(club: ClubStat | null | undefined): "常偏右" | "常偏左" | null;

export type ClubAdvice =
  | { kind: "green" }
  | { kind: "no_data" }
  | { kind: "long"; club: ClubStat }
  | { kind: "short"; club: ClubStat }
  | { kind: "club"; club: ClubStat; longer: ClubStat | null; shorter: ClubStat | null };

export function adviseClub(input: {
  yards: number;
  onGreen: boolean;
  clubs: ClubStat[];
}): ClubAdvice;
