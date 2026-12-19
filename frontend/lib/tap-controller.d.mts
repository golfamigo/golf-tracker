import type { LocationNotice, LocationTracker } from "./location.mjs";
import type { TapRecord, TapRecordStore } from "./storage.mjs";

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
  isBusySaving: boolean;
  records: TapRecord[];
  totalCount: number;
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
