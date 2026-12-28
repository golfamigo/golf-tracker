export interface LocatedCourses {
  status: "ready" | "not_found" | "unavailable";
  courses: { course_id: string; name: string; attribution?: string }[];
}

export const COURSE_CELLS_KEY: string;
export const LOCATE_TIMEOUT_MS: number;

export function cellKey(lat: number, lon: number): string;

export function createCourseLocator(options?: {
  storage?: Storage | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): { ensure(lat: number, lon: number): Promise<LocatedCourses> };
