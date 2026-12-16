# CR-HW-01 ｜ 腳位與電源行為變更申請

硬體開發 · HW-2 · 2026-12-17 · 依 [變更申請](../templates/CHANGE_REQUEST.md)、PRD §2、§4、N16。`main@52a98d4` 的 `draft-phase-3` → 本 PR [hardware_pins.json](../shared/hardware_pins.json) `version=2.0.0`、`status=rev1-g2`。硬體維護，韌體共審。以下為 C 案原理圖的腳位定義，待 G2 核准合入才生效，未實測。產品需求不變。

## G2 差異

保留四顆主件、16 MB、USB 功能及 19/20、`gnss.v_bckp=true`、`power.vbus_wake=true`。依 [M3 更正](M3.md)，ESP32-S3-WROOM-1U-N16 搭 AIWF017 只作 B 比較案。兩款都保留 16 MB、無 PSRAM、同一組 GPIO 與救援介面。若採 1U，須在合約另案明列 mcu 型號與外接天線，不能直接用現有 WROOM-1 的料號或焊盤資料替代。以下用 MCU 視角，GPIO 號非模組焊盤號。AON 為電池或 USB 供應的常開 3.3 V，N、I、G 為各自 3.3 V 負載開關後的 NFC、IMU、GNSS。I/O 皆 3.3 V，共地。除「原值」及「新增」外，基準均為 null。上拉、下拉均指外部電阻。M 為 AON 經 J_M 後的同一電位，KEY、DET 與救援 Vref 跟隨 M。上電及復位以外部偏壓提供安全狀態。

| ID | 欄位 | GPIO | 方向 | 電氣、開機與睡眠約定 |
|---|---|---:|---|---|
| F01 | usb_otg.dm | 19 | 雙向 | 原值，D− 只接 USB，無外部強拉，留 0 Ω 串聯斷點／選焊位 |
| F02 | usb_otg.dp | 20 | 雙向 | 原值，D+ 同留 0 Ω 串聯斷點／選焊位，依 D1 確認 VBUS 並完成 CDC 和唯讀 MSC 註冊才 attach |
| F03 | nfc.spi.sck | 12 | 出 | SPI2，空閒低，N 關前轉無拉高阻 |
| F04 | nfc.spi.mosi | 11 | 出 | 初始低，N 關前高阻 |
| F05 | nfc.spi.miso | 13 | 入 | 不上拉，非選取時不得驅動 |
| F06 | nfc.spi.cs | 10 | 出 | BSS 低有效，47 kΩ 拉至 N，睡眠高，斷 N 前高阻 |
| F07 | nfc.lpcd_irq | 6 | 入 | 高有效，弱下拉，淺睡電平喚醒，讀完觸發來源才清 |
| F08 | gnss.uart_tx | 17 | 出 | UART1 → 模組 RXD0(3)，G 穩定後空閒高，G 關前高阻 |
| F09 | gnss.uart_rx | 18 | 入 | UART1 ← TXD0(2)，無拉，G 斷時停收 |
| F10 | gnss.pps | 7 | 入 | 1PPS(4)，弱下拉，候選上升緣擷取，須與有效 NMEA 對時 |
| F11 | gnss.en | 15 | 出 | 高開 G，100 kΩ 下拉。非模組 ON/OFF(5)，該腳拉至 G，nRESET 預留低脈衝測點 |
| F12 | imu.i2c_sda | 8 | 開漏雙向 | 4.7 kΩ 至 I，不開 MCU 內拉，掉電高阻 |
| F13 | imu.i2c_scl | 9 | 開漏雙向 | 同 F12，先 100 kHz，CS 與 SA0 均接 I，7-bit 0x19，避免內拉直流（D2） |
| F14 | imu.int | 5 | 入 | INT1 推挽高有效、鎖存、弱下拉，淺睡電平喚醒 |
| F15 | passive_buzzer_pwm | 14 | 出 | LEDC → 3.3 V 緩衝驅動被動壓電，100 kΩ 下拉，睡眠低 |
| F16 | power.pwr_key | 4 | 入 | 常開按鍵接 M（R47 後），高有效，100 kΩ 下拉，RTC 喚醒後確認長按 |
| F17 | power.pwr_hold | 16 | 出 | 高保持 N 及 I 兩開關開啟，100 kΩ 下拉。**不切 MCU**，關機靠深睡 |
| F18 | power.vbus_det | 2 | 入 | VBUS 比較器推挽，5 V 有效輸出 M 高，RTC 喚醒，拔除低 |
| F19 | power.battery_adc | 1 | 類比入 | ADC1_CH0，受保護電池端 220 kΩ / 220 kΩ 加 100 nF，4.20 V → 2.10 V，校準衰減後量測 |
| F20 | power.usb_en1 | 21 | 出 | 新增，BQ24074 EN1，外下拉，重置低 |
| F21 | power.usb_en2 | 38 | 出 | 新增，BQ24074 EN2，外下拉，重置低 |

新增 `service`，`uart0_tx=43`、`uart0_rx=44`、`boot=0`、`reset="EN"`（非 GPIO）、`download_low=46`、`vref="sense_only_3v3"`，J3 只供治具。保留 strap 0/3/45/46，不用 26–37（含模組內部匯流排與其他記憶體變體）、39–42 JTAG。GPIO46 維持低或原生下拉。只用內部時基，不裝 32.768 kHz 晶體，故 15/16 可提用。SPI 先 1 MHz，mode 1，I2C_EN 接低。GNSS 預設 9600 8N1、1 Hz，核對到貨版本。ADC 等待至少 5τ ≈ 55 ms（含公差先等 70 ms）後多筆校準，對照 BAT 測點，電量欄位為 mV。Q7/Q8 在 M 消失時隔離分壓，避免經 ADC 反灌。

## 電源狀態審查面

| ID | 進入條件 | HOLD / G | 來源與退出 |
|---|---|---|---|
| S0 | 上電、EN 或看門狗復位 | 0 / 0 | 先取樣按鍵與 VBUS，保留 reset cause。復原日誌，再依 VBUS、長按或場上異常重啟分流，禁止無條件回關機 |
| S1 | 軟關機 | 0 / 0 | MCU deep sleep，AON 與 GNSS VBAT 存活，GPIO4 或 2 用 EXT1 ANY_HIGH。先等放鍵且線低，再武裝並複查，短按回睡，深睡重啟須分配新 boot_id |
| S2 | 長按開機、移動、刷桿 | 1 / 1 | 關場上無線，待電源穩定才驅動匯流排。自檢、讀 UID、取有效定位或空值、立即追加事件，成功才給成功音。長按關機先停新交易、完成落盤，再高阻及關軌 |
| S3 | 靜止 | 1 / 1 | light sleep 保持兩個控制輸出，停主動 RF，LPCD、INT1、按鍵及插線均高電平喚醒，另以定時器取定位。GNSS 持續追蹤，丟掉殘句後重收，過期 fix 不冒用。若啟用更深省電才斷 G 留 VBAT，須另驗首刷 |
| S4 | VBUS 插入或帶電重置 | 0 / 0 | 硬體欠壓時先拉住 EN 預充，MCU 不搶電。放行後先確認 VBUS 有效，註冊 CDC 與唯讀 MSC，再啟動 USB。電量足才同步，低電限次退避重試。無主機保持 USB100，只有主機允許才升檔。拔線中止並保留未 ACK，回原狀態或 S1 |
| S5 | 同步完／達重試上限 | 0 / 0 | 無主機時關無線、充電淺睡時分別設定 GPIO2 **低**與 GPIO4 高電平喚醒，拔線才重設 S1。已列舉時維持 USB 服務，遵守 suspend，卸載 MSC 不關閉仍在用的 CDC。無主機休眠後以按鍵或重新插線重試資料連線 |

- S3 入睡前先清舊來源、設定電平喚醒、複查電平，已高則服務。保留 GPIO16/15，禁止把供電腳設為高阻。多 IRQ 同時到達全部處理，卡高須限時降級、隔離異常來源及記錄，不能無限喚醒。IRQ 只提示檢查，須先選卡、驗 UID，再以在場輪詢確認離開。一般 2 s、罰桿 0.5 s 分別從離開算。罰桿 UID 須事先在本機持久設定，事件合約不加欄位。
- EN1/EN2 按此順序，00 為 USB100，10 為 USB500，11 為 suspend，01 為外阻限流，正常流程不用。切換按 00 ↔ 10 ↔ 11，避免過渡到 01，硬體 ILIM 亦設保守上限。未知充電器一律 00，以電池補峰值。重啟、拔線回 00，休眠保持適用的電平。未接電池不保證由 100 mA 冷啟，救援用獨立限流電源。
- 相關依據見 [料件與規格](BOM.md) 及 [驗證方式](BRINGUP.md)。GPIO19/20 的內建 PHY 供 OTG 裝置用，CDC 與唯讀 MSC 共存，不依賴 USB Serial/JTAG 同時可用。
- D1 由韌體另案關閉開機自啟，現有建置旗標本 PR 未變更。D± 各自的 0 Ω 選焊位可拆離或改配阻尼，不另拉支線。D2 依 [LIS2DW12 DS11811 表 2 及 I²C 章](https://www.st.com/resource/en/datasheet/lis2dw12.pdf)，SA0 拉到感測器的 I 域，斷 I 時不得由 AON 反灌。D4 由硬體先保證安全預充，韌體只在 MCU 放行後決定同步及重試。

## G2 共審

[逐腳會審與硬體處置](G2/REVIEW.md) 適用 2.0.0。下方 G1-01 表保留歷次決策。

## 相容、生效與回復

本 PR 先改 JSON，17 個 null 改為整數，保留 USB 既有兩腳，新增 EN1/2、service 和 version。嚴格 schema 或假設 null 的讀者須升版。`gnss.part` 沿用系列字串，C90770 原廠標記 5N31，依 [實體腳表](G2/pins.csv) 第 9 頁核對。用 `python hardware/G2/check.py` 核對 U7、[網表](G2/GolfRev1.net) 與 JSON。合入後韌體另 PR 依 2.0.0 更新 HAL、治具、USB 啟動及 native 測試。對舊版缺欄位須明報不支援，禁止猜腳或預設 GPIO0。若啟動、喚醒、雙罰桿、反灌、USB 或救援驗證失敗，退回草案，重新審查新版本，製板前可重分配，製板後需跳線或改板。

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
|---|---|---|---|
| 硬體 | G1-01 | 方向及保留腳位提案如上 | 量測與 G2 核對 |
| 韌體 | G1-01 | [逐項記錄](REVIEW.md) | 依該表處置 |
| 審核工作者 | G1-01 · `86133f6` · 2026-12-17 | [PR #2 裁決](https://github.com/golfamigo/golf-tracker/pull/2#pullrequestreview-6376539583)。M3 尺寸條件由 HW-1b 取代，A、B 與後續同 A 板的 C 均沿用本腳位提案。D1 關自啟，確認 VBUS → 註冊 CDC 與唯讀 MSC → 啟 USB，D± 各留 0 Ω。D4 硬體欠壓延遲與預充、限次退避、無主機不升檔。D2 採 F13 的 0x19，D3、D5–D12 採 [會審建議](REVIEW.md) | 硬體維護、韌體共審。另案更新 shared 及版本，M3 新提案待審 |
