import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";

export const metadata = { title: "Golf Tracker" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-Hant"><body>{children}</body></html>;
}
