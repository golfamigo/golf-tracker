# ME-1a 交接單 ｜ 依硬體簽核修訂 C 案尺寸合約與 G3 佈局邊界

依 [交接範本](../templates/HANDOFF.md) 與 [交接規範](../docs/governance/HANDOFF.md) 記錄。**全部數據為規格書估算（含原廠 PDF 工程圖查核），未列印、未開模、未實測；ME-1a 新提交待硬體重新簽核與審核工作者核准合入。**

## 1. 任務、角色與版本

- **任務**：ME-1a ｜ 依硬體簽核（HW-3，PR #6 comment `7796915733`）修訂 PR #6
- **交出角色**：機構開發（2026-12-17）
- **接收角色**：硬體開發（針對 ME-1a 新 head 重新簽核 `pcb.*` 與電氣／射頻欄位）、審核工作者 `jctixtw-star`（硬體重簽後審核並核准 PR #6）、機構開發後續階段 ME-2
- **基準主線**：`main@4d31411`；前次提交 `025a526`（ME-1）
- **分支／PR**：`role/mechanical` → `main`（[PR #6](https://github.com/golfamigo/golf-tracker/pull/6)，新 head 見 PR 頁面與本輪留言）
- **合約版本**：[shared/enclosure_dims.json](../shared/enclosure_dims.json) `version: "2.0.0"`、`status: "rev1-c-me1a-draft"`（PR #6 尚未合入 `main`，維持主版號 `2.0.0` 不跳號，以狀態標記區分 ME-1a 修訂版；其餘四份 `shared/*.json` 未動）

## 2. 本次修訂內容與成果位置

1. **HW3-01（`J2` 電池座 Y 寬度與抽拔帶）**：將 [shared/enclosure_dims.json](../shared/enclosure_dims.json) `interfaces.battery_connector.proposed_y` 由 `[39.5, 47.5]`（`8.0 mm`）放寬為 **`[38.0, 48.0]`（`10.0 mm`）** 以容納 CAX `2.0-2A-WT`（`B = 8.0 ±0.1`）與外側固定焊片 `4/5`，並新增 **`extraction_clear_y: [39.0, 47.0]`**（寬 `8.0 mm` 容納 `5.8 mm` `PHR-2` 插頭，距 `SW1` 淨餘 `+1.00 mm`），同步覆核左下過線缺口 `x: [0.0, 2.5], y: [44.0, 50.5]`（距 `SW1` `+6.00 mm`、`y ≤ 51.0`）。
2. **HW3-02（`SW1` 改側按 SMD 與區域微調）**：依已定裁決將 `interfaces.power_key` 改為側按 SMD（候選 **Panasonic `EVQPUL02K` `1.6 N`（C79175）**，`travel_min: 0.25`、`height_max: 2.5`），區域修訂為 **`x: [0.0, 5.0], y: [29.5, 38.0]`**（寬 `8.5 mm` 對應 `6.8 ±0.1 mm` 焊盤每側餘 `≥ 0.80 mm`），距 NFC `R=13` 餘 `+1.12 mm`、距 `J2` 抽拔帶餘 `+1.00 mm`。
3. **HW3-03（GNSS 同軸正面直進 `J5`）**：於 `gnss_pocket` 新增 `coax_routing` 明訂同軸主路徑自頂部貫穿切口直接走正面 `+z` 進 `J5`，`coax_channel_back` 改為 `slack_storage_only`（餘長收線用途），兩處均明訂 `prohibit_crossing_1mm_side_gap: true`（因線徑上限 `Ø1.23 mm > 1.0 mm`）。
4. **納入驗證腳本與同步文件**：新增可攜腳本 [cad/verify_me1.py](verify_me1.py)，並同步更新 [cad/CR-ENCLOSURE.md](CR-ENCLOSURE.md)、[cad/ME-1-LAYOUT-BOUNDARIES.md](ME-1-LAYOUT-BOUNDARIES.md)、[cad/README.md](README.md) 與本交接單。

## 3. 變更邊界與未完成／排除項目

- **嚴格遵守 ME-1a 邊界**：僅修改 `shared/enclosure_dims.json` 與 `cad/`（四份 `.md` 與 `cad/verify_me1.py`）；外殼外形 `85 × 50 × 24`（含夾約 `30`）不變；未改 PCB、電路、腳位、既有 Scope A CAD 腳本或其他模組。
- **排入 ME-2（待 G3 佈局初稿匯出 3D）**：完整參數化外殼 CAD、`cad/hello.py` 與 `cad/src/hello_enclosure.py` 升級、探針治具、`RT1/RT2` 與線束 3D 走線、側按鍵防潑裙邊、3D 列印與實物量測。

## 4. 已執行驗證與證據

- **環境**：Windows PowerShell，單一前景指令鏈。
- **合約、幾何與連結稽核**（`python -I cad/verify_me1.py`）：五份 `shared/*.json` 合法性、外殼／內腔／截面疊高（前 `4.9 ≤ 6.5`、背 `12.4 ≤ 13.5`）、板角餘隙（`1.207 mm`）、HW3-01／02／03 全部約束、正面十組區域彼此零重疊（`SW1 ↔ J2_extract = +1.00 mm`、`J2 ↔ U7 = +0.50 mm`、`J2 ↔ J4 = +1.00 mm`）、全部介面距 NFC `R=13` `≥ +1.00 mm`（`SW1 +1.12`、`J2 +1.00`、`J5 +1.14`）、舊版 v1 讀者拒用路徑及相對連結檢查，結果：**通過**（完整輸出附於 PR #6 留言）。
- **既有 Scope A 腳本實跑拒用驗證**：於 `025a526` 已實跑 `cad/.venv/Scripts/python.exe cad/src/hello_enclosure.py` 確認於第 11 行 `2 * d["clearance"]` 拋出 `TypeError` 拒用；ME-1a 未更動 `clearance` 物件或 `nfc` 結構，且 `verify_me1.py` 再次驗證相同拒用路徑通過。

## 5. 未執行項目與原因

- **完整外殼 CAD、探針治具、3D 列印與實物量測**：ME-1 / ME-1a 任務明示排除，待 G3 3D 匯出後移入 ME-2。
- **硬體、韌體、後端、前端建置測試**：本次未改動上述模組。

## 6. 跨領域確認與接手順序

1. 推送 ME-1a 提交至 `role/mechanical` 並於 PR #6 留言標註新 head 及 `python -I cad/verify_me1.py` 實測輸出，通知**硬體開發**針對新 head 重新簽核 `pcb.*` 與電氣／射頻欄位。
2. 硬體對新 head 留同版簽核紀錄後，交由**審核工作者 `jctixtw-star`** 審核 PR #6 並以 Approve 觸發 GitHub 自動合併（禁止手動合併）。
3. 合入後硬體另案於 G3 前更新 `SW1` 側按 BOM／原理圖並啟動 G3 佈局。
