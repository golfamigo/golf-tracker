# Rev.1 C ｜ 逐頁電路與定值依據

**G2 送審版。以下均為規格書估算或明列的工程假設，未實測。** 原理圖唯一來源為 [GolfRev1.epro2](GolfRev1.epro2)，腳位合約見 [hardware_pins 2.0.0](../../shared/hardware_pins.json)。兩者不符時停止轉板，先改合約再修圖。對照 [PDF](GolfRev1.pdf)、[腳表](pins.csv)、[PADS 網表](GolfRev1.net)、[BOM](BOM.csv)、[估算腳本](estimates.py)、[自查](CHECKS.md) 與 [問題單](ISSUES.md)。

同名網標跨頁連接。圖示 2u2、4p7、3k9、1u5 分別為 2.2 µF、4.7 pF、3.9 kΩ、1.5 µH。NC 表示刻意懸空，原生屬性為 NO_CONNECT。U11 的 2、25 腳依 DS13541 腳位圖及庫標為 TAD2、TAD1，文件部分表格名稱顛倒，兩腳均 NC。DNP 保留空位。阻容單位與額定、封裝、原廠料號、每一位號、JLC 詳頁和查詢日逐項見 CSV。下表給出選值理由。元件名義值不可當作偏壓後有效值。

## 01 ｜ 5 V USB 裝置

- J1 為 USB 2.0 Type-C 母座。R1/2 各 5.1 kΩ 獨立 Rd，兩方向 A6/B6 同 D+，A7/B7 同 D−，SBU 懸空，外殼接地。按 [Espressif USB 指引](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/schematic-checklist.html) 留 R4/5 可換串阻，依 D1 首裝 0 Ω，C2/3 2.2 pF 空位。差分 90 Ω，經 U1 直通，不拉長測線。J1 依庫合併焊盤編號，A1B12、B1A12 與殼腳 1–4 接地，A4B9、B4A9 接 VRAW。
- [U1](https://www.st.com/resource/en/datasheet/usblc6-2.pdf) USBLC6-2SC6，5.25 V，單線約 3.5 pF，1/6 串接 D−、3/4 串接 D+，5 至 VBUS、2 接地。D1/2、D4/5 採 5 V、0.5 pF、4 A（8/20 µs）SOD-523 單向保護，K 接訊號、A 接地。D3 SMF5.0A 為 5 V、200 W（10/1000 µs），規格鉗位 9.2 V，K 接 VBUS。只處理瞬變，不承諾持續過壓或 PD。5 V 端查 TVS 漏電、USB suspend 總電流及連接器 ESD 回路。
- F1 1206 自復式 6 V，25°C 保持 0.75 A、動作 1.5 A，0.5 A 正常檔有 1.5 倍名義裕量。熱降額、壓降及限流源無法促使跳脫皆須驗，輸入限流靠 U2。R3 是入口斷點，C1 2.2 µF 依 [BQ24074](https://www.ti.com/lit/ds/symlink/bq24074.pdf) 輸入去耦並限制直接跨 VBUS 的充電量，5 V 時約 11 µC。C4/5 在 BAT、OUT 各 10 µF 抑制切換瞬降，核偏壓後有效值和插入浪湧。

## 02–03 ｜ 保護包、充電與復起

| 位號 | 選值及限制 |
|---|---|
| J2、Q1–3、R6–8 | 2 A 側插，庫焊盤 1 正、3 負，4/5 為未接固定腳，配線與 PCM 由電池供應商確認。兩顆 AO3401A 共源相反體二極體，R6 100 kΩ 使閘源同位，R7 100 kΩ 確保無包時 Q3 關。正插時 PACK 驅動 AO3400A 拉低 PGATE。反接及 0 V 包均保持封鎖，禁止繞過 PCM。按 −2.5 V 每顆 85 mΩ 估 1 A 共降 170 mV、各 85 mW。R8 量雙向電流 |
| R9–11、15–18 | CE_N、CHG_N、PG_N 拉至 OUT，100 kΩ 在 4.4 V 僅 44 µA，各指示只接 TP。R15/17 0 Ω 可隔離，R16/18 100 kΩ 與內下拉使 EN1/2 復位 00。主機允許才用 10，11 暫停，禁止正常流程進 01 |
| R12–14 | 依 U2 電特性及 §9。ILIM 3.9 kΩ，1720/3861 ≤ 446 mA。ISET 3 kΩ，890/3000 ≈ 297 mA，975/2970 ≈ 328.3 mA。ITERM 開路用預設 10%。TMR 68 kΩ，預充 36–60 s/kΩ × 68，約 41–68 分鐘，快充十倍約 6.8–11.3 h（另計 ±1%）。USB100 可能超時，記錄 DPPM、終止與安全超時，禁止不斷重置 |
| RT1、RT2 | MF52B 103F3435-100，10 kΩ 及 B3435 均 ±1%，50 mW。獨立絕緣貼芯。TS 75 µA 典型配 2.1/0.3 V 約 0.5…50.8°C，無法單獨保護 45°C 上限。25°C 自熱功率約 56 µW。RT2 另交硬體窗控制 CE |
| U3、U4、R19–23 | [TLV3012B](https://www.ti.com/lit/ds/symlink/tlv3012.pdf) REF 約 1.242 V，經 10 kΩ + 3.3 kΩ 到 TS2，RT2 向地，最大參考負載約 96 µA。R21–23 為 390 kΩ + 440 kΩ，TCOLD 約為 TS2 × 440/830。計入並聯分壓及輸入電流。依 [TLV6700](https://www.ti.com/lit/ds/symlink/tlv6700.pdf) DDC 的正向 396–404 mV、反向 387–400 mV，熱端跌破 INA+ 或冷端超過 INB− 均拉低 W_OK |
| R24/25、Q4、C6–9 | 兩開漏並聯，100 kΩ 拉高、1 MΩ 洩放、100 nF 延遲，τ ≈ 9.1 ms。只有窗內 Q4 才拉低 CE_N。U3/U4 各 100 nF，REF 1 nF 小於 10 nF。兩顆 NTC 需分別開短路、模擬斷線和 REF 不起動，觀察實際電流中止 |
| U4、R26–33、Q5/6 | BAT 至 UV_P 173.1 kΩ，下臂 100 kΩ，回授 1.2 MΩ。切換點為 Vref × (1 + 173.1/100 + 173.1/1200) − VO × 173.1/1200。OUT 供 U4，低電 Q5 截止，M 經 R32 100 kΩ 使 Q6 拉低 EN。電池恢復才釋放。R33 為治具解除點 |

用 1/T = 1/298.15 + ln(R/R25)/B。RT2 名義停止點 6.84…37.74°C。參考 1.223–1.260 V、電阻與 NTC 各 ±1%、INA/INB 偏流 ±25/15 nA 掃角落，低端 3.56…9.90°C、高端 35.83…39.87°C。這是芯片電閾值估算，未含貼附溫差、梯度、熱時延及脫落。必須以假負載和校溫探頭確認電芯 0…45°C 外不充電，再接真包。低電復起名義 3.571 V，OUT 隨 BAT 時回鎖約 3.121 V，外供 OUT=4.4 V 時約 2.936 V。計入 1% 分壓和等效 1.206…1.277 V 比較門檻時，上升約 3.423…3.720 V。實際壓降、上電瞬態、輸出擺幅與無包偵測另測。

## 04–06 ｜ 電源與 N16

- [TPS63020](https://www.ti.com/lit/ds/symlink/tps63020.pdf) §8.2。R34 串 SYS。R35 使 EN 隨 SYS，拆除後 R36 1 MΩ 拉低。PS/SYNC 接地，R37 100 kΩ 拉高 PG。L1 1.5 µH、6 A、飽和 10 A 高於開關限流量級。VINA 僅接 C10 100 nF（上限 220 nF）。C11/12 輸入共 20 µF，C13–15 輸出 66 µF。R38/39/40 為 (1 MΩ + 120 kΩ)/200 kΩ，0.5 × 6.6 = 3.30 V，FB 取 R41 前。核 MLCC 降容後的最小電容、總輸出容性負載及穩定性。
- U6 取 M，C16 100 nF、C17 1 nF。R42/43 為 270/100 kΩ 各 0.1%，1.242 × 3.7 = 4.595 V。按參考極限再加失調與滯差 ±17 mV 包絡為 4.456…4.732 V。DET 與 U7 同域，使用 B 版容許輸入高於供電的型號。長線若低於門檻，可能有充電卻無喚醒，必測慢斜坡與掉壓。
- Q7/8 以 M 開啟 BAT 分壓，R44 100 kΩ 關斷上拉。R45/46 各 220 kΩ、C18 100 nF，4.20 V 得 2.10 V、9.55 µA。τ = 110 kΩ × 100 nF = 11 ms，復電等 70 ms 再取樣。失電時 C18 仍有殘壓，量鉗位電流和衰減，隔離故障先拆 R45 並放電。
- [WROOM-1-N16](https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf) 3.0…3.6 V。R47 後 C19/20 共 44 µF，C21/22 1 µF、100 nF。若 0.3 A 階躍維持 10 µs，光靠 44 µF 約降 68 mV，實際另計 ESR、偏壓、路徑及回授。R48/C23 10 kΩ × 1 µF 約 10 ms。R49–51 各 10 kΩ 設 boot/flash/下載電平，J3.2 僅感測 M。
- [TPS22918](https://www.ti.com/lit/ds/symlink/tps22918.pdf) 各 2 A。R52/56/60 可量輸入，R53/57/61 獨立拆使能，R54/58/62 100 kΩ 預設關。C24/27/30 與 C26/29/32 各 1 µF 局部去耦。C25/28/31 各 1 nF 設約 1.68 ms 典型斜升，純容性 20 µF 約 39 mA。R55/59/63 串 QOD 100 Ω，忽略內阻時初始 ≤33 mA、20 µF 能量約 109 µJ，核脈衝降額。外注前拆 QOD 並隔離開關，沒有反向阻斷保證。

## 07–08 ｜ 讀卡器與外接線圈

依 [ST DS13541](https://www.st.com/resource/en/datasheet/st25r3916b.pdf) 供電、晶振、喚醒與 AWS 章。U11.1/8/10 各就近 C35–37 100 nF，C38 10 µF。VDD_RF 餵 VDD_DR。VD_D、VD_A、VD_RF 分別 C39/40、41/42、43/44 各 2.2 µF 並 10 nF。AGDC C45/46 為 1 µF 並 10 nF。C47 22 nF 落在 AWS 開啟的 10…50 nF 範圍，韌體初始化須對應。Y1 27.12 MHz、CL 12 pF，C33/34 各 18 pF 串等效 9 pF 加假設寄生 3 pF，核起振裕量。R64–68 串 0 Ω 隔離，R69 47 kΩ 保持 BSS 不選取，R70 100 kΩ 設 IRQ 閒置低。

[FXC.24.B.dg](https://www.taoglas.com/datasheets/FXC.24.B.dg.pdf) 接 J4。以 0.96 µH、1.97 Ω、每腿 RF 電感等效 0.6 Ω 假設算差動。L2/3 270 nH 與 C48/54 330 pF 極點約 16.86 MHz。C49/50、55/56 每腿並成 51.7 pF 再串入，C51/57 各對地 220 pF。C52/53、58/59 為 10/100 pF 接收分壓，各等效 9.09 pF，理想取樣 1/11。R71/72 各 1 Ω 阻尼，13.56 MHz 初估 18.29 − j0.08 Ω。每 1 Vrms 差動約 113 mArms 線圈電流。若 3 Vrms，單顆約 116 mW，選 1206、250 mW。起測用最低驅動，核 RFI 峰值、線圈與電感電流、電容耐壓和溫升。這組值只供首件，以成品殼、鐵氧體與電池重調，NFC 感應面仍須 ≤1.5 mm。不能把模擬阻抗當成讀距或 LPCD 驗收。

## 09–10 ｜ 定位、動作、按鍵與聲音

- [ATGM336H-5N](https://atta.szlcsc.com/upload/public/pdf/source/20240923/2348A56A6CF2F6A84A54CDC8F94B4056.pdf) 模組 5N31。R73 10 kΩ 拉 ON_OFF 至 G，nRESET 只接 TP67。C60/61 10 µF、100 nF 去耦，R74 供備份、C62 100 nF。VCC_RF 經 R75、C63/64 10 nF 並 100 pF、L4 47 nH 至 J5.2（1、3 為接地外殼），再以 C65 100 pF 隔直達 RF_IN。1575.42 MHz 理想 XL ≈ 465 Ω、XC ≈ 1 Ω。C66/67 為 2.2 pF DNP。核 L4 自諧振、D4 電容及 50 Ω 損耗，驗 [AP.12F](https://www.taoglas.com/datasheets/AP.12F.07.0045A.pdf) 偏置和短路旗標。R76–78 可斷 UART/PPS，R79 100 kΩ 使 PPS 閒置低。
- [LIS2DW12](https://www.st.com/resource/en/datasheet/lis2dw12.pdf) CS、SA0 接 I。R80/82/84 隔離，R81/83 各 4.7 kΩ 到 I，100 pF 匯流排的 30–70% 上升約 0.847 × RC = 398 ns，100 kHz 起測。R85 100 kΩ 拉低 INT1。C68/69 各 100 nF 對應兩供電腳。
- SW1 改 [EVQPUL02K 側按](../G3/PREFLIGHT.md)，1/3 與 2/4 各自成對，兩組間常開。R86 1 kΩ、R87 100 kΩ、C70 100 nF，按下約 3.27 V，充約 0.1 ms、放約 10 ms，另做軟體消抖與長按。D5 保護觸點。側鍵配合依 ME-1a。
- R88 供 BZ，R89 隔離 PWM，R90 100 kΩ 保持低。U14 [SN74LVC1G125](https://www.ti.com/lit/ds/symlink/sn74lvc1g125.pdf) OE 接地、C71 100 nF。R91 220 Ω 限初始邊緣約 15 mA，3.3²/220 ≈ 50 mW 小於 100 mW。BZ1 被動壓電用 4 kHz、50% 短音起測，禁長時間直流高電位。
