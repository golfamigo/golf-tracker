import { classifyNfcStartError, getErrorMessage } from "./errors.mjs";
import { normalizeTagUid } from "./uid.mjs";

/**
 * 「我的球桿」頁專用之純感應綁定控制器：
 * - 與 TapController、TapRecordStore、EventUploader 完全隔離，絕不產生任何擊球紀錄或上傳事件。
 * - 離開頁面或呼叫 stop()/destroy() 即立刻中止感應並移除事件監聽。
 */
export class BindTagScanner {
  /**
   * @param {{
   *   createNdefReader: () => any,
   *   isSecureContext: boolean,
   *   onTagDetected?: (uid: string) => void,
   *   onStateChange?: (state: any) => void,
   * }} deps
   */
  constructor(deps) {
    this.createNdefReader = deps.createNdefReader;
    this.isSecureContext = deps.isSecureContext;
    this.onTagDetected = deps.onTagDetected ?? null;
    this.onStateChange = deps.onStateChange ?? null;

    /** @type {AbortController | null} */
    this._abortController = null;
    /** @type {any} */
    this._activeReader = null;
    /** @type {((event: any) => void) | null} */
    this._boundReadingHandler = null;
    /** @type {(() => void) | null} */
    this._boundReadingErrorHandler = null;

    this.state = {
      status: "idle",
      lastScannedUid: null,
      error: null,
    };
  }

  getState() {
    return { ...this.state };
  }

  async start() {
    if (this.state.status === "starting" || this.state.status === "scanning") {
      return;
    }

    if (!this.isSecureContext) {
      const err = getErrorMessage("NFC_INSECURE_CONTEXT");
      this.state = { ...this.state, status: "error", error: err };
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
      this.state = { ...this.state, status: "error", error: err };
      this._emit();
      return;
    }

    this.state = { ...this.state, status: "starting", error: null };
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
      scanPromise = reader.scan({ signal: controller.signal });
    } catch (error) {
      this._cleanup();
      this.state = {
        ...this.state,
        status: "error",
        error: classifyNfcStartError(error),
      };
      this._emit();
      return;
    }

    try {
      await scanPromise;
      if (this._abortController !== controller) {
        return;
      }
      this.state = { ...this.state, status: "scanning", error: null };
      this._emit();
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      this._cleanup();
      this.state = {
        ...this.state,
        status: "error",
        error: classifyNfcStartError(error),
      };
      this._emit();
    }
  }

  stop() {
    this._cleanup();
    this.state = {
      ...this.state,
      status: "idle",
      error: null,
    };
    this._emit();
  }

  destroy() {
    this.stop();
  }

  /** @param {any} event */
  _handleReading(event) {
    const normalized = normalizeTagUid(event?.serialNumber);
    if (!normalized.ok) {
      this.state = {
        ...this.state,
        error: getErrorMessage(normalized.code),
      };
      this._emit();
      return;
    }
    this.state = {
      ...this.state,
      lastScannedUid: normalized.uid,
      error: null,
    };
    this._emit();
    if (this.onTagDetected) {
      this.onTagDetected(normalized.uid);
    }
  }

  _handleReadingError() {
    this.state = {
      ...this.state,
      error: getErrorMessage("NFC_READ_ERROR"),
    };
    this._emit();
  }

  _cleanup() {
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
