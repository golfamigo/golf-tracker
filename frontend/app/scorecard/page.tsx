import type { Metadata } from "next";
import { Suspense } from "react";
import ScorecardWorkspace from "../../components/ScorecardWorkspace";

export const metadata: Metadata = {
  title: "成績 · Golf Tracker",
  description: "檢視自動分洞球局清單、成績卡、待確認建議與單洞擊球紀錄",
};

export default function ScorecardPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-stone-100 text-stone-950 p-5">
          <div className="max-w-lg mx-auto bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-700">
            正在載入成績頁面…
          </div>
        </main>
      }
    >
      <ScorecardWorkspace />
    </Suspense>
  );
}
