import type { ClubCategory } from "./club-catalog.mjs";

export declare const TAGS_TIMEOUT_MS: number;

export type TagStatus = "active" | "disabled" | "unbound";
export type TagKind = "club" | "penalty";

export interface TagBindingCacheEntry {
  readonly tag_uid: string;
  readonly status: "active" | "disabled";
  readonly tag_kind: TagKind | null;
  readonly club_code: string | null;
  readonly display_name: string | null;
  readonly club_category: ClubCategory | null;
  readonly updated_at: string | null;
}

export interface ServerTagItem {
  readonly tag_uid: string;
  readonly status: TagStatus;
  readonly tag_kind: TagKind | null;
  readonly club_code: string | null;
  readonly display_name: string | null;
  readonly club_category: ClubCategory | null;
  readonly event_count: number;
  readonly updated_at: string | null;
}

export interface ResolvedTagDisplay {
  readonly isBound: boolean;
  readonly isDisabled: boolean;
  readonly isPenalty: boolean;
  readonly displayName: string | null;
  readonly clubCategory: ClubCategory | null;
  readonly status: TagStatus;
}

export type TagsListFetchResult =
  | { kind: "ok"; tags: ServerTagItem[] }
  | { kind: "unauthenticated" }
  | { kind: "timeout"; message: string }
  | { kind: "network_error"; message: string }
  | { kind: "http_error"; status: number; message: string };

export type TagSaveFetchResult =
  | {
      kind: "ok";
      tag: ServerTagItem;
      deactivated_tag_uids: string[];
      changed: boolean;
    }
  | { kind: "unauthenticated" }
  | { kind: "timeout"; message: string }
  | { kind: "network_error"; message: string }
  | { kind: "http_error"; status: number; message: string };

export type TagToggleFetchResult =
  | { kind: "ok"; tag: ServerTagItem; changed: boolean }
  | { kind: "unauthenticated" }
  | { kind: "timeout"; message: string }
  | { kind: "network_error"; message: string }
  | { kind: "http_error"; status: number; message: string };

export declare function buildBindingsMap(
  tags: readonly ServerTagItem[],
): Record<string, TagBindingCacheEntry>;

export declare function resolveTagDisplay(
  tagUid: string,
  bindingsMap: Record<string, TagBindingCacheEntry> | null | undefined,
): ResolvedTagDisplay;

export declare function findDuplicateActiveClubs(
  tags: readonly ServerTagItem[],
  target: { targetUid: string; displayName: string },
): ServerTagItem[];

export declare function fetchTagsList(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<TagsListFetchResult>;

export declare function saveTagBinding(options: {
  tagUid: string;
  payload: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<TagSaveFetchResult>;

export declare function deactivateTag(options: {
  tagUid: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<TagToggleFetchResult>;

export declare function reactivateTag(options: {
  tagUid: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  controller?: AbortController;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<TagToggleFetchResult>;
