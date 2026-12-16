# HW-1 交接單 ｜ Rev.1 單板架構 G1-01

依 [交接範本](../templates/HANDOFF.md)。2026-12-16，硬體開發交審核工作者，韌體與機構接續會審。目標為可在腰間離線刷桿定位、至少六小時、回家插電自動同步，首板亦能獨立救援。

## 版本與範圍

- 分支 `role/hardware`，Worktree `C:/Users/88698/.codex/worktrees/golf-hardware/golf-tracker`。基準及交接時主線 `a895f69d70afca050c948cba6b0c466e66d7eae2`。
- 設計與會審提交 [651425e](https://github.com/golfamigo/golf-tracker/commit/651425ebbf3223515604e798f40ae26b0c3d8052)，[PR #2](https://github.com/golfamigo/golf-tracker/pull/2) 由 golfamigo 提至 main。後續交接提交只新增本單及入口連結，最新送審 SHA 以 PR head 為準。無另留未提交設計。
- PRD v1.1，hardware_pins 為 draft-phase-3，enclosure_dims 為 draft，API 1.1，事件欄位依基準。只新增 hardware/，不改 shared、他人目錄或主線。無原理圖定稿、佈局、採購、付款或部署。

## 完成項目與證據

| 項目 | 位置與結果 |
|---|---|
| 架構與需求 | [系統圖及 PRD、N16 對照](README.md)，單一自製主板搭配成品天線，四主件及八保留項均在 |
| 供料 | [BOM](BOM.md)，2026-12-16 公開頁查核及替代方向。電池供應商未公開即時件數，PCBA 實際可貼數待製造前重核 |
| 續航 | [估算](POWER.md)、[重算](energy.py)。1000 mAh 保護包，折減可用 704 mAh，6 h 名義 569.60、無休息 604.97 mAh。高負載三組不達建議 10% 餘裕。未實測 |
| 板級開發 | [量測、隔離、救援及 T1–T9](BRINGUP.md)，UART0 不依賴 USB 或應用程式 |
| 合約差異與會審 | [腳位申請](CR-PINS.md)、[機構申請](CR-ME.md)、[兩位授權唯讀 AI 子代理的逐項意見與裁決清單](REVIEW.md) |

## 驗證與門檻

- Windows、PowerShell、Python 3，單一前景指令鏈。`python -I hardware/energy.py` 計算與斷言通過。另以 Python 解析五份 JSON，核對兩份草案版本、17 個 null 欄位、兩條固定 USB 與兩個新增訊號、21 個 GPIO 唯一且不佔保留腳。F01–21、S0–5、M1–6、D1–12、T1–9、必要事件欄位、Markdown 表格與本機連結檢查通過。`git diff --check` 通過。
- 會審版本識別以提交內 LF 的 SHA-256 為準。CR-PINS 為 `9dd719a8ef304a4af8b6155045b4988bd5e61570f6a33f89a9933f4903c59887`，CR-ME 為 `9a904d5b8688cfb4aceb4a8dfe6dfef986571e5fd855dfb189f539e270693b59`。
- Graphify 雲端未列本庫，改以指定來源檔及 Git 差異核對。LCSC 直接讀取曾回 403，改查 JLCPCB 同料號公開料件頁，板外件另列來源。無實板及機構件，T1–T9、射頻、熱安全、試裝、USB 救援、續航全數未實測。未改韌體、軟體、CAD，未執行其建置或場測。本機未用 Docker。
- GitHub 在設計提交 651425e 的 Project checks、Enable reviewed merges 均成功，已排入自動合併，狀態 OPEN / REVIEW_REQUIRED。交接提交以 PR 最新檢查為準。未獲技術核准，無退件、無手動合併、無產品驗收。

## 接手順序

1. 審核工作者核對 PR 最新 SHA 及 hardware/ 範圍，依 REVIEW.md 裁決。先處理 M3 原框 3.5 mm 天線間距與 72 mm 對照案、D1 CDC 啟動時序、D4 低電 USB100 預充。維持 NFC 朝外、GNSS 朝上、Wi-Fi 下端及背側電池的共同方向，尚未定尺寸。
2. 韌體按 F02、S4 異議與其餘條件複核，機構按 M1–6 核最大公差、線槽、溫度探頭、天線及治具包絡。指定合約維護者另案先改 shared、版號及相容性測試，再同步實作。修改審查內容須送新版本。
3. 技術退件由硬體原角色修正。只有支出或改變產品承諾轉產品負責人。待審核、檢查及 GitHub 自動化合併後補登主線 SHA，該合併不授權製造。
