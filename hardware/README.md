# HW-8 ｜ Rev.1 C 案本體間距（G3 送審）

[交付索引](G3/README.md) · [EasyEDA Pro](G3/GolfRev1-C.epro2) · [各層 PDF](G3/Layout.pdf) · [ME-2 STEP](G3/ME2-envelope.step) · [自查](G3/CHECKS.md) · [問題單](G3/ISSUES.md) · [交接](HANDOFF.md)

**僅供審閱，未實測，不可投板。** 基準 `main@2b12b8a`，C 案 44 × 68 mm。原生 PCB 0 錯，原理圖 0 錯、1 組封裝警告。G2 與 BOM 不變。Q2/Q3 淨距估 0.405 mm，詳見[全板間距與待審例外](G3/SPACING.md)。續航及壓降待[實測](G3/MEASURE.md)。以下舊關卡紀錄保留備查。

## HW-2 ｜ Rev.1 C 案原理圖（G2 送審）

[EasyEDA Pro 原始專案](G2/GolfRev1.epro2) · [十頁 PDF](G2/GolfRev1.pdf) · [網表](G2/GolfRev1.net) · [實體腳表](G2/pins.csv) · [BOM CSV](G2/BOM.csv)

[逐頁電路與計算](G2/DESIGN.md) · [自查及重現](G2/CHECKS.md) · [韌體逐腳及機構意見](G2/REVIEW.md) · [問題單](G2/ISSUES.md) · [交接](HANDOFF.md)

G2 初次匯入的 [歷史紀錄](G2/NATIVE.md) 保留備查。依 [HW-4 前置提交](G3/PREFLIGHT.md) 更新側按鍵與製造封裝後為 653 個接線端。

**產品負責人已選定 C 案，待 [T9](BRINGUP.md) 放行，未實測。** 一台腰掛紀錄器、一位使用者。一片自製四層主板，裝 N16 模組、讀卡器、GNSS、IMU、充電與電源管理。另接 GNSS 與 NFC 成品天線、保護電池及溫度探頭，無開發板或另製介面板。板本身保留開發、量測及故障救援介面。

基準 `main@52a98d4`，`role/hardware`，依 [PRD v1.1](../docs/PRD.md) 與[工程護欄](../AGENTS.md)。本 PR 將[腳位合約](../shared/hardware_pins.json) 由 draft-phase-3 升至 2.0.0，合入後生效。只以 C 案 68 × 44 mm 為板框基準，[機構合約](../shared/enclosure_dims.json) 留給機構另案維護。未佈局、未投板、未採購。

**2026-12-17 HW-1c。** [PR #3](https://github.com/golfamigo/golf-tracker/pull/3) 的三案比較已合入基準。C 使用 ESP32-S3-WROOM-1-N16，PCB 68 × 44 × 1.6 mm，外殼 85 × 50 × 24 mm，含閉合背夾約厚 30 mm。[機構變更申請](CR-ME.md) 只提 C 的差異。機構另案維護 enclosure_dims，硬體簽核 pcb 與電氣欄位。

## 系統方塊圖

```mermaid
flowchart TB
    USBC["USB-C 5 V sink · CC1/2 Rd · ESD"] -->|VBUS| CHG["BQ24074 電源路徑"]
    BAT["1S 1000 mAh · PCM"] <-->|J_BAT| CHG
    TEMP["貼芯 NTC · TS 與 CE 溫窗"] --> CHG
    CHG -->|OUT · J_SYS| DC["TPS63020 升降壓"]
    DC -->|J_AON| AON["常開 3.3 V"]
    AON -->|J_M| CPU["ESP32-S3-WROOM-1-N16<br/>16 MB Flash · 無 PSRAM"]
    CPU --- WIFI["C 板載 2.4 GHz 天線"]
    AON -->|J_BK| BK["GNSS VBAT"]
    AON --> SW["三個 TPS22918<br/>N、I 共使能 · G 獨立"]
    CPU -->|HOLD / G_EN| SW
    SW -->|J_N| NFC["ST25R3916B · 27.12 MHz"]
    SW -->|J_I| IMU["LIS2DW12"]
    SW -->|J_G| GPS["ATGM336H-5N-31"]
    BK --> GPS
    GPS <-->|RF_IN / VCC_RF| PATCH["朝上有源陶瓷天線"]
    NFC <-->|匹配及濾波| COIL["面朝外 Ø24 NFC 天線"]
    NFC <-->|SPI · IRQ| CPU
    IMU <-->|I²C · INT1| CPU
    GPS <-->|UART1 · PPS| CPU
    CPU -->|PWM| BUZ["緩衝 · 被動壓電"]
    BAT -->|分壓 ADC · 低電 EN| CPU
    USBC -->|比較器 VBUS_DET| CPU
    USBC <-->|D− 19 / D+ 20 · OTG| CPU
    KEY["長按鍵"] --> CPU
    FIX["UART0 · BOOT · EN · GND · Vref"] <--> CPU
    CPU -->|家用 Wi-Fi · TLS| API["HTTPS POST · 逐筆持久 ACK"]
```

實線表示功能連結。腳位、使能極性、跨電源域隔離與 S0–S5 狀態依 [CR-HW-01](CR-PINS.md)，佩戴方向、外形、公差及試驗依 [CR-HW-02](CR-ME.md)。主板採連續地參考，訊號與電源分區，開關電流迴路局部閉合，避開 GNSS 前端、NFC 匹配與天線淨空。只作電氣約束，層疊阻抗待製程確認。

## M3 家用 Wi-Fi 天線與佩戴尺寸

C 沿用 A 的板載天線，外形與 B 同樣薄。因天線淨空低於建議，完整裝殼後須在 USB 充電中通過 1 m、3 m 各平放與直立的四組驗證。A、B 保留作為退路。C 未通過則退回 A 或 B，尺寸變更重新交產品負責人決定。下表均為規格書估算。

| 方案 | PCB 長 × 寬 × 厚 mm | 最大殼外形 mm | 含背夾厚約 mm |
|---|---|---|---:|
| A · ESP32-S3-WROOM-1-N16 | 68 × 44 × 1.6 | 95 × 54 × 37 | 41 |
| B · ESP32-S3-WROOM-1U-N16 ＋ AIWF017 | 60 × 44 × 1.6 | 85 × 50 × 24 | 30 |
| **C · 已選定，待 T9 放行** · ESP32-S3-WROOM-1-N16 薄殼 | 68 × 44 × 1.6 | 85 × 50 × 24 | 30 |

[下載 1:1 試戴圖（A4 PDF）](M3-size.pdf) · 參見 [尺寸推算、射頻、裝配與成本](M3.md)、[供料及原廠證據](BOM.md)、[電池及六小時保留 10%](POWER.md) 與 [T8、T9](BRINGUP.md)。整機驗證包括電池、扣環及充電線，記錄 RSSI、重傳率與逐筆 ACK，另驗 USB 匯出。

[原廠資料表](https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf) 的型號表與 §10–11 顯示三案均採 ESP32-S3、16 MB Quad Flash、無 PSRAM，保留原生 USB OTG 19/20、UART0 救援與相同 GPIO 提案。LPCD、GNSS 備份、IMU 喚醒、被動 PWM、軟開關與 VBUS 喚醒均不變。三案均保留 N16 八項。若選 B，硬體須另案更新 hardware_pins 的 mcu 並由韌體共審，機構核對天線與線束。

## 從刷桿到回家

1. **長按開機**。RTC 腳觸發後辨別按鍵或 VBUS。復原日誌，分配不重用的 boot_id，啟用 N、I、G。自檢通過單短音，首次有效 3D fix 雙短音。一般場上不啟動網路，帶電開機及已明示家中模式可連家用 Wi-Fi。無螢幕、無手機依賴。
2. **靠近與喚醒**。ST25R3916B 的 WU 模式實作 LPCD。3.3 V 模式、VDD_IO 隨 N、27.12 MHz 晶體，RFO 差動經 EMC 濾波和可調匹配至線圈，RFI 依原廠取樣。先在完整殼、無卡時校幅度基準，按環境決定是否加相位。以 DS13541 的 32h 設 wur=1、wut=100（二進位），名義每 50 ms，比對 33h 起的基準與門檻。啟用相應量測及 IRQ，關閉每次逾時通知，停連續發射，Operation control 僅置 wu=1，其餘位元清零。超門檻才以高電平 IRQ 喚醒。讀主及 Error and Wake-up 等來源至 IRQ 釋放，區分 I_wam、I_wph 與純計時，退出 WU、等振盪穩定，再主動尋卡、防碰撞及讀 UID。僅金屬干擾不寫事件。離場確認後才重建無卡基準並重武裝。
3. **持續定位與落盤**。LIS2DW12 判靜止後淺睡，移動、NFC 或定時取樣喚醒。保留 GNSS 主追蹤，G 關時 VBAT 只保留 RTC/SRAM，不承諾永久有效星曆。取同一時段有效 NMEA，失效或過舊即空值。每次成功選卡按 UID 判斷離場時間。一般高短音，罰桿一次高低、第二次三短音，異常或未鎖低長音。未鎖且刷罰桿建議先確認落盤和計數音再加低音，交韌體確認。斷電期間尚未提交的一筆有風險，不能宣稱零損失。
4. **關機及充電**。關機先完成交易，停匯流排、切感測器，MCU 深睡。插線由獨立 VBUS 比較器喚醒，低電時硬體先扣住 EN 預充，MCU 不搶電。放行後限次退避重試，無主機保持 USB100，不升檔。回家同步停止場上 RF，USB 支援 CDC/WebSerial 配網及唯讀 MSC。未取得地址、時間、網路或 ACK 時不丟資料，退避後充電待機。拔插可再試。當 USB 韌體壞掉時由 UART0 進 ROM。

### 電氣實現約束

- USB 兩個方向的同名 D± 分別合併、低電容 ESD 靠端口，MCU 端 D± 各留 0 Ω 串聯斷點／選焊位，可依訊號完整性改配 22/33 Ω，另留對地空焊位。全速差動對目標 90 Ω ±10%，連續地參考，避免測試支線。VBUS 偵測不以 5 V 直入，不向主機供電。D1 要求韌體關閉開機 CDC 自啟，先判斷 VBUS、註冊 CDC 與唯讀 MSC，再啟動 USB，詳 [Espressif USB 建議](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/pcb-layout-design.html)。
- 讀卡天線的 [裸件數據](https://www.taoglas.com/datasheets/FXC.24.B.dg.pdf) 為 0.96 µH、Rs 1.97 Ω、Q 約 41。13.56 MHz 下單一理想 LC 的總電容約 143 pF，僅供檢查量級。須量實裝線長、鐵氧體、人體與電池影響，再合成 RFO/RFI、阻尼與濾波，不能直接套此值。若限用繞線，維持 Ø24 外徑、端接與鐵氧體位置，以相近電感為試樣目標重驗，不增第二片自製 PCB。
- 被動壓電由 3.3 V 緩衝器加限流阻抗驅動，停鳴輸出低。以約 4 kHz 共振附近作高音起點，另掃較低頻率，實測膜後聲壓和音差。IMU 置剛性支撐附近，避開扣夾應力、按鍵彎曲及聲器件，測鳴叫自喚醒。

### 儲存與同步邊界

- [事件](../shared/event_schema.json) 僅含 boot_id、seq、uptime_ms、utc_time、tag_uid、lat、lon、hdop、sats、battery_mv。UID 為完整偶數十六進位，保留前導零。缺定位時 lat/lon 成對 null，未知 hdop/utc_time 為 null，sats 用可用計數或 0。品質由原欄位衍生，不另塞旗標。時間只在同 boot_id 按 uptime_ms 差值衍生，不改原始 payload。標籤映射在後台，另由配網介面預設單一專用罰桿 UID。兩次合法罰桿必須形成兩個 seq。
- 16 MB 模組內 Flash。建議預留 4 MiB 追加日誌，假設每筆連 CRC、完成標記及對齊 256 B，留 25% 空間給分段與中斷復原，約 12288 筆，按 180 筆/場約 68 場。這是容量估算，未定分割表。其餘空間須另驗啟動、雙映像、NVS 和 ACK 索引。預擦空白頁，逐筆寫資料、校驗、最後完成標記。供電不足不開始新寫，既有有效頁不得覆寫。滿時保留資料並告警，不能環狀清除，即使已同步亦同。未定長期滿盤處理前不做自動回收。
- [API 1.1](../shared/api_contract.json) 以 device_id 包住 events。正式端點 HTTPS POST `/api/v1/events`，驗憑證，用 Bearer 或 X-API-Key。mDNS 僅明示測試模式及獨立憑證。原資料不變，以相同三元鍵及內容重送。僅當 200、回應合法、device_id 相同且 ack 含本批相同 boot_id、seq 的持久化確認，才追加同步索引。漏項、衝突、斷線或非 200 均保留待傳，不把重送變成新事件。
- CDC 配網由實體操作進入短時授權，USB MSC 以固定截止序號即時產生唯讀 JSON/CSV，含裝置識別供匯入，隱藏設定和秘密。不直接分享可寫的事件檔案系統，匯出本身不算同步。韌體須將離場、補時、序列化、重送與音型邏輯放在可注入 HAL 之上，以 native 測試。硬體不做誤觸清理、換桿或暫定球合併。

## 對照表

| PRD 或護欄 | 覆蓋方案 | 後續證據 |
|---|---|---|
| §2.1 腰掛、口袋、盲刷 | 正面凸環、上向定位，口袋取出再刷，低品質由後台標記 | M1–4、T4/5/9 |
| §2.2 UID、兩種離場冷卻 | 選卡讀原 UID，離場起算一般 2 s、罰桿 0.5 s，移開雙罰不合併 | F03–07、T4 |
| §2.3 五組聲音 | 被動 PWM、緩衝器、透聲膜，含雙罰與未定位 | F15、T4/5/9 |
| §2.4 開關、插線、純充電 | S0–S5，電池與 USB 電源路徑，充電可獨立運作 | F16–21、T1/3/7 |
| §2.4 淺睡、熱啟、即時刷桿、6 h | 常態追蹤、備份、雙中斷，6 h 無休息估 619.41 mAh，待 T8 | [電量計算](POWER.md)、T3/4/5/8 |
| §2.4 斷電、時間及所有欄位 | 追加、完成標記、同次開機衍生回補，不加獨立 RTC 電池 | T6 |
| §2.5 外殼及防潑 | 窗厚含公差 ≤1.5，塞、止口、護膜交機構，無防水認證 | M4–6、T9 |
| §4 自動同步、認證、冪等與 ACK | 家中插電或帶電啟動，正式 TLS，部分 ACK 保留未確認者 | S4/5、T7 |
| §4 無螢幕配網及備援 | 選 PRD 允許的 WebSerial 路徑，免開 AP。原生 MSC 唯讀 JSON/CSV | F01/02、T7 |
| §4 VPS、資料庫、快照及網頁拖曳 | 裝置只負責 HTTPS 和可匯入檔案。部署、備份、匯入 UI 屬軟體，未執行 | 軟體另驗，硬體無部署相依 |
| N16 ①16 MB、②原生 USB OTG | N16 無 PSRAM，D−19/D+20，OTG 裝置模式及獨立救援 | T2/6/7 |
| N16 ③LPCD、④GNSS 備份 | ST WU 高 IRQ、J_BK 常供 3.3 V | T3/4/5 |
| N16 ⑤IMU 喚醒、⑥被動 PWM | LIS2DW12 INT1、外驅壓電 | T3/4/9 |
| N16 ⑦軟開關、⑧VBUS 喚醒 | 按鍵、HOLD、RTC 深睡、VBUS 比較器 | T1/3 |

## 審查入口

- [料件、替代及原廠依據](BOM.md) · [續航和電氣邊界](POWER.md) · [重算腳本](energy.py)
- [測點、隔離、救援及 T1–T9](BRINGUP.md) · [腳位與電源 CR](CR-PINS.md) · [機構配合 CR](CR-ME.md)
- [逐項會審及問題裁決清單](REVIEW.md) · [交接](HANDOFF.md)
