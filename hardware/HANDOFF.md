# HW-1b 交接單 ｜ M3 由工程推導 PCB 尺寸

依 [交接範本](../templates/HANDOFF.md)。2026-12-17 硬體開發交審核工作者 jctixtw-star。維持 Rev.1 單板、離線刷桿定位、回家插線同步與獨立救援。撤回舊 M3 長度限制，60 × 38 僅為草案參考。產品負責人保留腰掛接受度決定權。

## 版本與範圍

- `role/hardware` 專屬 Worktree，基準 [main@5be0315](https://github.com/golfamigo/golf-tracker/commit/5be0315edc8018a476a7f4ff693b2aaedefcf309) 為 [PR #2](https://github.com/golfamigo/golf-tracker/pull/2) 的合併提交。審查版 H1b-R2 的設計與會審記錄在 [dc5c65c](https://github.com/golfamigo/golf-tracker/commit/dc5c65ccef18c202e24f33dad43e53e6e4a36ef4)。
- [PR #3](https://github.com/golfamigo/golf-tracker/pull/3) 由 golfamigo 提至 main，審核工作者於 [f31d88c 退回](https://github.com/golfamigo/golf-tracker/pull/3#pullrequestreview-6377767534)，要求補板載薄殼。H1b-R3 送審版本以 PR 最新提交為準。送審包無另外留在本機的未提交成果。退件時自動合併已排入並受阻，重新送審仍須有效核准與檢查通過，最新狀態以 PR 為準。
- PRD v1.1、hardware_pins 為 draft-phase-3、enclosure_dims 為 draft，事件與 API 不變。僅改 hardware/。無跨目錄修改、合約寫入、原理圖定稿、佈局、下單或部署。

## 完成項目與證據

| 項目 | 位置與結果 |
|---|---|
| 建議 | [三案尺寸與淨空推算](M3.md)、[1:1 A4 PDF](M3-size.pdf)、[同尺度輪廓](M3-size.svg)。單位 mm，皆為規格書估算，未實測。A 作對照，PCB 68 × 44 × 1.6，最大殼外形 95 × 54 × 37，含夾約厚 41。B 板 60 × 44 × 1.6，外形 85 × 50 × 24，含夾約厚 30。C 沿用 A 板和料價，外形與 B 相同，前壁及尾端扣預算後約 4.5、5，未放行 |
| 供料 | [BOM](BOM.md) 於 2026-12-17 查 JLCPCB，兩款 N16 及 B 的 AIWF017 均列有貨。天線 112 件，公開資料 2400–2500 MHz、1.65 dBi 一致。尚待交貨版、曲率與實裝驗證，並未鎖料 |
| 續航 | [電源假設](POWER.md) 與 [重算模型](energy.py)。1000 mAh 保護包折減後可用 704 mAh，六小時無休息用 604.97，餘 14.1%。三組高負載或低效率情境不滿足 10%，上限 633.6 mAh，實機須再驗 |
| 功能及合約 | [PRD 與 N16](README.md)、[腳位申請](CR-PINS.md)、[機構申請](CR-ME.md)、[會審及待決問題](REVIEW.md)。F01–21、S0–5 不變，三案保留原生 USB、UART0、各軌切離及 [T1–T9](BRINGUP.md) |

## 驗證及未完成事項

- Windows、PowerShell、Python 3，單一前景指令鏈。以下檢查通過，包括 `python -I hardware/energy.py`、五份 JSON、兩份草案版本、17 個 null 欄位、兩條固定 USB、兩個新增訊號、21 個 GPIO 無重複，並檢查事件欄位及 F/S/M/D/T 覆蓋。另核三案板面、三向淨空計算、線長、料價、SVG 結構與比例、表格、相對連結、公開檔案路徑及 Git 差異。另驗 A、B 原表與輪廓未改數值、A4 頁面尺寸、六個視圖、50 mm 標尺及 PDF 轉圖。差異均在 hardware/。
- Graphify 雲端未列本庫，改以指定檔案和 Git 差異核對。JLCPCB 詳頁直接查核，庫存可能變動。未改韌體、軟體或 CAD，未執行其建置，未用 Docker。
- 韌體唯讀代理對 H1b-R2 及 R3 無新增介面異議，原 USB 啟動、低電預充、喚醒及救援條件維持。
- [機構唯讀代理](REVIEW.md) 初次指出 B 跨板及貼面干涉，修訂平端蓋、線槽和收線方向後附條件同意送審。爬升僅餘 0.46，插頭、線長公差、卸力與拆裝仍待試樣。A 尾腔與肩部須驗三軸淨空。C 經機構複核附條件同意送審，確認裝卸不壓懸伸端、止口與線束不侵入仍待實件檢查。三案均未完成 CAD、公差模擬、試裝、熱、射頻、續航、腰掛、量測及救援實測。

## 接手順序

1. 審核工作者複審 H1b-R3。產品負責人以 1:1 外形試戴，PDF 按 100% 列印後先核 50 mm 標尺。開模、採購與製板均未授權。
2. 機構另案維護 enclosure_dims 與版本，硬體簽 pcb 及電氣欄位。硬體維護 hardware_pins、韌體共審，採 B 須先改 mcu 及天線資料。核准後先更版 shared，再同步設計與測試。
3. C 須由審核工作者在 T9 試前訂門檻，同一 A 板換 A/C 殼或等效遮擋，在家用 1 m 及 3 m 驗同步、吞吐、距離與重傳。未通過退 A 或 B。實板逐項驗 T1–T9，NFC 窗含公差逐點 ≤1.5 mm，六小時餘量 ≥10%。若失敗，回到對應電路、負載、電池窗與板框重算。僅 GitHub 可在有效核准與檢查通過後自動合併，合併後另記主線 SHA。
