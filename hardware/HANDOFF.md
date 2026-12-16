# HW-1c 交接單 ｜ C 案已選定，待 T9 放行

依 [交接範本](../templates/HANDOFF.md)。2026-12-17，硬體開發交審核工作者 jctixtw-star，機構與韌體接續。**產品負責人已選定 C 案，待 T9 實測放行。** 採 ESP32-S3-WROOM-1-N16 板載天線，PCB 68 × 44 × 1.6 mm，外殼 85 × 50 × 24 mm，含閉合背夾約厚 30 mm。成品尺寸為規格書估算，未實測。

## 版本與範圍

- `role/hardware` 專屬 Worktree。基準 [main@27ded51](https://github.com/golfamigo/golf-tracker/commit/27ded519df5ad9ebcf58cc0c44fd5c0c8e15177b) 已合入 [PR #3](https://github.com/golfamigo/golf-tracker/pull/3) 的三案比較。HW-1c R1 的 [主要提交 2efb24a](https://github.com/golfamigo/golf-tracker/commit/2efb24aa55a98cdf2306b0feee6272ea1815c58f) 由 golfamigo 以 [PR #4](https://github.com/golfamigo/golf-tracker/pull/4) 送往 main。後續提交只補此交接單，審核以最新提交為準。
- PRD v1.1、hardware_pins 為 draft-phase-3、enclosure_dims 為 draft，API 1.1 與事件欄位不變。僅修改 hardware/ 文件，未改 shared、韌體或 CAD。無原理圖定稿、佈局、下單或部署。

## 交付與驗收證據

| 項目 | 交付內容 | 尚待完成 |
|---|---|---|
| 產品決定 | [架構](README.md) 與 [M3](M3.md) 採 C。板載天線扣預算後距前壁 4.5、尾壁 5 mm，保留 A、B 退路 | 成品裝配、公差、散熱及射頻未實測 |
| T9 放行 | [BRINGUP](BRINGUP.md) 訂出 1 m、3 m 直視各平放及直立，完整 C 殼每組 10 次，每次 200 筆合成事件，四組須逐組通過全部六項 | 未實測。附逐次及分組統計、每組一次同板裸板或 A 尾腔對照。隔牆約 6 m 只記錄 |
| 合約差異 | [CR-HW-02](CR-ME.md) 僅提 C，列現況、擬議欄位、相容性及驗收順序。F01–21、S0–5 與 N16 八項不變 | 機構另案維護 enclosure_dims 並改版，硬體簽核同版 pcb 與電氣欄位後再同步設計與測試 |
| 跨域會審 | [HW-1c R1 會審](REVIEW.md) 記錄兩位獨立唯讀代理附條件同意送審，已分開天線尾空、一般周隙、應用層重試與 802.11 重傳 | 代理意見不代替審核工作者核准、機構維護者改版或硬體正式簽核 |

## 驗證與交接狀態

- Windows、PowerShell、Python 3，單一前景指令鏈。核對 T9 分組、六項數值與不等號、缺測及重測規則，並檢查五份 shared JSON、API 冪等鍵、機構草案與 C 尺寸推算、GPIO 及測試項、Markdown 表格與連結、公開路徑、Git 差異。檢查通過，涵蓋 9 份 Markdown、87 個相對連結及 6 份變更文件。結果只驗證文件與計算。
- 未執行韌體、軟體與 CAD 建置，本機未用 Docker。尚無實板、外殼及鏈路量測資料，T1–T9 均未實測。NFC 成品面 ≤1.5 mm、T8 六小時且餘量 ≥10%、USB 匯出、隔離及 UART0 救援均須另驗。
- 交接時未合入主線。僅 GitHub 在有效核准與適用檢查通過後自動合併，合併後另記主線提交。無另留的未提交設計成果。

## 接手順序與失敗處理

1. jctixtw-star 審查本次 T9 文件與 C 版 CR。機構維護者按核准範圍另案先改 shared 合約，提案合併不代表合約生效或實機放行。
2. 硬體與韌體依 T9 記錄逐筆持久 ACK、首次結果、耗時、RSSI、上行重傳與殼損失。RSSI 或重傳率缺失標「缺測」，不得通過。USB 匯出另測，不得抵銷 Wi-Fi 失敗。
3. 任一組未達，排除量測設定錯誤後該組可完整重測一次。仍未達即判 C 不通過，退回 A 或 B，尺寸變更重新交產品負責人決定。
