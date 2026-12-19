import type { LocationStatus } from "./location.mjs";

export declare const DB_NAME: string;
export declare const DB_VERSION: number;
export declare const STORE_NAME: string;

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

export interface TapRecordStore {
  readonly loadAll: () => Promise<readonly TapRecord[]>;
  readonly append: (draft: TapRecordDraft) => Promise<TapRecord>;
}

export declare function createIndexedDbTapStore(
  idb?: IDBFactory | null,
): TapRecordStore;

export declare function createMemoryTapStore(
  backingRows?: TapRecord[],
): TapRecordStore;
