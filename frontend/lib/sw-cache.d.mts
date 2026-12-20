export declare const CACHE_NAME: string;
export declare const PRECACHE_URLS: readonly string[];

export declare function shouldHandleOfflineCache(
  requestUrl: string,
  method: string,
  swOrigin: string,
): boolean;

export declare function handleNetworkFirstFetch(params: {
  request: Request | string;
  cache: {
    put: (req: Request | string, res: Response) => Promise<void>;
    match: (req: Request | string) => Promise<Response | undefined>;
  };
  fetchImpl: (req: Request | string) => Promise<Response>;
  swOrigin: string;
}): Promise<Response>;
