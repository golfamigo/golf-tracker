"use client";

import { useState } from "react";
import { deleteMyData } from "../lib/account-delete.mjs";
import { useLang } from "./useLang";

/** 只給免登入帳號：兩段確認後永久刪除伺服器與本機資料。 */
export default function DeleteMyData() {
  const { t } = useLang();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"server_failed" | "local_failed" | null>(null);

  const run = async () => {
    setBusy(true);
    setProblem(null);
    const result = await deleteMyData({ storage: window.localStorage });
    if (result === "done") {
      window.location.reload();
      return;
    }
    setProblem(result);
    setBusy(false);
  };

  return (
    <section className="space-y-2 text-sm">
      {!confirming ? (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="min-h-[44px] font-semibold text-red-800 underline underline-offset-4 cursor-pointer"
        >
          {t("刪除我的全部資料")}
        </button>
      ) : (
        <div className="rounded-2xl border border-red-300 bg-red-50 px-3.5 py-3 space-y-3">
          <p className="font-bold text-red-950">
            {t("會永久刪掉伺服器和這支手機上你的擊球紀錄、成績和球桿設定，刪了就救不回來。")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={run}
              disabled={busy}
              className="min-h-[44px] px-4 rounded-xl bg-red-700 text-white font-bold cursor-pointer disabled:opacity-60"
            >
              {t(busy ? "刪除中…" : "確定永久刪除")}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setProblem(null);
              }}
              disabled={busy}
              className="min-h-[44px] px-4 rounded-xl bg-stone-200 text-stone-900 font-semibold cursor-pointer"
            >
              {t("取消")}
            </button>
          </div>
          {problem && (
            <p role="alert" className="font-semibold text-red-900">
              {t(
                problem === "server_failed"
                  ? "刪除沒有完成。請確認網路後再按一次。"
                  : "伺服器的資料已刪除，但這支手機上的紀錄沒清乾淨。請到瀏覽器設定清除本網站資料。",
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
