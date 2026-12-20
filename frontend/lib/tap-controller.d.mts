import type { LocationNotice, LocationTracker } from "./location.mjs";
import type { TapRecord, TapRecordStore, UploadStateRecord } from "./storage.mjs";
import type { AuthStatus, EventUploader, SyncStatus } from "./uploader.mjs";

export type ScanStatus = "idle" | "starting" | "scanning" | "error";

export interface FeedbackBanner {
  kind: "success" | "error" | "info";
  code: string;
  title: string;
  detail: string;
}

export interface TapControllerState {
  status: ScanStatus;
  isLoaded: boolean;
  loadError: boolean;
  isBusySaving: boolean;
  records: TapRecord[];
  totalCount: number;
  uploadStates: Record<number, UploadStateRecord>;
  uploadedCount: number;
  pendingCount: number;
  failedCount: number;
  syncStatus: SyncStatus;
  authStatus: AuthStatus;
  syncNotice: string | null;
  banner: FeedbackBanner | null;
  locationNotice: LocationNotice | null;
}

export interface NdefReaderLike {
  scan(options?: { signal?: AbortSignal }): Promise<void>;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export declare class TapController {
  constructor(deps: {
    store: TapRecordStore;
    createNdefReader: () => NdefReaderLike | null;
    isSecureContext: boolean;
    locationTracker?: LocationTracker;
    uploader?: EventUploader;
    requestPersistentStorage?: (() => Promise<boolean> | boolean) | null;
    now?: () => number;
    onStateChange?: (state: TapControllerState) => void;
  });

  getState(): TapControllerState;
  init(): Promise<void>;
  startScanning(): Promise<void>;
  stopScanning(): void;
  destroy(): void;
  waitForPendingSaves(): Promise<void>;
}
