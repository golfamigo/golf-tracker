/**
 * 第 4 步衛星地圖點位調整控制器（純邏輯、可獨立單元測試）。
 *
 * 職責：
 * - 管理每筆事件的「上次成功確認狀態」（lastConfirmedById），儲存失敗時精準回滾至上次成功狀態。
 * - 快速連續拖曳／操作同一點位時，以最後一次送出為準，自動中止或忽略過期的舊回應。
 * - 示範模式下完全在記憶體更新，絕不觸發任何 API 請求。
 */

import { applyInMemoryAdjustment } from "./map-demo-data.mjs";

export function createMapAdjustmentManager({
  isDemoMode = false,
  postAdjustment,
} = {}) {
  /** @type {Map<number, any>} */
  const lastConfirmedById = new Map();
  /** @type {Map<number, number>} */
  const seqById = new Map();
  /** @type {Map<number, AbortController>} */
  const controllerById = new Map();

  function seedConfirmedEvents(events) {
    lastConfirmedById.clear();
    abortAll();
    for (const ev of events) {
      if (ev && typeof ev.id === "number") {
        lastConfirmedById.set(ev.id, { ...ev });
      }
    }
  }

  function abortAll() {
    for (const ctrl of controllerById.values()) {
      try {
        ctrl.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    controllerById.clear();
  }

  function getLastConfirmed(eventId) {
    const found = lastConfirmedById.get(eventId);
    return found ? { ...found } : null;
  }

  /**
   * 送出一筆點位調整（move / reset / hide / show）。
   * 回傳：
   * - { kind: "ok", event, superseded: false }
   * - { kind: "superseded" }
   * - { kind: "unauthenticated", message, rolledBackEvent }
   * - { kind: "error", message, rolledBackEvent, retryRequest: { eventId, payload } }
   */
  async function submit({ event, payload, onOptimistic }) {
    const eventId = event.id;
    if (!lastConfirmedById.has(eventId)) {
      lastConfirmedById.set(eventId, { ...event });
    }

    const nextSeq = (seqById.get(eventId) ?? 0) + 1;
    seqById.set(eventId, nextSeq);

    const prevController = controllerById.get(eventId);
    if (prevController) {
      try {
        prevController.abort();
      } catch {
        // Ignore abort errors on superseded request.
      }
      controllerById.delete(eventId);
    }

    let optimisticEvent;
    try {
      optimisticEvent = applyInMemoryAdjustment(event, payload);
    } catch (err) {
      return {
        kind: "error",
        message: err instanceof Error ? err.message : "無法調整此點位",
        rolledBackEvent: getLastConfirmed(eventId) ?? event,
        retryRequest: null,
      };
    }

    if (typeof onOptimistic === "function") {
      onOptimistic(optimisticEvent);
    }

    // 示範模式絕不呼叫任何 /api/
    if (isDemoMode) {
      lastConfirmedById.set(eventId, { ...optimisticEvent });
      return {
        kind: "ok",
        event: optimisticEvent,
        superseded: false,
      };
    }

    if (typeof postAdjustment !== "function") {
      const rolledBack = getLastConfirmed(eventId) ?? event;
      return {
        kind: "error",
        message: "儲存介面尚未就緒",
        rolledBackEvent: rolledBack,
        retryRequest: { eventId, payload },
      };
    }

    const controller = new AbortController();
    controllerById.set(eventId, controller);

    try {
      const result = await postAdjustment({ eventId, payload, controller });

      // 若已有更新的操作取代本次送出，靜默忽略舊回應
      if (seqById.get(eventId) !== nextSeq) {
        return { kind: "superseded" };
      }

      if (result.kind === "aborted") {
        return { kind: "superseded" };
      }

      if (result.kind === "ok") {
        lastConfirmedById.set(eventId, { ...result.event });
        return {
          kind: "ok",
          event: result.event,
          superseded: false,
        };
      }

      const rolledBackEvent = getLastConfirmed(eventId) ?? event;
      if (result.kind === "unauthenticated") {
        return {
          kind: "unauthenticated",
          message: result.message,
          rolledBackEvent,
        };
      }

      return {
        kind: "error",
        message: result.message || "儲存失敗，點位已回到上次成功位置。",
        rolledBackEvent,
        retryRequest: { eventId, payload },
      };
    } finally {
      if (controllerById.get(eventId) === controller) {
        controllerById.delete(eventId);
      }
    }
  }

  return {
    seedConfirmedEvents,
    getLastConfirmed,
    submit,
    abortAll,
  };
}
