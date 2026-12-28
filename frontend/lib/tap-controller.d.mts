import type { LocationNotice, LocationTracker } from "./location.mjs";
import type {
  TagBindingsCache,
  TapRecord,
  TapRecordStore,
  UploadStateRecord,
} from "./storage.mjs";
import type { TagBindingCacheEntry, TagsListFetchResult } from "./tags-client.mjs";
import type { AuthStatus, EventUploader, SyncStatus } from "./uploader.mjs";

export type ScanStatus = "idle" | "starting" | "scanning" | "error";

export interface FeedbackBanner {
  kind: "success" | "warning" | "error" | "info";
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
  tagBindings: Record<string, TagBindingCacheEntry>;
  uploadedCount: number;
  pendingCount: number;
  failedCount: number;
  syncStatus: SyncStatus;
  authStatus: AuthStatus;
  syncNotice: string | null;
  banner: FeedbackBanner | null;
  locationNotice: LocationNotice | null;
  /** 按鍵記桿中；燈號由按鍵區顯示 */
  manualActive: boolean;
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
    tagCache?: TagBindingsCache | null;
    fetchTags?: (() => Promise<TagsListFetchResult>) | null;
    requestPersistentStorage?: (() => Promise<boolean> | boolean) | null;
    now?: () => number;
    onStateChange?: (state: TapControllerState) => void;
  });

  getState(): TapControllerState;
  init(): Promise<void>;
  refreshTagBindings(): Promise<void>;
  startScanning(): Promise<void>;
  stopScanning(): void;
  startManualRecording(): void;
  stopManualRecording(): void;
  resumeManualRecording(): void;
  recordManualTap(tagUid: string): void;
  destroy(): void;
  waitForPendingSaves(): Promise<void>;
}
