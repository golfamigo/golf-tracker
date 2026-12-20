import type { TapRecord, TapRecordStore, UploadStateRecord } from "./storage.mjs";

export declare const MAX_BATCH_SIZE: number;
export declare const BASE_RETRY_DELAY_MS: number;
export declare const MAX_RETRY_DELAY_MS: number;

export type SyncStatus = "idle" | "syncing" | "needs_login" | "retrying" | "offline";
export type AuthStatus = "unknown" | "authenticated" | "unauthenticated";

export interface UploaderState {
  syncStatus: SyncStatus;
  authStatus: AuthStatus;
  notice: string | null;
  uploadStates: Record<number, UploadStateRecord>;
}

export declare function buildUploadEventPayload(record: TapRecord): Record<string, unknown>;
export declare function extractConfirmedSeqs(
  body: unknown,
  expectedDeviceId: string,
  submittedSeqs: Set<number>,
): number[];
export declare function computeRetryDelayMs(attempt: number): number;

export declare class EventUploader {
  constructor(deps: {
    store: TapRecordStore;
    fetchImpl?: typeof fetch;
    isOnline?: () => boolean;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    onUpdate?: (snapshot: UploaderState) => void;
  });

  getState(): UploaderState;
  refreshStates(): Promise<void>;
  triggerSync(): Promise<void>;
  syncNow(): Promise<void>;
  onLoginSuccess(): Promise<void>;
  onLoggedOut(): void;
  destroy(): void;
}
