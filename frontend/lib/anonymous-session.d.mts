export type Account = "owner" | "anon";

export const ACCOUNT_KEY: string;
export function readAccount(storage: Storage | null): Account | null;
export function rememberAccount(storage: Storage | null, value: Account): void;
export function ensureSession(options: {
  storage: Storage | null;
  hasUploaded: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<Account | null>;
