export type DistanceUnit = "yd" | "m";

export const UNIT_KEY: string;
export function defaultUnit(language: string | undefined): DistanceUnit;
export function getUnit(storage?: Storage | null, language?: string): DistanceUnit;
export function setUnit(unit: DistanceUnit, storage?: Storage | null): void;
export function convertYards(yards: number, unit: DistanceUnit): number;
export function unitLabel(unit: DistanceUnit): "公尺" | "碼";
export function formatDistance(yards: number, unit?: DistanceUnit): string;
