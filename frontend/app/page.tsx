import maplibre from "maplibre-gl/package.json";

export default function Home() {
  return (
    <main className="min-h-screen bg-emerald-950 text-lime-50 grid place-content-center gap-5 p-8">
      <p className="font-mono tracking-widest text-lime-300">SCOPE A / 01</p>
      <h1 className="text-5xl font-semibold tracking-tight">Hello Golf Tracker</h1>
      <p>離線擊球紀錄與空間分析系統</p>
      <small className="text-emerald-200">MapLibre GL JS {maplibre.version} · 尚未載入圖資</small>
    </main>
  );
}
