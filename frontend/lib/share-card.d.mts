import type { RoundScorecard } from "./scorecard-client.mjs";
import type { RoundAnalysis } from "./stats-client.mjs";

export const CARD_WIDTH: number;
export const CARD_HEIGHT: number;

export interface ShareModel {
  title: string;
  date: string;
  dateLine: string;
  strokes: string;
  toPar: string;
  holesPlayed: number;
  holes: { number: number; label: string; par: number | null; strokes: number | null }[];
  facts: string[];
  paths: [number, number][][];
}

export function roundPaths(scorecard: RoundScorecard): [number, number][][];
export function fitPaths(
  paths: [number, number][][],
  box: { x: number; y: number; width: number; height: number },
): [number, number][][];
export function buildShareModel(
  scorecard: RoundScorecard,
  analysis: RoundAnalysis | null,
  t?: (source: string, values?: Record<string, string | number>) => string,
): ShareModel;
export function drawShareCard(ctx: CanvasRenderingContext2D, model: ShareModel): void;
