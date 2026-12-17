# ME-1 交接單 ｜ C 案尺寸合約與 G3 佈局邊界

依 [交接範本](../templates/HANDOFF.md) 與 [交接規範](../docs/governance/HANDOFF.md) 記錄。**全部數據為規格書估算，未列印、未開模、未實測；合約尚未經硬體簽核與審核工作者核准合入。**

## 1. 任務、角色與版本

- **任務**：ME-1 ｜ C 案尺寸合約與佈局邊界
- **交出角色**：機構開發（2026-12-17）
- **接收角色**：審核工作者 `jctixtw-star`（審核與技術裁決）、硬體開發（PR 同版簽核 `pcb.*` 與電氣欄位，隨後啟動 G3 佈局）、機構開發後續階段 ME-2
- **基準主線**：`main@4d31411`（`role/mechanical` 已由 `a895f69` 快進同步至 `4d31411`）
- **分支**：`role/mechanical` → `main`（PR 編號與提交雜湊見本 PR 頁面）
- **合約版本**：[shared/enclosure_dims.json](../shared/enclosure_dims.json) `version: "2.0.0"`、`status: "rev1-c-me1-draft"`（其餘四份 `shared/*.json` 未動）

## 2. 已完成項目與成果位置

1. **SSOT 尺寸合約更新**：[shared/enclosure_dims.json](../shared/enclosure_dims.json)（`draft` → `2.0.0 / rev1-c-me1-draft`），完整納入 [CR-HW-02](../hardware/CR-ME.md) 的 C 案板框、外殼包絡、內腔 Z 基準、方向性間隙、GNSS 天線座、Wi-Fi 懸伸淨空、NFC 窗厚語意、電池背窗、正背面高度上限、關鍵介面位置範圍、相容性規則與欄位權責。
2. **合約變更與相容性文件**：[cad/CR-ENCLOSURE.md](CR-ENCLOSURE.md)，明列逐欄差異、舊讀者拒用機制（禁止回填舊尺寸）與跨領域審查表。
3. **G3 佈局邊界表與待決清單**：[cad/ME-1-LAYOUT-BOUNDARIES.md](ME-1-LAYOUT-BOUNDARIES.md)，提供硬體可直接開工的板框與原點、固定方式、正背面高度上限、禁放區、關鍵介面座標範圍，以及四項待裁決技術事項（固定方式、`J2` 落點與過線缺口、`SW1` 與 G2-02 取捨、v2.0.0 破相容策略）。
4. **機構入口文件**：[cad/README.md](README.md)。

## 3. 變更邊界與未完成／排除項目

- **未提交修改**：完成提交後工作樹無未提交變更（驗證記錄見下方）。
- **嚴格遵守 ME-1 邊界**：僅新增／修改機構文件（`cad/*.md`）與 `shared/enclosure_dims.json`；未更動 `hardware/`、`firmware/`、`backend/`、`frontend/`、`cad/hello.py`、`cad/src/hello_enclosure.py` 或任何電路／元件／腳位。
- **本次明示排除（排入 ME-2）**：完整參數化外殼 CAD、`cad/` 舊腳本升級至 v2.0.0、探針治具、`RT1/RT2` 與電池／同軸線束 3D 走線、按鍵轉向機構細節、3D 列印試裝與實物量測。

## 4. 已執行驗證與證據

- **環境**：Windows PowerShell，單一前景指令鏈。
- **JSON 語法、幾何自洽與 CI 規則檢查**（對齊 `.github/workflows/checks.yml`）：以只讀腳本驗證五份 `shared/*.json` 均為合法 JSON 物件，且 `shared/enclosure_dims.json` `2.0.0` 所有 X/Y/Z 邊界、壁厚加總、截面疊高、NFC 成品上限（`1.2 + 0.3 ≤ 1.5`）、各介面矩形與 NFC `R=13` 圓之間無幾何重疊，結果：**通過**。
- **舊版 v1 讀者拒用驗證**：實跑 `cad/.venv/Scripts/python.exe cad/src/hello_enclosure.py` 確認於第 11 行 `2 * d["clearance"]` 立即拋出 `TypeError: unsupported operand type(s) for *: 'int' and 'dict'` 並以退出碼 1 拒用（未改寫 `cad/output/`）；另驗證 [cad/hello.py](hello.py) 讀取路徑於 `d["nfc_face"]` 拋出 `KeyError: 'nfc_face'` 拒用，結果：**通過**。
- **檔案邊界與敏感資料檢查**：確認變更集僅含 `shared/enclosure_dims.json` 與 `cad/*.md`，無 `.env`、憑證、本機絕對路徑或真實軌跡，相對連結均指向有效檔案，結果：**通過**。

## 5. 未執行項目與原因

- **CAD 幾何建模／STEP 與 STL 匯出／干涉量測**：ME-1 任務變更明示排除完整外殼 CAD，待硬體 G3 佈局初稿匯出 3D 後於 ME-2 執行。
- **3D 列印、實裝量測與 T8／T9 驗證**：ME-1 禁止列印、開模與下單，目前尚無實體 PCB 與外殼。
- **硬體、韌體、後端、前端建置測試**：本次未改動上述模組，且 `shared/enclosure_dims.json` 不被上述模組讀取。

## 6. 跨領域確認、合併狀態與接手待決

- **跨領域確認**：尚未完成共同審核。**硬體開發**須於本 PR 對同一提交之 `pcb.*`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`interfaces` 留下正式簽核意見；**審核工作者 `jctixtw-star`** 負責技術裁決與 PR Approve。
- **自動合併狀態**：尚未合併；依 [工作流程](../docs/governance/WORKFLOW.md) 由 GitHub 自動化於檢查通過與有效核准後執行，禁止手動代替合併。
- **待決問題與決定者**：
  1. `ME1-01`（PCB 無螺孔邊托固定 vs 右側雙孔）— 審核工作者裁決，硬體共審。
  2. `ME1-02`（`J2` 下中左＋左下過線缺口 vs 右上近電源區，及 `J2` 實物 3D 高度覆核）— 審核工作者裁決，硬體共審。
  3. `ME1-03`（`SW1` 區域確認及 G2-02 是否於 G3 前改側按開關）— 審核工作者裁決，硬體共審。
  4. `ME1-04`（v2.0.0 結構破相容策略與 ME-2 升級 `cad/` 腳本）— 審核工作者裁決。
  5. 若後續 G3 佈局導致需變更外殼總外形 `85 × 50 × 24`（含夾約 `30`）— **交產品負責人決定**。
