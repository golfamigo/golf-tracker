import type { LocationStatus } from "./location.mjs";
import type { ServerTagItem, TagBindingCacheEntry } from "./tags-client.mjs";

export declare const DB_NAME: string;
export declare const DB_VERSION: number;
export declare const STORE_NAME: string;
export declare const DEVICE_META_STORE: string;
export declare const UPLOAD_STATE_STORE: string;
export declare const TAG_CACHE_DB_NAME: string;
export declare const TAG_CACHE_DB_VERSION: number;
export declare const TAG_BINDINGS_STORE: string;
export declare const PHONE_DEVICE_ID_PATTERN: RegExp;

export interface TapRecordDraft {
  tag_uid: string;
  utc_time: string;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  location_status: LocationStatus;
  hdop: null;
  sats: null;
  battery_mv: null;
}

export interface TapRecord extends TapRecordDraft {
  readonly seq: number;
}

export interface UploadStateRecord {
  readonly seq: number;
  readonly device_id: string;
  readonly status: "pending" | "uploaded" | "failed";
  readonly uploaded_at?: string;
  readonly error_code?: number;
  readonly error_message?: string;
}

export interface TapRecordStore {
  readonly loadAll: () => Promise<readonly TapRecord[]>;
  readonly append: (draft: TapRecordDraft) => Promise<TapRecord>;
  readonly getOrCreateDeviceId?: () => Promise<string>;
  readonly loadUploadStates?: () => Promise<Record<number, UploadStateRecord>>;
  readonly bindPendingDeviceId?: (seqs: number[], deviceId: string) => Promise<void>;
  readonly markUploaded?: (
    entries: Array<{ seq: number; device_id: string; uploaded_at: string }>,
  ) => Promise<void>;
  readonly markUploadFailed?: (
    entries: Array<{
      seq: number;
      device_id: string;
      error_code: number;
      error_message: string;
    }>,
  ) => Promise<void>;
  readonly resetFailedUploadStates?: (seqs?: number[]) => Promise<number>;
}

export interface TagBindingsCache {
  readonly loadTagBindings: () => Promise<Record<string, TagBindingCacheEntry>>;
  readonly saveTagBindings: (
    tags: readonly ServerTagItem[] | Record<string, TagBindingCacheEntry>,
  ) => Promise<void>;
}

export declare function generatePhoneDeviceId(uuidFn?: () => string): string;

export declare function createIndexedDbTapStore(
  idb?: IDBFactory | null,
  options?: { generateUuid?: () => string },
): TapRecordStore;

export declare function clearLocalData(idb?: IDBFactory | null): Promise<void>;

export declare function createIndexedDbTagCache(
  idb?: IDBFactory | null,
): TagBindingsCache;

export declare function createMemoryTagCache(
  initialBindings?: Record<string, TagBindingCacheEntry>,
): TagBindingsCache;

export declare function createMemoryTapStore(
  backingRows?: TapRecord[],
  options?: {
    deviceId?: string;
    uploadStates?: Map<number, UploadStateRecord>;
  },
): TapRecordStore;
