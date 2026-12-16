# Rev.1 關鍵料件與查核紀錄

**查詢日 2026-12-16，M3 補查另標 2026-12-17。** G1 候選，未實測。每機數量不含損耗。主件均保留，核對原廠與完整後綴。表中 JLCPCB 兩個數字依序為當日公開料件詳頁所列的海外庫存欄 `overseasStockCount` 與可預購欄 `canPresaleNumber`，以相同 `componentCode` 及 `componentModelEn` 比對，單位件。兩欄不可相加。兩者都不能保證指定廠區、當批 PCBA 的即時可貼量。LCSC 直連未取得穩定即時庫存，未用搜尋快照代替 JLC 數字。採購前須以實際工廠 BOM matching、料盤損耗與交期重查，沒有詢價、鎖料或下單。

| 功能 ×數量 | 廠牌及製造料號 | JLCPCB 編號 | 庫存 / 可預購 | 替代候選與必要重驗 |
|---|---|---|---:|---|
| MCU ×1 | Espressif ESP32-S3-WROOM-1-N16 | [C2913199](https://jlcpcb.com/partdetail/C2913199) | 2189 / 1878 | N16R8 [C2913202](https://jlcpcb.com/partdetail/C2913202) 23117 / 17880，仍 16 MB，PSRAM、35–37、溫限、映像及合約重審 |
| NFC ×1 | ST ST25R3916B-AQWT | [C5267436](https://jlcpcb.com/partdetail/C5267436) | 794 / 736 | ST25R3916-AQWT，非 B 版，須驗 WU 暫存器、驅動、匹配、勘誤及合約 |
| NFC 時鐘 ×1 | TKD SX32Y027120BC1T001，27.12 MHz、12 pF | [C337682](https://jlcpcb.com/partdetail/C337682) | 24039 / 23974 | TXC 7M27100009 [C90919](https://jlcpcb.com/partdetail/C90919) 646 / 627，10 pF，重配負載及驗 ESR、冷啟與低壓起振。LIMING [C2981691](https://jlcpcb.com/partdetail/C2981691) 0 / 0 不列首選 |
| GNSS ×1 | 中科微 ATGM336H-5N31 | [C90770](https://jlcpcb.com/partdetail/C90770) | 2500 / 2215 | 合約寫 5N-31，採買先按原廠型號表驗標籤、星系、18 腳、電壓及批次預設。5N-71 需再驗訊息、功耗、天線及合約 |
| IMU ×1 | ST LIS2DW12TR | [C189624](https://jlcpcb.com/partdetail/C189624) | 26905 / 25860 | LIS2DH12TR，驅動、封裝、INT 和功耗重審，禁以相似尾碼代 ST |
| 充電及電源路徑 ×1 | TI BQ24074RGTR | [C54313](https://jlcpcb.com/partdetail/C54313) | 5808 / 5600 | BQ24074RGTT 先核捲帶，再核相同 RGT 腳位 |
| 3.3 V 升降壓 ×1 | TI TPS63020DSJR | [C15483](https://jlcpcb.com/partdetail/C15483) | 12883 / 11861 | 固定版 TPS63021DSJR [C202140](https://jlcpcb.com/partdetail/C202140) 0 / 0 須改 FB。TPS63070RNMR [C109322](https://jlcpcb.com/partdetail/C109322) 17812 / 16520 須重設封裝及迴路 |
| 屏蔽功率電感 ×1 | YJYCOIN YSMC0420V-1R5M | [C19630740](https://jlcpcb.com/partdetail/C19630740) | 2351 / 2300 | Coilcraft XFL4020-152ML，核 1.5 µH、飽和、DCR、溫升及高度 |
| N、I、G 各 ×1 | TI TPS22918DBVR | [C131941](https://jlcpcb.com/partdetail/C131941) | 13665 / 12217 | TPS22918DBVT，核包裝及 CT/QOD。僅開關，無獨立過流保護 |
| VBUS 及低電開機判斷 ×2 | TI TLV3012BIDBVR | [C20345924](https://jlcpcb.com/partdetail/C20345924) | 262 / 170 | TLV3011B 開漏型需外拉，重核極性、閾值與失電行為 |
| 充電溫窗 ×1 | TI TLV6700DDCR | [C2868382](https://jlcpcb.com/partdetail/C2868382) | 742 / 686 | 分立雙比較器，重驗偏差與失效時預設禁充 |
| 外貼測溫 ×2 | 時恆 MF52B 103F3435-100 | [C394020](https://jlcpcb.com/partdetail/C394020) | 8795 / 8790 | 103AT-2 類，重算 R/T 和膠帶熱阻，線長、探頭厚度待確認 |
| USB-C ×1 | 韓榮 TYPE-C-31-M-12 | [C165948](https://jlcpcb.com/partdetail/C165948) | 174672 / 158609 | GCT USB4105-GF-A，重畫固定腳、殼口、CC 和資料腳 |
| D± 保護 ×1 | ST USBLC6-2SC6 | [C7519](https://jlcpcb.com/partdetail/C7519) | 26061 / 20576 | USBLC6-2P6，重核封裝、箝位及寄生 |
| 同軸座 ×1 | Hirose U.FL-R-SMT-1(10) | [C88373](https://jlcpcb.com/partdetail/C88373) | 40657 / 39522 | I-PEX MHF I 同系列座，重核機械配合、插合高度及 RF |
| PWM 緩衝 ×1 | TI SN74LVC1G125DBVR | [C23654](https://jlcpcb.com/partdetail/C23654) | 24017 / 23200 | 1G126，改 OE 極性並驗電流 |
| 被動壓電 ×1 | Murata PKLCS1212E4001-R1 | [C113159](https://jlcpcb.com/partdetail/C113159) | 7129 / 6993 | 同系列不同共振點的外驅型，重校高低音、密封後聲壓及高度，禁止改有源單音 |

## M3 補查 · 2026-12-17

同一台只裝 A、B 其中之一。下表仍分列 JLCPCB 海外庫存與可預購數。1U 板上的 Wi-Fi 座已含在模組內，原 BOM 的 C88373 仍專供 GNSS。

| 案別與料號 | JLCPCB 編號 | 庫存 / 可預購 | 供料與替代條件 |
|---|---|---:|---|
| A · ESP32-S3-WROOM-1-N16 ×1 | [C2913199](https://jlcpcb.com/partdetail/C2913199) | 2189 / 1878 | 板載天線，無另購 Wi-Fi 料件 |
| B · ESP32-S3-WROOM-1U-N16 ×1 | [C2980298](https://jlcpcb.com/partdetail/C2980298) | 2639 / 2492 | 同 SoC、16 MB、無 PSRAM。與 A 互為方案，不能只替換料號，須核模組封裝、天線座、線材及合約 |
| B · Taoglas FXP75.07.0045B ×1，含線 | [C6625182](https://jlcpcb.com/partdetail/C6625182) | 0 / 0 | [DigiKey 4503578](https://www.digikey.com/en/products/detail/taoglas-limited/FXP75-07-0045B/4503578) 搜尋快照 1598 件，未確認即時庫存。另購後裝，未放行 |

- [Espressif §10.2](https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf) 建議 2.4 GHz、50 Ω、最大增益不超過 2.33 dBi，第一代 U.FL／MHF I 相容座。不同天線型式或增益須再核測試適用性。
- [Taoglas 規格書 Rev F，頁 1、4](https://www.taoglas.com/datasheets/FXP75.07.0045B.pdf) 列 5.9 × 4.1 × 0.24 mm、45 mm 同軸、MHF I、50 Ω、峰值 0.84 dBi。但 [原廠產品頁](https://www.taoglas.com/product/atom-fxp75-2-4ghz-flex-super-micro-pcb-antenna/) 及經銷頁另列 2.5 dBi。建議先向供應方核對交貨版最大增益，不能直接認定符合 2.33 dBi。另一做法是改評 [Ebyte TX2400-FPC-2509](https://www.cdebyte.com/products/TX2400-FPC-2509/1)，標示 2 dBi、50 Ω、IPEX-1，25 × 9 mm、線長 100 mm，庫存未核得。誤選有收訊、測試適用性及裝配風險。天線可更換，換型須重驗淨空、插合與 T9。

## 板外裝配件

以下經銷商為公開頁面快照，可能有快取及區域差異。未核得相符 JLC/LCSC 號，不以近似品號冒充。每種一件，另購後裝，不進爐。

| 部位 | 候選及庫存證據 | 替代方向 |
|---|---|---|
| 天頂 GNSS | Taoglas AP.12F.07.0045A，[DigiKey US 3877418](https://www.digikey.com/en/products/detail/taoglas-limited/AP-12F-07-0045A/3877418) 2032，45 mm MHF I | AP.10F 同系短線型，先驗增益、電流、線座與空間。若需 B1 另選多頻主動天線 |
| NFC 面 | Taoglas FXC.24.B.dg，[DigiKey US 24770253](https://www.digikey.com/en/products/detail/taoglas-limited/FXC-24-B-DG/24770253) 100 | FXC.24.A.dg 改承座和貼附方向，或同徑繞線加鐵氧體，須重調匹配 |
| 電池 | LiPol LP803040 1S PCM，[原廠列樣品、庫存品 MOQ 5](https://www.lipobattery.us/8mm-thickness-lipo-battery-lp803040-3-7v-1000mah/)，即時數量未公開 | AKYGA AKY0571，[DigiKey 市集 26848687](https://www.digikey.se/en/products/detail/akyga/AKY0571/26848687) 快照 36，須核最小容量、保護、極性、溫窗、線材與最大包絡，不視為直替 |

G1 尚非投板 BOM。開關、電池防呆接頭、保險與反接保護、VBUS/CC 保護、隔離開關、離散電晶體、匹配網路及一般阻容待 G2 選封裝與額定。未列庫存的替代項僅為重選方向，無採購放行。電池網頁列長 41，與圖面 40±1 必須以同一交貨版簽圖覆核。

## 原廠資料索引

- [Espressif WROOM-1/1U](https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf) 表 1、§4、表 6-5 至 6-7、圖 10-1、11-1。另查 [USB 及 EN 建議](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/schematic-checklist.html)、[自供電 USB](https://docs.espressif.com/projects/esp-usb/en/latest/esp32s3/usb_device.html)、[睡眠](https://docs.espressif.com/projects/esp-idf/en/v4.4.7/esp32s3/api-reference/system/sleep_modes.html)。
- [ST DS13541 Rev 11](https://www.st.com/resource/en/datasheet/st25r3916b.pdf) §4.2.4、IRQ、SPI、表 103–104、125 及 [AN5320](https://www.st.com/resource/en/application_note/an5320-wakeup-mode-for-st25r391616b-st25r391717b-st25r3918-st25r3919b-and-st25r392020b-devices-stmicroelectronics.pdf)。[LIS2DW12](https://www.st.com/resource/en/datasheet/lis2dw12.pdf) 電特性、LP1、CTRL3、CTRL4_INT1_PAD_CTRL 與 WAKE_UP_SRC。
- [中科微 ATGM336H-5N 系列手冊](https://icofchina.com/d/file/xiazai/2020-09-22/35258a39d8050a9a32ade72ef103c8b5.pdf) 型號表、§1.11、§2 腳位與運行條件、§2.7 有源/無源圖。[天頂天線](https://www.taoglas.com/datasheets/AP.12F.07.0045A.pdf) p.1、3。[NFC 天線](https://www.taoglas.com/datasheets/FXC.24.B.dg.pdf) p.4–5。
- [電池規格與尺寸圖](https://www.li-polymer-battery.com/wp-content/uploads/2021/11/LP803040-1000mAh-datasheet.pdf)、[BQ24074](https://www.ti.com/lit/ds/symlink/bq24074.pdf) 電特性、§9.3、§10.2、[TPS63020](https://www.ti.com/lit/ds/symlink/tps63020.pdf) §8.2、[TPS22918](https://www.ti.com/lit/ds/symlink/tps22918.pdf)、[TLV3012B](https://www.ti.com/lit/ds/symlink/tlv3012.pdf) B 版電特性、[TLV6700](https://www.ti.com/lit/ds/symlink/tlv6700.pdf) 窗口比較器。
