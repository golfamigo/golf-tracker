import type { ClubCategory } from "./club-catalog.mjs";
import type { TapRecord, UploadStateRecord } from "./storage.mjs";
import type { TagBindingCacheEntry } from "./tags-client.mjs";

export interface ButtonClub {
  readonly code: string | null;
  readonly name: string;
  readonly category: ClubCategory | null;
  readonly uid: string;
}

export type UndoState = Record<string, { want: "hide" | "show"; done: boolean }>;

export interface RoundEntry {
  record: TapRecord;
  binding: TagBindingCacheEntry | null;
}

export declare const PENALTY_BUTTON_NAME: string;
export declare const BUTTON_CLUBS: readonly ButtonClub[];
export declare const PENALTY_BUTTON: ButtonClub;
export declare const PENALTY_TYPES: readonly (ButtonClub & {
  readonly type: "water" | "ob" | "lost" | "hazard";
  readonly strokes: number;
})[];
export declare function penaltyStrokes(tagUid: string): number;
export declare const DEFAULT_BAG_CODES: readonly string[];

export declare function buttonBinding(tagUid: string): TagBindingCacheEntry | null;
export declare function loadBag(storage: Storage | null): string[];
export declare function toggleBagCode(codes: readonly string[], code: string): string[];
export declare function saveBag(storage: Storage | null, codes: readonly string[]): void;
export declare function createRepeatGuard(): { accept(uid: string, nowMs: number): boolean };
export declare function recordKey(record: TapRecord): string;
export declare function loadUndoState(storage: Storage | null): UndoState;
export declare function saveUndoState(storage: Storage | null, state: UndoState): boolean;
export declare function setUndone(state: UndoState, record: TapRecord, undone: boolean): UndoState;
export declare function isUndone(state: UndoState, record: TapRecord): boolean;
export declare function summarizeRound(
  records: readonly TapRecord[],
  bindings: Record<string, TagBindingCacheEntry>,
  undoState: UndoState,
  nowMs: number,
): {
  strokes: number;
  putts: number;
  penalties: number;
  unbound: number;
  lastCounted: RoundEntry | null;
  lastUndone: RoundEntry | null;
};
export declare function pendingUndoSync(
  records: readonly TapRecord[],
  uploadStates: Record<number, UploadStateRecord>,
  undoState: UndoState,
): TapRecord[];
export declare function syncUndoState(options: {
  records: readonly TapRecord[];
  uploadStates: Record<number, UploadStateRecord>;
  undoState: UndoState;
  fetchPage: (options: { limit: number; beforeId: number | null }) => Promise<any>;
  postAdjustment: (options: { eventId: number; payload: { action: string } }) => Promise<any>;
  maxPages?: number;
}): Promise<{
  acks: { key: string; want: "hide" | "show" }[];
  needsLogin: boolean;
  missing?: string[];
}>;
export declare const UNDO_RETRY_MS: number;
export declare function createRetryGate(minMs?: number): {
  waitMs(nowMs: number): number;
  failed(nowMs: number): void;
  reset(): void;
};
export declare function applyUndoAcks(
  state: UndoState,
  acks: { key: string; want: "hide" | "show" }[],
): UndoState;
