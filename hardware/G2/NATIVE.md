# EasyEDA Pro 4.1.128 原生驗證 ｜ 2026-12-17

> 本文為 G2 歷史紀錄。現行專案已依 [HW-4 前置紀錄](../G3/PREFLIGHT.md) 更新側鍵、綁定封裝並重匯接線。

[原始專案](GolfRev1.epro2) SHA-256 `cd796187ba69af49d4a7fd32eea31866b756a8e0708aa3134ab955bb59d9918a`。已用桌面版的[官方命令列介面](https://prodocs.easyeda.com/en/api/guide/cli.html)在 Half Offline 模式本機匯入、重開，未改全域設定。這是編輯器檢查，所有硬體指標均未實測。專案內沒有 PCB。

| 檢查 | 初版 89f0b84 | 修正版 |
|---|---|---|
| 原生匯入 | 十頁、289 位號、133 網 | 十頁、289 位號、133 網。顯示模式重開後再次檢查 |
| 原生嚴格 DRC | 0 錯誤，868 組警告 | 兩次均 0 錯誤，0 警告，布林結果 true |
| 原生接線 | 655 接線端，與當時腳表一致 | 651 接線端，與[腳表](pins.csv)及 [PADS 網表](GolfRev1.net)相符 |
| 封裝映射 | J1、J2、J5 用通用接腳號 | 依庫更正三處，U11 僅調整兩個 NC 名稱，GPIO、合約、料號及數值不變 |

## 修正與影響

第一輪 860 組 NETOBJECTONGRID 改為 10 單位格點，7 組 ATTRMATCHCODE 依庫同步封裝名、Name 表達式與 Value，圖面另保留工程值和可拆點名。1 組 CHECKFLOATPIN 涵蓋 27 支已確認不用的腳。全部改成原生 NO_CONNECT，加上 J2 兩固定腳共 29 支。沒有降低規則等級。另按匯入結果修正座標方向及符號閉合線。

| 問題 | 作法一 | 作法二 | 採用與理由 | 選錯的影響 | 可逆性 |
|---|---|---|---|---|---|
| J1 反面接點與庫共用焊盤 | 改原理圖腳號 | 另做一對多自訂映射 | 採一，A1B12/B1A12 接地，A4B9/B4A9 接 VRAW，1–4 接地。D±、CC 不變 | 漏接供電或外殼 | 佈局前可改，須雙向重驗 |
| J2 電池座 2 號焊盤不存在 | 依庫 1 為 PACK、3 為 GND，4/5 固定腳 NC | 重建經廠圖驗證的座子封裝 | 採一。庫幾何兩個 0.8 mm 寬焊盤中心距 2 mm，固定腳位於外側。線束交貨極性仍須核對 | 電池斷路、反接或固定腳帶電 | 上電前以無電通斷確認，必要時換線束或封裝 |
| J5 中心導體對錯焊盤 | 依庫符號與幾何改為 2 接 COAX，1/3 接地 | 按自訂 1 號中心重建封裝 | 採一。兩側對稱焊盤為外殼，中間單一焊盤為訊號 | 有源天線偏置短路與失去定位 | 轉板前可重映射，製板後可能須改板 |

## 重現及邊界

1. 用本機專案匯入功能選取 epro2。命令列流程為 `sys_FileManager.importProjectByProjectFile`，選 EasyEDA Pro 與 Offline Client Local Path，建立 eprj3。開啟工程後用 `dmt_Project.waitForReady` 等待就緒，再讀十個圖頁。不要把含本機識別資料的工程目錄提交到公開庫。
2. 以 `dmt_EditorControl.openDocument` 開啟圖頁並等待 `waitForDocumentReady`，再等 `sch_Document.waitForAllDocsConsistent`。以 `sch_Drc.check(true,false,true)` 取明細，`sch_Drc.check(true,false,false)` 取嚴格結果。第一次開 USB-C 頁，重開後改由 ESP32-S3 頁執行。
3. 全圖匯出 PDF 共十頁，逐頁核對位號。倉庫保留同源 A3 [審閱 PDF](GolfRev1.pdf)。兩次 `sch_ManufactureData.getNetlistFile` 的 Protel2 文本一致。[原生網表](EasyEDA-Protel2.net) 僅統一換行及行尾空白。執行 `python -I hardware/G2/check.py` 交叉檢查。
4. [庫核對表](library-pads.csv) 記錄本次依 LCSC 編號查詢的料號、封裝名與焊盤號。63 組製造料號相符，涵蓋 31 種庫封裝，焊盤集合經 `lib_Footprint.getGeometry` 比對。U7 露銅接地的多個 41 視為同一電氣腳。J1/J2/J5 另核 `lib_Symbol.getGeometry`。C2890108 未命中，四顆 ESD 仍須對廠圖核極性。庫裡找不到不等於 JLCPCB 缺貨。
5. 僅核對腳號、原理圖與庫封裝名。未綁製造 footprint UUID，未驗焊墊形狀、公差或下板結果。J3/J4 與 85 個 TP 為自訂接點。製造前另須檢查實體方向、機構、ESD 與射頻，禁止據零警告直接投板。
