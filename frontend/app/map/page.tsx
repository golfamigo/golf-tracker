import { Suspense } from "react";
import MapWorkspace from "../../components/MapWorkspace";

export default function MapPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-stone-100 text-stone-950">
          <header className="bg-emerald-950 text-white px-4 py-4 shadow-md">
            <p className="text-xs font-semibold tracking-wider text-emerald-300">
              Golf Tracker
            </p>
            <h1 className="text-2xl font-bold tracking-tight mt-0.5">衛星地圖</h1>
          </header>
          <div className="max-w-3xl mx-auto px-4 py-6">
            <div className="bg-white rounded-2xl p-6 border border-stone-200 text-base text-stone-700">
              正在載入衛星地圖…
            </div>
          </div>
        </main>
      }
    >
      <MapWorkspace />
    </Suspense>
  );
}
