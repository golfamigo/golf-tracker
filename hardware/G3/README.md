# HW-6 ｜ Rev.1 C 案電源鏈

2026-12-18 · 基準 `main@137b154` · **僅供審閱，不可投板**。依 [enclosure_dims 2.1.0](../../shared/enclosure_dims.json) 及 [hardware_pins 2.0.0](../../shared/hardware_pins.json)。只換 Q1/Q2、R8/R34 及 R27，Q2 向板頂移 0.06 mm，原走線與過孔保留。規格書估算，未實測。帶載電芯 3.55 V 時，偏置異常估 U5 2.997 V。續航、實際復起和動態餘裕見[待測項目](MEASURE.md)。

[先讀自查表](CHECKS.md) · [供電、疊構和阻抗](STACKUP.md) · [待裁決](ISSUES.md) · [佈局前提交](PREFLIGHT.md) · [交接](../HANDOFF.md)

| 審閱檔 | 用法及限制 |
|---|---|
| [GolfRev1-C.epro2](GolfRev1-C.epro2) | 唯一 G3 編輯來源。EasyEDA Pro 4.1.128 本機匯入，開 G3 Rev1 C。內嵌十頁原理圖、35 種封裝、四層 PCB、規則與五區鋪銅。G2 檔為同步更新的獨立電路來源。G3 將 J3、TP 的焊盤功能設為 TEST，並將 J3、J4、TP 雙面錫膏擴展設為庫使用的禁膏值。電氣接腳未變 |
| [Layout.pdf](Layout.pdf) | 第 1、2 頁為正反裝配索引，淺橘為 DNP。第 3–6 頁由本包 GTL、G1、G2、GBL 向量重繪，第 7 頁列板框和鑽孔。各層由正面透視，背面未鏡射，刻度 mm。放大查位號，不按紙張量尺寸 |
| [Gerber-Drill.zip](Gerber-Drill.zip) | 原生輸出，保留四銅、兩絲印、兩阻焊、兩錫膏、GKO 及 PTH/NPTH 共 13 檔。PTH 已含過孔，排除重複的 via-only 鑽檔、鑽孔圖、飛針資料與訂購說明。無報價、投產授權或訂單 |
| [BOM.csv](BOM.csv) · [CPL.csv](CPL.csv) | 從原生 PCB 屬性、座標及 [G2 BOM](../G2/BOM.csv) 合併。CPL 保留所有 289 位號供核對。FIT 196、HAND 2、DNP 4、PCB 87。外接件 EXTERNAL 的 J2/J4/J5 是對接關係，不能重複貼裝。手焊 RT1/2。C2/3、C66/67 初裝不貼。製造前另核貼裝機零度、翻面、極性、鋼網及 DNP 遮膏，勿把審閱表直接上傳 |
| [ME2-envelope.step](ME2-envelope.step) · [envelopes.csv](envelopes.csv) | 由實際板框、孔槽、匯出位置與高度預算建立干涉包絡。非原廠細部模型。機構可按位號選取實體，另有 U7-ANT-MAX 及 RT 尾腳。詳見下節 |
| [probe.csv](probe.csv) | TP1–85、J3 七針、J4 雙端，含網名及正視座標。J4 供手焊，未列為治具必壓點 |
| [native.json](native.json) · [check.py](check.py) · [estimate.py](estimate.py) | 原生 DRC 的兩次結果、網表比對摘要與各輸出 SHA-256。另有 [via_screen.py](via_screen.py) 可做孔心不動的尺寸篩查。腳本只需 Python 標準庫 |

## ME-2 裝殼複核

- 合約以正面左上角為原點，+X 向右，+Y 向 Wi-Fi 尾端，+Z 朝 NFC。CPL 的 Mid 與 Ref 使用 EasyEDA 原座標，**合約 y = −Ref Y**，不對背面再翻 X。高度表的相對包絡已套用 Rotation，左上、右下相對 Ref，焊盤框為合約絕對值。探針表直接使用合約座標。
- STEP 使用右手座標，+X 向右、+Y 指向天頂、+Z 朝 NFC，轉換為 `(x, −y, z)`。裸板前表面 z=0，背面 −1.6。最大包絡 X 0…44、Y −74.5…0、Z −3.10…5.75。機構另在最差板厚 1.8 下把背件再往腰部移 0.2。U7 尾天線以長 6.5、高 1.0 最大界建模，非板舌。PCB 為一實體，含 J1 四槽、RT 四孔及四定位孔，不建模 524 個過孔。202 個有高度包絡含 4 個選裝位與 J4 焊點，另加天線及 4 支 RT 尾腳，共 209 個有效實體，OCCT 回讀已核數量及範圍。
- 一般小件採焊盤或本體較大的矩形佔位及封裝族高度預算，並非逐顆公差實測。SOT 與 0805 多預留 1.5，0603 多預留 1.0，0402 預留 1.0，L1 2.5，U12 2.8。按外形或機構上限設定的特定件另列於自查表。未建模電芯、殼、線束、天線線材、膠、探頭、貼蓋線圈或插拔運動。背面 TP 與 J3 高度為 0，請疊 [probe.csv](probe.csv) 設計治具。
- J2 向左拔，僅在斷電後拆包。SW1 由左壁直推。J5 主線由上切口走正面，避開 RT1/2 出線、天線及 NFC，禁擠側隙。J3 探針垂直下壓，先移開電芯與線束，以剛性治具支撐裸板，避開左槽、U7 懸伸和可撓件。量背面 TP 需翻板或雙面治具。M 腳只感測，3.3 V UART 交叉接，先共地，GPIO46 保低，BOOT 拉低、脈衝 EN 進 ROM，再釋放 BOOT。依 [BRINGUP](../BRINGUP.md) 操作，禁止治具反供。
