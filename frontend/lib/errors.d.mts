export interface UserFacingMessage {
  code: string;
  title: string;
  detail: string;
}

export declare function getErrorMessage(code: string): UserFacingMessage;
export declare function classifyNfcStartError(error: unknown): UserFacingMessage;
export declare function classifyStorageError(error: unknown): UserFacingMessage;
export declare function describeLocationStatus(status: string): string;
