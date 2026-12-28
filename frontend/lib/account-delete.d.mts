export function clearLocalSettings(storage: Storage | null): void;
export function deleteMyData(options: {
  storage: Storage | null;
  fetchImpl?: typeof fetch;
  clearData?: () => Promise<void>;
  timeoutMs?: number;
}): Promise<"done" | "server_failed" | "local_failed">;
