import type { TapRecord, TapRecordStore, UploadStateRecord } from "./storage.mjs";

export declare const MAX_BATCH_SIZE: number;
export declare const BASE_RETRY_DELAY_MS: number;
export declare const MAX_RETRY_DELAY_MS: number;
export declare const UPLOAD_TIMEOUT_MS: number;
export declare const LOGIN_TIMEOUT_MS: number;
export declare const EVENTS_TIMEOUT_MS: number;

export type SyncStatus = "idle" | "syncing" | "needs_login" | "retrying" | "offline";
export type AuthStatus = "unknown" | "authenticated" | "unauthenticated";

export interface UploaderState {
  syncStatus: SyncStatus;
  authStatus: AuthStatus;
  notice: string | null;
  uploadStates: Record<number, UploadStateRecord>;
}

export declare function fetchJsonWithTimeout<T = unknown>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options: {
    timeoutMs: number;
    controller?: AbortController;
    readBody?: (response: Response) => Promise<T>;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  },
): Promise<{ response: Response; body: T }>;

export declare function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options: {
    timeoutMs: number;
    controller?: AbortController;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  },
): Promise<Response>;

export type EventsAuthState = "loading" | "authenticated" | "unauthenticated" | "error";

export interface EventsPageData<TItem = unknown> {
  items: TItem[];
  total: number;
  next_before_id: number | null;
}

export type EventsFetchResult<TItem = unknown> =
  | { kind: "ok"; data: EventsPageData<TItem> }
  | { kind: "unauthenticated" }
  | { kind: "timeout"; message: string }
  | { kind: "network_error"; message: string }
  | { kind: "http_error"; status: number; message: string };

export interface EventsLoadState<TItem = unknown> {
  authState: EventsAuthState;
  items: TItem[];
  total: number;
  nextBeforeId: number | null;
  errorMessage: string | null;
}

export declare function fetchEventsPage<TItem = unknown>(options?: {
  fetchImpl?: typeof fetch;
  beforeId?: number | null;
  limit?: number;
  timeoutMs?: number;
  controller?: AbortController;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<EventsFetchResult<TItem>>;

export declare function reduceEventsLoadState<TItem = unknown>(
  prevState: EventsLoadState<TItem>,
  result: EventsFetchResult<TItem>,
  options?: { append?: boolean },
): EventsLoadState<TItem>;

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
    uploadTimeoutMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    onUpdate?: (snapshot: UploaderState) => void;
  });

  getState(): UploaderState;
  refreshStates(): Promise<void>;
  triggerSync(options?: { abortInFlight?: boolean }): Promise<void>;
  retryFailed(seqs?: number[]): Promise<void>;
  syncNow(): Promise<void>;
  onLoginSuccess(): Promise<void>;
  onLoggedOut(): void;
  destroy(): void;
}
