import { buttonBinding } from "./club-buttons.mjs";
import {
  classifyNfcStartError,
  classifyStorageError,
  describeLocationStatus,
  getErrorMessage,
} from "./errors.mjs";
import { formatAccuracyMeters, LocationTracker } from "./location.mjs";
import { buildBindingsMap, resolveTagDisplay } from "./tags-client.mjs";
import { normalizeTagUid } from "./uid.mjs";

/**
 * @param {readonly any[]} records
 * @param {Record<number, any>} uploadStates
 */
function summarizeUploadCounts(records, uploadStates) {
  let uploadedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;

  for (const record of records) {
    const status = uploadStates[record.seq]?.status ?? "pending";
    if (status === "uploaded") {
      uploadedCount += 1;
    } else if (status === "failed") {
      failedCount += 1;
    } else {
      pendingCount += 1;
    }
  }

  return { uploadedCount, pendingCount, failedCount };
}

/**
 * 刷標籤頁核心狀態控制器（與瀏覽器全域解耦，便於自動化測試）。
 * 紅線遵守：
 * - 不做防連發，每次 reading 事件都寫入一筆新紀錄。
 * - 刷到當下只同步取手上已有的新鮮定位，沒有就立刻存無定位，絕不等待新定位請求。
 * - 先落盤成功（store.append resolve），才更新清單與顯示成功，再非阻塞觸發背景補傳。
 * - 上傳、登入或網路失敗絕不阻擋或延遲刷卡存檔。
 * - 存檔後絕不回頭補改位置；不提供刪除或清空方法。
 */
export class TapController {
  /**
   * @param {{
   *   store: any,
   *   createNdefReader: () => any,
   *   isSecureContext: boolean,
   *   locationTracker?: LocationTracker,
   *   uploader?: any,
   *   tagCache?: { loadTagBindings: () => Promise<Record<string, any>>, saveTagBindings: (tags: any) => Promise<void> } | null,
   *   fetchTags?: (() => Promise<any>) | null,
   *   requestPersistentStorage?: (() => Promise<boolean> | boolean) | null,
   *   now?: () => number,
   *   onStateChange?: (state: any) => void,
   * }} deps
   */
  constructor(deps) {
    this.store = deps.store;
    this.createNdefReader = deps.createNdefReader;
    this.isSecureContext = deps.isSecureContext;
    this.uploader = deps.uploader ?? null;
    this.tagCache = deps.tagCache ?? null;
    this.fetchTags = deps.fetchTags ?? null;
    this.requestPersistentStorage = deps.requestPersistentStorage ?? null;
    this.now = deps.now ?? (() => Date.now());
    this.onStateChange = deps.onStateChange ?? null;
    this.locationTracker =
      deps.locationTracker ??
      new LocationTracker({
        geolocation: null,
        now: this.now,
      });

    this.locationTracker.onStatusChange = (notice) => {
      this.state = {
        ...this.state,
        locationNotice: notice,
      };
      this._emit();
    };

    if (this.uploader) {
      this.uploader.onUpdate = (uploadSnap) => {
        const nextStates = { ...uploadSnap.uploadStates };
        const counts = summarizeUploadCounts(this.state.records, nextStates);
        this.state = {
          ...this.state,
          uploadStates: nextStates,
          ...counts,
          syncStatus: uploadSnap.syncStatus,
          authStatus: uploadSnap.authStatus,
          syncNotice: uploadSnap.notice,
        };
        this._emit();
      };
    }

    /** @type {AbortController | null} */
    this._abortController = null;
    /** @type {any} */
    this._activeReader = null;
    /** @type {((event: any) => void) | null} */
    this._boundReadingHandler = null;
    /** @type {(() => void) | null} */
    this._boundReadingErrorHandler = null;
    this._saveQueue = Promise.resolve();
    this._pendingSaves = 0;
    this._manualActive = false;
    this._tagRefreshSeq = 0;
    this._appliedTagSeq = 0;

    this.state = {
      status: "idle",
      isLoaded: false,
      loadError: false,
      isBusySaving: false,
      records: [],
      totalCount: 0,
      uploadStates: {},
      tagBindings: {},
      uploadedCount: 0,
      pendingCount: 0,
      failedCount: 0,
      syncStatus: "idle",
      authStatus: "unknown",
      syncNotice: null,
      banner: null,
      locationNotice: null,
      manualActive: false,
    };
  }

  getState() {
    return {
      ...this.state,
      records: [...this.state.records],
      uploadStates: { ...this.state.uploadStates },
      tagBindings: { ...this.state.tagBindings },
    };
  }

  async init() {
    try {
      const records = await this.store.loadAll();
      const uploadStates =
        typeof this.store.loadUploadStates === "function"
          ? await this.store.loadUploadStates()
          : {};
      const counts = summarizeUploadCounts(records, uploadStates);
      this.state = {
        ...this.state,
        isLoaded: true,
        loadError: false,
        records: [...records],
        totalCount: records.length,
        uploadStates: { ...uploadStates },
        ...counts,
      };
      this._emit();

      if (this.uploader) {
        void this.uploader.triggerSync();
      }
      // 獨立載入本機名稱快取與伺服器名稱：失敗或沒有回應絕不影響紀錄顯示、刷卡與補傳
      if (this.tagCache) {
        void this._loadLocalTagCache();
      }
      if (this.fetchTags) {
        void this.refreshTagBindings();
      }
    } catch (error) {
      const classified = classifyStorageError(error);
      const fallback = getErrorMessage("STORAGE_LOAD_FAILED");
      this.state = {
        ...this.state,
        isLoaded: true,
        loadError: true,
        banner: {
          kind: "error",
          code: classified.code === "STORAGE_FAILED" ? fallback.code : classified.code,
          title: classified.code === "STORAGE_FAILED" ? fallback.title : classified.title,
          detail: classified.code === "STORAGE_FAILED" ? fallback.detail : classified.detail,
        },
      };
      this._emit();
    }
  }

  async startScanning() {
    if (this.state.status === "starting" || this.state.status === "scanning") {
      return;
    }

    if (!this.isSecureContext) {
      const err = getErrorMessage("NFC_INSECURE_CONTEXT");
      this.state = {
        ...this.state,
        status: "error",
        banner: { kind: "error", ...err },
      };
      this._emit();
      return;
    }

    let reader;
    try {
      reader = this.createNdefReader();
    } catch {
      reader = null;
    }

    if (!reader || typeof reader.scan !== "function") {
      const err = getErrorMessage("NFC_UNSUPPORTED");
      this.state = {
        ...this.state,
        status: "error",
        banner: { kind: "error", ...err },
      };
      this._emit();
      return;
    }

    this.state = {
      ...this.state,
      status: "starting",
      banner: {
        kind: "info",
        code: "NFC_STARTING",
        title: "正在啟動 NFC 感應…",
        detail: "如果跳出權限視窗，請點選「允許」。",
      },
    };
    this._emit();

    const controller = new AbortController();
    const onReading = (event) => this._handleReading(event);
    const onReadingError = () => this._handleReadingError();

    this._abortController = controller;
    this._activeReader = reader;
    this._boundReadingHandler = onReading;
    this._boundReadingErrorHandler = onReadingError;

    reader.addEventListener("reading", onReading);
    reader.addEventListener("readingerror", onReadingError);

    let scanPromise;
    try {
      // 必須在使用者點擊事件當下立刻呼叫 scan()，避免 Chrome user activation 失效。
      scanPromise = reader.scan({ signal: controller.signal });
    } catch (error) {
      this._cleanupReader();
      const classified = classifyNfcStartError(error);
      this.state = {
        ...this.state,
        status: "error",
        banner: { kind: "error", ...classified },
      };
      this._emit();
      return;
    }

    // 請求持久化儲存，降低瀏覽器自動清理風險；即使被拒絕或失敗也不影響刷卡。
    if (typeof this.requestPersistentStorage === "function") {
      Promise.resolve()
        .then(() => this.requestPersistentStorage?.())
        .catch(() => false);
    }

    // 按鍵記桿已在定位時不重啟，避免丟掉手上的定位
    if (!this._manualActive) {
      this.locationTracker.start();
    }

    try {
      await scanPromise;
      if (this._abortController !== controller) {
        return;
      }
      this.state = {
        ...this.state,
        status: "scanning",
        banner: {
          kind: "info",
          code: "NFC_SCANNING",
          title: "感應已開啟，請碰標籤",
          detail: "把手機背面靠近 NFC 標籤就會自動記錄，不用再按開始。",
        },
      };
      this._emit();
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      this._cleanupReader();
      if (!this._manualActive) {
        this.locationTracker.stop();
      }
      const classified = classifyNfcStartError(error);
      this.state = {
        ...this.state,
        status: "error",
        locationNotice: this._manualActive ? this.state.locationNotice : null,
        banner: { kind: "error", ...classified },
      };
      this._emit();
    }
  }

  stopScanning() {
    this._cleanupReader();
    if (!this._manualActive) {
      this.locationTracker.stop();
    }
    this.state = {
      ...this.state,
      status: "idle",
      locationNotice: this._manualActive ? this.state.locationNotice : null,
      banner:
        this.state.banner && this.state.banner.kind === "info"
          ? null
          : this.state.banner,
    };
    this._emit();
  }

  /** 按鍵記桿：只開背景定位，不需要 NFC。 */
  startManualRecording() {
    if (this._manualActive) {
      return;
    }
    this._manualActive = true;
    this.state = { ...this.state, manualActive: true };
    this._emit();
    if (this.state.status !== "starting" && this.state.status !== "scanning") {
      this.locationTracker.start();
    }
    if (typeof this.requestPersistentStorage === "function") {
      Promise.resolve()
        .then(() => this.requestPersistentStorage?.())
        .catch(() => false);
    }
  }

  stopManualRecording() {
    this._manualActive = false;
    this.state = { ...this.state, manualActive: false };
    if (this.state.status !== "starting" && this.state.status !== "scanning") {
      this.locationTracker.stop();
      this.state = { ...this.state, locationNotice: null };
    }
    this._emit();
  }

  /** 手機解鎖或切回頁面時重新要定位。 */
  resumeManualRecording() {
    if (this._manualActive) {
      this.locationTracker.start();
    }
  }

  /**
   * 按下球桿按鍵：與刷標籤走同一條存檔路徑（先存手機、不等定位、背景上傳）。
   * @param {string} tagUid
   */
  recordManualTap(tagUid) {
    this._handleReading({ serialNumber: tagUid });
  }

  destroy() {
    this._manualActive = false;
    this.stopScanning();
    this.uploader?.destroy?.();
  }

  /**
   * 獨立從專屬 IndexedDB 讀取本機名稱快取：
   * - 失敗或卡住絕不影響紀錄載入、刷卡與補傳。
   * - 若伺服器最新名稱已先到達，舊快取不得覆蓋畫面。
   */
  async _loadLocalTagCache() {
    if (!this.tagCache || typeof this.tagCache.loadTagBindings !== "function") {
      return;
    }
    try {
      const cached = await this.tagCache.loadTagBindings();
      if (this._appliedTagSeq > 0) {
        return;
      }
      if (cached && typeof cached === "object") {
        this.state = {
          ...this.state,
          tagBindings: { ...cached },
        };
        this._emit();
      }
    } catch {
      // Name cache failure must only affect name display, never records or tapping.
    }
  }

  /**
   * 背景重新抓取貼紙名稱並快取至手機：
   * - 較早發出的請求不得覆蓋較新的結果。
   * - 先更新畫面，再非阻塞寫入快取（寫入失敗或卡住不影響畫面與刷卡）。
   */
  async refreshTagBindings() {
    if (typeof this.fetchTags !== "function") {
      return;
    }
    this._tagRefreshSeq += 1;
    const requestSeq = this._tagRefreshSeq;
    try {
      const result = await this.fetchTags();
      if (!result || result.kind !== "ok" || !Array.isArray(result.tags)) {
        return;
      }
      if (requestSeq < this._appliedTagSeq) {
        return;
      }
      this._appliedTagSeq = requestSeq;
      const nextMap = buildBindingsMap(result.tags);
      this.state = {
        ...this.state,
        tagBindings: nextMap,
      };
      this._emit();

      if (this.tagCache && typeof this.tagCache.saveTagBindings === "function") {
        void Promise.resolve()
          .then(() => this.tagCache.saveTagBindings(result.tags))
          .catch(() => {
            // Ignore cache write errors; UI already shows latest names.
          });
      }
    } catch {
      // Never block or surface disruptive errors during background name sync.
    }
  }

  waitForPendingSaves() {
    return this._saveQueue;
  }

  /** @param {any} event */
  _handleReading(event) {
    const tapTimeMs = this.now();
    const utcTime = new Date(tapTimeMs).toISOString();
    const normalized = normalizeTagUid(event?.serialNumber);

    if (!normalized.ok) {
      const err = getErrorMessage(normalized.code);
      this.state = {
        ...this.state,
        banner: { kind: "error", ...err },
      };
      this._emit();
      return;
    }

    // 刷到當下立刻同步擷取手上已有的新鮮定位，不等待新的定位請求。
    const loc = this.locationTracker.getCurrentSnapshot();
    const draft = {
      tag_uid: normalized.uid,
      utc_time: utcTime,
      lat: loc.lat,
      lon: loc.lon,
      accuracy_m: loc.accuracy_m,
      location_status: loc.location_status,
      hdop: null,
      sats: null,
      battery_mv: null,
    };

    this._pendingSaves += 1;
    this.state = {
      ...this.state,
      isBusySaving: true,
    };
    this._emit();

    const task = async () => {
      try {
        const saved = await this.store.append(draft);

        const nextRecords = [saved, ...this.state.records];
        const nextUploadStates = {
          ...this.state.uploadStates,
          [saved.seq]: this.state.uploadStates[saved.seq] ?? {
            seq: saved.seq,
            status: "pending",
          },
        };
        const counts = summarizeUploadCounts(nextRecords, nextUploadStates);
        const locationSummary =
          saved.lat !== null && saved.lon !== null && saved.accuracy_m !== null
            ? `已記下位置（誤差 ±${formatAccuracyMeters(saved.accuracy_m)} 公尺）`
            : `無定位（${describeLocationStatus(saved.location_status)}），紀錄已安全存檔`;

        const resolved = resolveTagDisplay(saved.tag_uid, this.state.tagBindings);
        const tagLabel = resolved.isBound && resolved.displayName
          ? buttonBinding(saved.tag_uid)
            ? resolved.displayName
            : `${resolved.displayName}（${saved.tag_uid}）`
          : `未綁定貼紙 ${saved.tag_uid}`;

        const banner = resolved.isDisabled
          ? {
              kind: "warning",
              code: "TAP_SAVED_DISABLED_TAG",
              title: `已記錄成功（第 ${saved.seq} 筆）— 提醒：這張貼紙已停用`,
              detail: `${tagLabel} 已停用，仍會正常記錄；如需繼續使用可至「我的球桿」恢復・${locationSummary}`,
            }
          : {
              kind: "success",
              code: "TAP_SAVED",
              title: `已記錄成功（第 ${saved.seq} 筆）`,
              detail: `${tagLabel}・${locationSummary}`,
            };

        this.state = {
          ...this.state,
          records: nextRecords,
          totalCount: nextRecords.length,
          uploadStates: nextUploadStates,
          ...counts,
          banner,
        };

        // 先落盤並顯示成功後，再背景非阻塞補傳（失敗不影響刷卡存檔）
        if (this.uploader) {
          void this.uploader.triggerSync();
        }
      } catch (error) {
        const classified = classifyStorageError(error);
        this.state = {
          ...this.state,
          banner: { kind: "error", ...classified },
        };
      } finally {
        this._pendingSaves = Math.max(0, this._pendingSaves - 1);
        this.state = {
          ...this.state,
          isBusySaving: this._pendingSaves > 0,
        };
        this._emit();
      }
    };

    this._saveQueue = this._saveQueue.then(task, task);
  }

  _handleReadingError() {
    const err = getErrorMessage("NFC_READ_ERROR");
    this.state = {
      ...this.state,
      banner: { kind: "error", ...err },
    };
    this._emit();
  }

  _cleanupReader() {
    if (this._abortController) {
      try {
        this._abortController.abort();
      } catch {
        // Ignore abort errors on cleanup.
      }
      this._abortController = null;
    }
    if (this._activeReader) {
      if (this._boundReadingHandler && typeof this._activeReader.removeEventListener === "function") {
        this._activeReader.removeEventListener("reading", this._boundReadingHandler);
      }
      if (
        this._boundReadingErrorHandler &&
        typeof this._activeReader.removeEventListener === "function"
      ) {
        this._activeReader.removeEventListener("readingerror", this._boundReadingErrorHandler);
      }
      this._activeReader = null;
      this._boundReadingHandler = null;
      this._boundReadingErrorHandler = null;
    }
  }

  _emit() {
    if (this.onStateChange) {
      this.onStateChange(this.getState());
    }
  }
}
