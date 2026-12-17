# HW-4 ｜ 佈局前複核

2026-12-17，基準 main@001ed07，C 案，hardware_pins 2.0.0、enclosure_dims 2.0.0。沿用 [G2 裁決](https://github.com/golfamigo/golf-tracker/pull/5)，依 HW-4 與 ME-1a 更新側鍵。以下是規格書估算與編輯器檢查，未實測。G2 舊紀錄描述當時送審版本，現版差異以本頁及新版輸出為準。

| 項目 | 原廠依據與設計 | 檢查結果 |
|---|---|---|
| SW1 | [Panasonic EVQPUL02K](https://industry.panasonic.com/global/en/products/control/switch/light-touch/number/evqpul02k) 與[型錄第 3 頁](https://mediap.industry.panasonic.eu/assets/imported/industrial.panasonic.com/ac/cdn/e/control/switch/light-touch/catalog/sw_lt_eng_smalls_side.pdf#page=3)。側推 1.6 N，行程 0.30 mm，1.65 mm 名義高度，保留 1.95 mm。供電 3.3 V、閉合約 33 µA，高於 10 µA。C79175 查詢日 2026-12-17 庫存 5449 | 依圖 1/3 同側接 M，2/4 接 SW_KEY，R86 到 GPIO4。對正原廠推桿朝下視圖修正庫左右對稱端子編號，兩組電氣功能不變。定位柱孔 Ø0.75、中心距 2.75 mm。抽樣先驗未按開路、按下導通 |
| D1/2/4/5 | [TECH PUBLIC PESD5V0X1UB-P 第 1、4 頁](https://datasheet.lcsc.com/datasheet/pdf/fc5ceb4518d33d86cfeb51ef4e386920.pdf?productCode=C2890108)。條紋側 1 K 接訊號，2 A 接地，5 V、0.5 pF。SOD523 端到端最大 1.70、高 0.70 mm | 自建 SOD523_TP_170_K1，兩焊盤各 0.60 × 0.80 mm，中心 ±0.85，內隙 1.10、總寬 2.30。首件核色帶及二極體檔方向 |
| J3 | 七個 1.20 × 1.50 mm 裸焊盤，2 mm 節距，總長 13.20 mm，佔位 14 × 2。針頭 Ø0.6 mm、位置誤差 ±0.2 mm 時窄邊仍餘 0.10 mm | 無錫膏，1…7 為 GND、M 感測、TX0、RX0、BOOT、EN、46。治具不得供電 |
| J4 | 兩個 1.8 × 2.4 mm 手焊盤，中心距 3 mm，內隙 1.2 mm，含兩端寬 4.8 mm | 無錫膏，ANT1/2，預留線圈端手焊。剝線、拉力及膠固定待樣品驗證 |
| TP1–85 | Ø1.00 mm 平貼開窗銅墊，無孔無膏。假設 Ø0.5 mm 針尖、治具總偏差 ±0.15 mm，徑向餘量 0.10 mm | 量測時由夾具支承裸板，移開電芯和上蓋線圈，禁止對懸伸段施力 |

- G2 目錄的 [EasyEDA Pro 原理圖](../G2/GolfRev1.epro2) SHA-256 `edc63442e78c44bd6c6318b8bedf607a53b1f059dd29aea98a371f9e9bb65dad`。內嵌 31 個庫封裝及 4 個自訂封裝。使用廠庫焊盤、必要的錫膏開窗與定位孔。所有元件的 Device、Footprint、圖頁與實體腳號由 [check.py](../G2/check.py) 交叉核對。
- 原生 EasyEDA Pro 4.1.128 在十頁就緒後執行 sch_Drc.check 嚴格模式，0 錯誤、0 警告。重新匯出 [Protel2](../G2/EasyEDA-Protel2.net) 比對腳表與 PADS。289 位號、682 腳、29 NC、653 接線端、133 網，25 個 GPIO 保留。官方來源驗證 0 錯誤、0 警告，9872 個非文件頭圖元通過。
