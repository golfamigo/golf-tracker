export declare const CACHE_PREFIX: string;
export declare const ACTIVE_CACHE_NAME: string;
export declare const NAVIGATE_TIMEOUT_MS: number;

export declare function shouldHandleOfflineCache(
  requestUrl: string,
  method: string,
  swOrigin: string,
): boolean;

export declare function isStaticAssetUrl(requestUrl: string): boolean;

export declare function extractStaticAssetsFromHtml(html: string): string[];

export declare function syncShellFromRoot(params: {
  cache: {
    put: (req: Request | string, res: Response) => Promise<void>;
    match: (req: Request | string) => Promise<Response | undefined>;
    keys?: () => Promise<readonly (Request | string)[]>;
    delete?: (req: Request | string) => Promise<boolean>;
  };
  fetchImpl: (req: Request | string, init?: RequestInit) => Promise<Response>;
  rootUrl?: string;
  rootResponse?: Response | null;
}): Promise<{ rootUrl: string; assetUrls: string[] }>;

export declare function handleSwFetch(params: {
  request: Request | string;
  cache: {
    put: (req: Request | string, res: Response) => Promise<void>;
    match: (req: Request | string) => Promise<Response | undefined>;
    keys?: () => Promise<readonly (Request | string)[]>;
    delete?: (req: Request | string) => Promise<boolean>;
  };
  fetchImpl: (req: Request | string, init?: RequestInit) => Promise<Response>;
  swOrigin: string;
  navigateTimeoutMs?: number;
  waitUntil?: (promise: Promise<unknown>) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): Promise<Response>;
