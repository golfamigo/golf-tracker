import type { Metadata, Viewport } from "next";
import "./globals.css";
import TimeZoneCookie from "../components/TimeZoneCookie";

export const metadata: Metadata = {
  title: "Golf Tracker · NFC 刷標籤紀錄",
  description: "以 Android Chrome 刷 NFC 標籤並在本機保存擊球感應紀錄",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#022c22",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant">
      <body className="antialiased">
        <TimeZoneCookie />
        {children}
      </body>
    </html>
  );
}
