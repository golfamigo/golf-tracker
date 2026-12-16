# HW-1 交接單 ｜ Rev.1 單板架構 G1-01

依 [交接範本](../templates/HANDOFF.md)。2026-12-17 退件修訂，硬體開發交審核工作者，韌體與機構接續會審。目標為可在腰間離線刷桿定位、至少六小時、回家插電自動同步，首板亦能獨立救援。

## 版本與範圍

- `role/hardware` 專屬 Worktree。基準及交接時主線 `a895f69d70afca050c948cba6b0c466e66d7eae2`。
- [PR #2](https://github.com/golfamigo/golf-tracker/pull/2) 由 golfamigo 提至 main。初版設計 `651425e`，首次送審 `86133f6`。本次依 [2026-12-17 退回意見](https://github.com/golfamigo/golf-tracker/pull/2#pullrequestreview-6376539583) 修訂，複審以 PR 最新 head 為準。
- PRD v1.1，hardware_pins 為 draft-phase-3，enclosure_dims 為 draft，API 1.1，事件欄位依基準。只新增 hardware/，不改 shared、他人目錄或主線。無原理圖定稿、佈局、採購、付款或部署。

## 完成項目與證據

| 項目 | 位置與結果 |
|---|---|
| 架構與需求 | [系統圖及 PRD、N16 對照](README.md)，單一自製主板搭配成品天線，四主件及八保留項均在 |
| 供料 | [BOM](BOM.md) 列 2026-12-16 初查及 12-17 兩種 N16 模組與外接天線補查。1U 有庫存，候選天線 JLCPCB 無庫存且增益資料不一致。電池件數未公開，採購前重核 |
| 續航 | [估算](POWER.md)、[重算](energy.py)。1000 mAh 保護包，折減可用 704 mAh，6 h 名義 569.60、無休息 604.97 mAh。高負載三組不達建議 10% 餘裕。未實測 |
| 板級開發 | [量測、隔離、救援及 T1–T9](BRINGUP.md)，UART0 不依賴 USB 或應用程式 |
| 合約差異與會審 | [腳位申請](CR-PINS.md)、[機構申請](CR-ME.md)、[兩位授權唯讀 AI 子代理的逐項意見與裁決清單](REVIEW.md) |

## 驗證與門檻

- Windows、PowerShell、Python 3，單一前景指令鏈。`python -I hardware/energy.py` 計算與斷言通過。另以 Python 解析五份 JSON，核對兩份草案版本、17 個 null 欄位、兩條固定 USB 與兩個新增訊號、21 個 GPIO 唯一且不佔保留腳。F01–21、S0–5、M1–6、D1–12、T1–9、必要事件欄位、Markdown 表格與本機連結檢查通過。`git diff --check` 通過。
- 初次代理會審對應首次送審版。本次更新 F13、USB 時序、低電預充、M3 比較與審核欄。已檢查本版 hardware/ 公開檔案不含本機絕對路徑。
- Graphify 雲端未列本庫，改以指定來源檔及 Git 差異核對。LCSC 直接讀取曾回 403，改查 JLCPCB 同料號公開料件頁，板外件另列來源。無實板及機構件，T1–T9、射頻、熱安全、試裝、USB 救援、續航全數未實測。未改韌體、軟體、CAD，未執行其建置或場測。本機未用 Docker。
- 審核工作者 jctixtw-star 在 `86133f6` 肯定架構方向，因公開文件含私人路徑、裁決尚未落檔而 Request changes。已移除該路徑，依裁決修訂並重送。自動合併已排入，退件阻擋合併，最新檢查與核准狀態見 PR。未手動合併，未產品驗收。

## 接手順序

1. 審核工作者複審最新提交的公開文件、M3、D1–D12、合約分工及差異範圍。M3 先在 60 mm 完整殼與電池比較 WROOM-1 及 WROOM-1U 的家用 RSSI、重傳率。兩案皆不達才提 72 mm，由產品負責人決定尺寸變更。
2. 硬體維護 hardware_pins，韌體共審 F13 的 SA0 接 I、0x19 與 F02/S4。先判 VBUS，再註冊 CDC 與唯讀 MSC，最後啟 USB。D± 各留 0 Ω 斷點。低電先硬體欠壓延遲與預充，MCU 限次退避，無主機不升檔。機構維護 enclosure_dims，硬體簽 pcb 及電氣欄位。兩合約另案先改 shared 並帶版本，再同步實作。
3. 首批依 T8 分軌量測。六小時超過 633.6 mAh 依 D11 處理。支出或產品承諾改變交產品負責人。GitHub 自動化合併後補登主線 SHA，合併不授權製造。
