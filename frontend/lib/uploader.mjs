export const MAX_BATCH_SIZE = 100;
export const BASE_RETRY_DELAY_MS = 2_000;
export const MAX_RETRY_DELAY_MS = 60_000;
export const UPLOAD_TIMEOUT_MS = 20_000;
export const LOGIN_TIMEOUT_MS = 15_000;
export const EVENTS_TIMEOUT_MS = 15_000;

/**
 * 帶逾時與外部中止支援的 fetch + 回應內容讀取包裝：
 * 計時器與 AbortController 一路涵蓋到回應內容（如 response.json()）讀取完成，
 * 避免標頭已送達但內容停住時永久卡住或無法中止。
 *
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {{
 *   timeoutMs: number,
 *   controller?: AbortController,
 *   readBody?: (response: Response) => Promise<any>,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} options
 */
export async function fetchJsonWithTimeout(fetchImpl, url, init, options) {
  const controller = options.controller ?? new AbortController();
  const setTimer = options.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => globalThis.clearTimeout(handle));
  const readBody = options.readBody ?? ((res) => (res.ok ? res.json() : Promise.resolve(null)));
  let timedOut = false;

  const makeAbortError = () =>
    timedOut
      ? Object.assign(new Error("Request timed out"), { name: "TimeoutError" })
      : Object.assign(new Error("Request aborted"), { name: "AbortError" });

  const raceWithAbort = (promise) => {
    if (controller.signal.aborted) {
      return Promise.reject(makeAbortError());
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        reject(makeAbortError());
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(promise).then(
        (value) => {
          controller.signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          controller.signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };

  const timer = setTimer(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch {
      // Ignore abort errors on timeout.
    }
  }, options.timeoutMs);

  try {
    const response = await raceWithAbort(
      fetchImpl(url, {
        ...init,
        signal: controller.signal,
      }),
    );
    const body = await raceWithAbort(readBody(response));
    return { response, body };
  } catch (error) {
    if (timedOut) {
      throw Object.assign(new Error("Request timed out"), { name: "TimeoutError" });
    }
    throw error;
  } finally {
    try {
      clearTimer(timer);
    } catch {
      // Ignore timer cleanup errors.
    }
  }
}

/**
 * 帶逾時與外部中止支援的 fetch 包裝（供不需讀回應內文的登入請求使用）。
 *
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {{
 *   timeoutMs: number,
 *   controller?: AbortController,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} options
 */
export async function fetchWithTimeout(fetchImpl, url, init, options) {
  const { response } = await fetchJsonWithTimeout(fetchImpl, url, init, {
    ...options,
    readBody: () => Promise.resolve(null),
  });
  return response;
}

/**
 * 載入伺服器事件清單分頁（逾時涵蓋標頭與 JSON 內容讀取）。
 *
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   beforeId?: number | null,
 *   limit?: number,
 *   timeoutMs?: number,
 *   controller?: AbortController,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} [options]
 */
export async function fetchEventsPage(options = {}) {
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const limit = options.limit ?? 50;
  const timeoutMs = options.timeoutMs ?? EVENTS_TIMEOUT_MS;
  const qs = new URLSearchParams({ limit: String(limit) });
  if (options.beforeId !== null && options.beforeId !== undefined) {
    qs.set("before_id", String(options.beforeId));
  }

  try {
    const { response, body } = await fetchJsonWithTimeout(
      fetchImpl,
      `/api/v1/events?${qs.toString()}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      {
        timeoutMs,
        controller: options.controller,
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
        readBody: (res) => (res.ok ? res.json() : Promise.resolve(null)),
      },
    );

    if (response.status === 401) {
      return { kind: "unauthenticated" };
    }
    if (!response.ok) {
      return {
        kind: "http_error",
        status: response.status,
        message: "載入事件清單失敗，請稍後重試。",
      };
    }
    if (!body || !Array.isArray(body.items) || typeof body.total !== "number") {
      return {
        kind: "http_error",
        status: response.status,
        message: "伺服器回傳格式異常，請稍後重試。",
      };
    }
    return {
      kind: "ok",
      data: {
        items: body.items,
        total: body.total,
        next_before_id: body.next_before_id ?? null,
      },
    };
  } catch (error) {
    const isTimeout =
      typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "TimeoutError";
    if (isTimeout) {
      return {
        kind: "timeout",
        message: "連線逾時，無法載入事件清單，請檢查網路後重試。",
      };
    }
    return {
      kind: "network_error",
      message: "無法連線至伺服器，請檢查網路狀態後重試。",
    };
  }
}

/**
 * 依事件清單請求結果更新畫面狀態：
 * 初始載入失敗或逾時時切換至 error（顯示無法連線與重試按鈕），絕不停留在 loading。
 *
 * @param {{
 *   authState: "loading" | "authenticated" | "unauthenticated" | "error",
 *   items: any[],
 *   total: number,
 *   nextBeforeId: number | null,
 *   errorMessage: string | null,
 * }} prevState
 * @param {any} result
 * @param {{ append?: boolean }} [options]
 */
export function reduceEventsLoadState(prevState, result, options = {}) {
  const append = Boolean(options.append);
  if (result.kind === "unauthenticated") {
    return {
      authState: "unauthenticated",
      items: [],
      total: 0,
      nextBeforeId: null,
      errorMessage: null,
    };
  }
  if (result.kind === "ok") {
    let nextItems = result.data.items;
    if (append) {
      const seen = new Set(prevState.items.map((row) => row.id));
      nextItems = [...prevState.items];
      for (const row of result.data.items) {
        if (!seen.has(row.id)) {
          nextItems.push(row);
        }
      }
    }
    return {
      authState: "authenticated",
      items: nextItems,
      total: result.data.total,
      nextBeforeId: result.data.next_before_id ?? null,
      errorMessage: null,
    };
  }
  return {
    ...prevState,
    authState: prevState.authState === "authenticated" ? "authenticated" : "error",
    errorMessage: result.message,
  };
}

/**
 * 將本機 tap_records 轉成符合 shared/event_schema.json 的事件 payload。
 * location_status 僅留手機本機，絕不上傳。
 *
 * @param {any} record
 */
export function buildUploadEventPayload(record) {
  const hasLocation =
    typeof record.lat === "number" &&
    Number.isFinite(record.lat) &&
    typeof record.lon === "number" &&
    Number.isFinite(record.lon);

  return {
    boot_id: 0,
    seq: Number(record.seq),
    uptime_ms: null,
    utc_time: record.utc_time,
    tag_uid: record.tag_uid,
    lat: hasLocation ? record.lat : null,
    lon: hasLocation ? record.lon : null,
    accuracy_m:
      hasLocation && typeof record.accuracy_m === "number" && Number.isFinite(record.accuracy_m)
        ? record.accuracy_m
        : null,
    hdop: null,
    sats: null,
    battery_mv: null,
  };
}

/**
 * 嚴格比對伺服器 ACK：只採計本次送出且 device_id、boot_id=0、seq 全數吻合之確認。
 *
 * @param {any} body
 * @param {string} expectedDeviceId
 * @param {Set<number>} submittedSeqs
 * @returns {number[]}
 */
export function extractConfirmedSeqs(body, expectedDeviceId, submittedSeqs) {
  if (!body || typeof body !== "object") {
    return [];
  }
  if (body.device_id !== expectedDeviceId) {
    return [];
  }
  if (!Array.isArray(body.ack)) {
    return [];
  }

  /** @type {Set<number>} */
  const confirmed = new Set();
  for (const item of body.ack) {
    if (!item || typeof item !== "object") {
      continue;
    }
    if (item.boot_id !== 0) {
      continue;
    }
    if (typeof item.seq !== "number" || !Number.isInteger(item.seq)) {
      continue;
    }
    if (!submittedSeqs.has(item.seq)) {
      continue;
    }
    confirmed.add(item.seq);
  }
  return [...confirmed].sort((a, b) => a - b);
}

/**
 * @param {number} attempt
 */
export function computeRetryDelayMs(attempt) {
  const safeAttempt = Math.max(1, attempt);
  const raw = BASE_RETRY_DELAY_MS * Math.pow(2, safeAttempt - 1);
  return Math.min(MAX_RETRY_DELAY_MS, raw);
}

/**
 * 第 2 步手機端自動補傳引擎：
 * - 上傳請求具 20 秒逾時，逾時視為可重試；online 與手動補傳可中止卡住的請求並重送。
 * - 按 device_id 分組、每批依 seq 由小到大送出（最多 100 筆）。
 * - 只把本次送出且在合法 ACK 內的鍵標記已上傳。
 * - 400/409 拆小批次隔離問題筆，問題筆保留並可由使用者觸發重試（不動原始紀錄）。
 * - 401 標記「請重新登入」並停止自動重試，待登入後自動續傳。
 * - 503/網路錯誤以指數退避自動重試；絕不阻擋刷卡落盤。
 */
export class EventUploader {
  /**
   * @param {{
   *   store: any,
   *   fetchImpl?: typeof fetch,
   *   isOnline?: () => boolean,
   *   now?: () => number,
   *   uploadTimeoutMs?: number,
   *   setTimer?: (fn: () => void, ms: number) => any,
   *   clearTimer?: (handle: any) => void,
   *   onUpdate?: (snapshot: any) => void,
   * }} deps
   */
  constructor(deps) {
    this.store = deps.store;
    this.fetchImpl =
      deps.fetchImpl ??
      ((...args) => globalThis.fetch(...args));
    this.isOnline =
      deps.isOnline ??
      (() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
    this.now = deps.now ?? (() => Date.now());
    this.uploadTimeoutMs = deps.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS;
    this.setTimer = deps.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => globalThis.clearTimeout(handle));
    this.onUpdate = deps.onUpdate ?? null;

    this._syncing = false;
    this._activeSyncPromise = null;
    this._activeAbortController = null;
    this._abortedForRestart = false;
    this._rerunRequested = false;
    this._retryAttempt = 0;
    this._retryTimer = null;
    this._destroyed = false;

    this.state = {
      syncStatus: "idle",
      authStatus: "unknown",
      notice: null,
      uploadStates: {},
    };
  }

  getState() {
    return {
      ...this.state,
      uploadStates: { ...this.state.uploadStates },
    };
  }

  async refreshStates() {
    if (typeof this.store.loadUploadStates === "function") {
      const uploadStates = await this.store.loadUploadStates();
      this.state = {
        ...this.state,
        uploadStates,
      };
      this._emit();
    }
  }

  /**
   * 觸發補傳。若傳入 { abortInFlight: true }（例如 online 恢復或使用者按「立即補傳」），
   * 會立即中止目前可能卡住的請求並重新送出。
   *
   * @param {{ abortInFlight?: boolean }} [options]
   */
  triggerSync(options = {}) {
    if (this._destroyed) {
      return Promise.resolve();
    }
    this._clearRetryTimer();
    if (options.abortInFlight && this._syncing) {
      this._retryAttempt = 0;
      this._rerunRequested = true;
      this._abortedForRestart = true;
      if (this._activeAbortController) {
        try {
          this._activeAbortController.abort();
        } catch {
          // Ignore abort errors.
        }
      }
      return this._activeSyncPromise ?? this.syncNow();
    }
    return this.syncNow();
  }

  /**
   * 將標記為異常（failed）的紀錄狀態重設為待上傳並重新送出，絕不改動原始 tap_records。
   *
   * @param {number[]} [seqs]
   */
  async retryFailed(seqs) {
    if (this._destroyed) {
      return;
    }
    if (typeof this.store.resetFailedUploadStates === "function") {
      await this.store.resetFailedUploadStates(seqs);
      await this.refreshStates();
    }
    return this.triggerSync({ abortInFlight: true });
  }

  onLoginSuccess() {
    this._retryAttempt = 0;
    this._clearRetryTimer();
    this.state = {
      ...this.state,
      authStatus: "authenticated",
      syncStatus: "idle",
      notice: null,
    };
    this._emit();
    return this.triggerSync({ abortInFlight: true });
  }

  onLoggedOut() {
    this._clearRetryTimer();
    if (this._activeAbortController) {
      try {
        this._activeAbortController.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    this.state = {
      ...this.state,
      authStatus: "unauthenticated",
      syncStatus: "needs_login",
      notice: "已登出。刷標籤仍會存在手機，重新登入後自動補傳。",
    };
    this._emit();
  }

  destroy() {
    this._destroyed = true;
    this._clearRetryTimer();
    if (this._activeAbortController) {
      try {
        this._activeAbortController.abort();
      } catch {
        // Ignore abort errors.
      }
      this._activeAbortController = null;
    }
  }

  syncNow() {
    if (this._destroyed) {
      return Promise.resolve();
    }
    if (this._syncing && this._activeSyncPromise) {
      this._rerunRequested = true;
      return this._activeSyncPromise;
    }

    this._syncing = true;
    this._rerunRequested = false;
    this._clearRetryTimer();

    const run = this._runSyncLoop().finally(() => {
      this._syncing = false;
      this._activeSyncPromise = null;
    });
    this._activeSyncPromise = run;
    return run;
  }

  async _runSyncLoop() {
    do {
      this._rerunRequested = false;
      this._abortedForRestart = false;
      await this._runSingleSyncPass();
    } while (
      this._rerunRequested &&
      !this._destroyed &&
      this.state.syncStatus !== "needs_login"
    );
  }

  async _runSingleSyncPass() {
    try {
      const [records, uploadStates, currentDeviceId] = await Promise.all([
        this.store.loadAll(),
        typeof this.store.loadUploadStates === "function"
          ? this.store.loadUploadStates()
          : Promise.resolve({}),
        typeof this.store.getOrCreateDeviceId === "function"
          ? this.store.getOrCreateDeviceId()
          : Promise.resolve(""),
      ]);

      this.state = {
        ...this.state,
        uploadStates: { ...uploadStates },
      };

      const pending = records.filter((rec) => {
        const st = uploadStates[rec.seq];
        return !st || st.status === "pending";
      });

      if (pending.length === 0) {
        this._retryAttempt = 0;
        if (this.state.syncStatus !== "needs_login") {
          this.state = {
            ...this.state,
            syncStatus: "idle",
            notice: null,
          };
        }
        this._emit();
        return;
      }

      if (!this.isOnline()) {
        this.state = {
          ...this.state,
          syncStatus: "offline",
          notice: "目前沒有網路，紀錄已保存在手機，恢復連線後將自動補傳。",
        };
        this._emit();
        return;
      }

      const unboundSeqs = pending
        .filter((rec) => !uploadStates[rec.seq]?.device_id)
        .map((rec) => rec.seq);
      if (unboundSeqs.length > 0 && typeof this.store.bindPendingDeviceId === "function") {
        await this.store.bindPendingDeviceId(unboundSeqs, currentDeviceId);
        for (const seq of unboundSeqs) {
          uploadStates[seq] = {
            seq,
            device_id: currentDeviceId,
            status: "pending",
          };
        }
      }

      /** @type {Map<string, any[]>} */
      const groups = new Map();
      for (const rec of pending) {
        const devId = uploadStates[rec.seq]?.device_id || currentDeviceId;
        if (!groups.has(devId)) {
          groups.set(devId, []);
        }
        groups.get(devId).push(rec);
      }

      this.state = {
        ...this.state,
        syncStatus: "syncing",
        notice: "正在補傳紀錄…",
        uploadStates: { ...uploadStates },
      };
      this._emit();

      let needsLogin = false;
      let hadTransientFailure = false;
      let restarted = false;

      for (const [deviceId, groupRecords] of groups.entries()) {
        groupRecords.sort((a, b) => Number(a.seq) - Number(b.seq));
        for (let offset = 0; offset < groupRecords.length; offset += MAX_BATCH_SIZE) {
          const chunk = groupRecords.slice(offset, offset + MAX_BATCH_SIZE);
          const result = await this._uploadChunk(deviceId, chunk, uploadStates);
          if (result === "restarted") {
            restarted = true;
            break;
          }
          if (result === "needs_login") {
            needsLogin = true;
            break;
          }
          if (result === "retryable_error") {
            hadTransientFailure = true;
            break;
          }
        }
        if (restarted || needsLogin || hadTransientFailure) {
          break;
        }
      }

      if (restarted) {
        return;
      }

      if (needsLogin) {
        this._retryAttempt = 0;
        this.state = {
          ...this.state,
          authStatus: "unauthenticated",
          syncStatus: "needs_login",
          notice: "請重新登入",
          uploadStates: { ...uploadStates },
        };
        this._emit();
        return;
      }

      if (hadTransientFailure) {
        this._retryAttempt += 1;
        const delayMs = computeRetryDelayMs(this._retryAttempt);
        const seconds = Math.round(delayMs / 1000);
        this.state = {
          ...this.state,
          syncStatus: "retrying",
          notice: `目前無法連上伺服器，將於 ${seconds} 秒後自動重試（紀錄已安全保存在手機）。`,
          uploadStates: { ...uploadStates },
        };
        this._emit();
        this._scheduleRetry(delayMs);
        return;
      }

      this._retryAttempt = 0;
      this.state = {
        ...this.state,
        authStatus: "authenticated",
        syncStatus: "idle",
        notice: null,
        uploadStates: { ...uploadStates },
      };
      this._emit();
    } catch {
      if (this._abortedForRestart) {
        return;
      }
      this._retryAttempt += 1;
      const delayMs = computeRetryDelayMs(this._retryAttempt);
      this.state = {
        ...this.state,
        syncStatus: "retrying",
        notice: `補傳暫時失敗，將於 ${Math.round(delayMs / 1000)} 秒後自動重試。`,
      };
      this._emit();
      this._scheduleRetry(delayMs);
    }
  }

  /**
   * @param {string} deviceId
   * @param {any[]} chunk
   * @param {Record<number, any>} uploadStates
   * @returns {Promise<"ok" | "needs_login" | "retryable_error" | "restarted">}
   */
  async _uploadChunk(deviceId, chunk, uploadStates) {
    const submittedSeqs = new Set(chunk.map((item) => Number(item.seq)));
    const payload = {
      device_id: deviceId,
      events: chunk.map(buildUploadEventPayload),
    };

    const controller = new AbortController();
    this._activeAbortController = controller;

    let response;
    let body = null;
    try {
      const result = await fetchJsonWithTimeout(
        this.fetchImpl,
        "/api/v1/events",
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
        {
          timeoutMs: this.uploadTimeoutMs,
          controller,
          setTimer: this.setTimer,
          clearTimer: this.clearTimer,
          readBody: (res) => (res.status === 200 ? res.json() : Promise.resolve(null)),
        },
      );
      response = result.response;
      body = result.body;
    } catch {
      if (this._abortedForRestart) {
        return "restarted";
      }
      return "retryable_error";
    } finally {
      if (this._activeAbortController === controller) {
        this._activeAbortController = null;
      }
    }

    if (response.status === 401) {
      return "needs_login";
    }

    if (response.status === 200) {
      const confirmedSeqs = extractConfirmedSeqs(body, deviceId, submittedSeqs);
      if (confirmedSeqs.length > 0) {
        const uploadedAt = new Date(this.now()).toISOString();
        const entries = confirmedSeqs.map((seq) => ({
          seq,
          device_id: deviceId,
          uploaded_at: uploadedAt,
        }));
        if (typeof this.store.markUploaded === "function") {
          await this.store.markUploaded(entries);
        }
        for (const entry of entries) {
          uploadStates[entry.seq] = Object.freeze({
            ...entry,
            status: "uploaded",
          });
        }
        this.state = {
          ...this.state,
          authStatus: "authenticated",
          uploadStates: { ...uploadStates },
        };
        this._emit();
      }

      if (confirmedSeqs.length < submittedSeqs.size) {
        return "retryable_error";
      }
      return "ok";
    }

    if (response.status === 400 || response.status === 409) {
      if (chunk.length > 1) {
        const mid = Math.floor(chunk.length / 2);
        const leftResult = await this._uploadChunk(
          deviceId,
          chunk.slice(0, mid),
          uploadStates,
        );
        if (leftResult !== "ok") {
          return leftResult;
        }
        return this._uploadChunk(deviceId, chunk.slice(mid), uploadStates);
      }

      const badRecord = chunk[0];
      const failEntry = {
        seq: Number(badRecord.seq),
        device_id: deviceId,
        error_code: response.status,
        error_message:
          response.status === 409
            ? "此筆與伺服器既有紀錄內容衝突，已保留於本機"
            : "此筆資料格式遭伺服器拒絕，已保留於本機",
      };
      if (typeof this.store.markUploadFailed === "function") {
        await this.store.markUploadFailed([failEntry]);
      }
      uploadStates[failEntry.seq] = Object.freeze({
        ...failEntry,
        status: "failed",
      });
      this.state = {
        ...this.state,
        uploadStates: { ...uploadStates },
      };
      this._emit();
      return "ok";
    }

    return "retryable_error";
  }

  /** @param {number} delayMs */
  _scheduleRetry(delayMs) {
    if (this._destroyed) {
      return;
    }
    this._clearRetryTimer();
    this._retryTimer = this.setTimer(() => {
      this._retryTimer = null;
      void this.syncNow();
    }, delayMs);
  }

  _clearRetryTimer() {
    if (this._retryTimer !== null) {
      try {
        this.clearTimer(this._retryTimer);
      } catch {
        // Ignore clearTimer errors.
      }
      this._retryTimer = null;
    }
  }

  _emit() {
    if (this.onUpdate) {
      this.onUpdate(this.getState());
    }
  }
}
