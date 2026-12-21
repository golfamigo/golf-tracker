import type { NdefReaderLike } from "./tap-controller.mjs";

export interface BindScannerError {
  code: string;
  title: string;
  detail: string;
}

export interface BindScannerState {
  status: "idle" | "starting" | "scanning" | "error";
  lastScannedUid: string | null;
  error: BindScannerError | null;
}

export declare class BindTagScanner {
  constructor(deps: {
    createNdefReader: () => NdefReaderLike | null;
    isSecureContext: boolean;
    onTagDetected?: (uid: string) => void;
    onStateChange?: (state: BindScannerState) => void;
  });

  getState(): BindScannerState;
  start(): Promise<void>;
  stop(): void;
  destroy(): void;
}
