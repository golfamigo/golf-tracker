export type ClubCategory = "wood" | "hybrid" | "iron" | "wedge" | "putter";

export interface BuiltinClub {
  readonly code: string;
  readonly name: string;
  readonly category: ClubCategory;
  readonly sort_order: number;
  readonly button_uid: string;
}

export declare const CLUB_CATALOG: {
  readonly version: string;
  readonly categories: readonly ClubCategory[];
  readonly category_labels: Record<ClubCategory, string>;
  readonly penalty_button_uid: string;
  readonly penalty_types: readonly {
    readonly code: "water" | "ob" | "lost" | "hazard";
    readonly name: string;
    readonly button_uid: string;
    readonly strokes: number;
  }[];
  readonly clubs: readonly BuiltinClub[];
};

export declare const CLUB_CATEGORIES: readonly ClubCategory[];
export declare const CATEGORY_LABELS: Record<ClubCategory, string>;
export declare const BUILTIN_CLUBS: readonly BuiltinClub[];
export declare const CLUBS_BY_CODE: Record<string, BuiltinClub>;
export declare const PENALTY_DISPLAY_NAME: string;
export declare const MAX_CUSTOM_CLUB_NAME_LENGTH: number;

export declare function validateCustomClubName(
  rawName: string,
): { ok: true; name: string } | { ok: false; message: string };
