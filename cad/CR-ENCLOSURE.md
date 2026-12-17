# CR-ME-01 / CR-ME-02 ｜ `shared/enclosure_dims.json`（C 案）合約修訂與相容性說明

## CR-ME-02 ｜ `2.0.0` → `2.1.0`（ME-2 參數化外殼特徵加法升版）

- **提出角色、任務與依據**：機構開發 · ME-2 · 2026-12-17。依 [變更申請範本](../templates/CHANGE_REQUEST.md)、[ME-2 干涉複核報告](ME-2-INTERFERENCE.md)、[shared/enclosure_dims.json](../shared/enclosure_dims.json) `2.0.0`（PR #6 合入 `001ed07`）與 G3 佈局輸出（`main@b8d5617`）。
- **變更類型、負責領域與基準版本**：**相容性加法小版升級（Minor `2.0.0` → `2.1.0`，`status: "rev1-c-me2-draft"`）**；機構開發維護，`pcb`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`interfaces` 六大欄位須由硬體開發在本次 PR 留同版簽核紀錄；基準 `main@b8d5617`。
- **核心原則（零硬體異動、零外形變動）**：
  - 外殼總外形 `85 × 50 × 24 mm`（含夾約 `30 mm`）、內腔、壁厚、圓角、方向餘隙、正背面高度上限，以及全部硬體六大欄位（`pcb`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`interfaces`）與 `2.0.0` **完全一致，一字未改**。
  - 僅新增純機構端物件 **`enclosure_features`**（分模面 `split_plane_z`、階梯止口 `lap_joint`、絕緣邊托 `edge_support`、NFC 外盲觸溝 `nfc_tactile_groove`、USB 開口與防塵塞階梯 `usb_port`、側鍵開口與按鍵壓頭 `side_key`、蜂鳴器聲孔與膜沉槽 `buzzer_port`、GNSS 天線座與 3D 同軸導槽／路徑控制點 `gnss_cradle`、低高度電池定位圍欄與過線控制點 `battery_fences`、外圍承力背夾 `belt_clip`、探針／故障注入／匯出公差參數），落實工程紅線第 5 條「所有 CAD 尺寸皆由 `shared/enclosure_dims.json` 讀取，腳本不得另設幾何常數」。
- **數據性質**：`enclosure_features` 屬 `cad_parametric_budget`（參數化 CAD 設計值），並已以 [cad/src/enclosure_c.py](src/enclosure_c.py) 與 [cad/check_interference.py](check_interference.py) 完成 OCCT BREP **CAD 量測**（55/55 項通過，含故障注入拒用）；整份合約之元件上限、電芯膨脹與 T9 狀態仍維持 `datasheet_estimate` / `required_untested`，**未列印、未實測**。
- **相容性與下游影響**：
  1. **舊版 v1 讀者持續拒用**：維持 `min_reader_major: 2` 與非純量結構；舊版 Scope A 腳本 [cad/hello.py](hello.py) 與 [cad/src/hello_enclosure.py](src/hello_enclosure.py) 已於 ME-2 明確退役並主動拒絕執行（嚴禁回填 v1 `60 × 38` 尺寸）。
  2. **`hardware/G3/check.py` 精確版本字串注意**：[hardware/G3/check.py](../hardware/G3/check.py) 第 47 行目前比對精確字串 `dim["version"] == "2.0.0"`。依 ME-2 邊界本 PR 不改動 `hardware/`；請硬體於本次 PR 確認六大硬體欄位同版簽核後，於後續硬體 PR（例如 G3-01）將第 47 行改為接受主版號 `2.x`（如 `dim["version"].startswith("2.")`）。
  3. **舊版 `2.0.0` 欄位完全相容**：任何僅讀取 `2.0.0` 既有欄位且檢查主版號為 `2` 的讀者均可無縫升級至 `2.1.0`。

---

## CR-ME-01 ｜ `draft` → `2.0.0`（ME-1 / ME-1a 歷史紀錄，已於 PR #6 合入 `001ed07`）

- **提出角色、任務與依據**：機構開發 · ME-1 / ME-1a · 2026-12-17。依 [CR-HW-02](../hardware/CR-ME.md)、[M3 C 案評估](../hardware/M3.md)、[G2 BOM](../hardware/G2/BOM.csv)、[G2 會審](../hardware/G2/REVIEW.md)、PR #6 硬體簽核（HW-3 · comment `7796915733`；HW-3a 針對 `a7634eb` 全欄重簽同意）、[PRD v1.1](../docs/PRD.md) §2.1／§2.5 及 [工程護欄](../AGENTS.md)。
- **產品需求決定紀錄**：產品負責人於 HW-1c（2026-12-17）已選定 C 案（PCB `68 × 44 × 1.6 mm`、外殼 `85 × 50 × 24 mm`、含閉合背夾約厚 `30 mm`、NFC 感應面成品 `≤ 1.5 mm`），並由審核工作者訂定 [T9 四組六項門檻](../hardware/BRINGUP.md)。任何外殼總外形尺寸變更均須重新交產品負責人決定。

### `draft` → `2.0.0` → `2.1.0` 欄位總覽

單位均為 `mm`。

| 欄位路徑 | `draft`（已退役） | `2.0.0`（PR #6 合入） | `2.1.0`（ME-2 本次） | 數據性質與權責 |
| --- | --- | --- | --- | --- |
| `version`、`status` | 無 / `draft` | `2.0.0` / `rev1-c-me1a-draft` | **`2.1.0` / `rev1-c-me2-draft`** | 機構維護；加法升版 |
| `variant`、`units`、`data_basis`、`t9_gate` | 無 / `mm` / 無 / 無 | `C` / `mm` / `datasheet_estimate` / `required_untested` | 不變 | 機構維護；合約升版不等於 T9 放行 |
| `origin`、`outer`、`wall`、`corner_radius`、`cavity`、`clip`、`clearance` | `60×38`、`internal_height: 18`、`clearance: 0.5` | C 案 `85×50×24`（含夾 `30`）、方向餘隙與內腔座標 | 不變 | 機構維護；外形未變 |
| `pcb`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`z_height_limits`、`interfaces` | 僅 `pcb: 60×38×1.6`、`nfc_face: 1.5`、`nfc_diameter: 24` | C 案完整 G3 邊界（含 `HW3-01`/`02`/`03` 修訂） | **不變（與 `2.0.0` 一字未改）** | **硬體共同簽核**（待硬體於本 PR 留 `2.1.0` 同版簽核） |
| `enclosure_features` | 無 | 無 | **新增**：分模面、止口、邊托、NFC 盲觸溝、USB／側鍵／蜂鳴器細部、GNSS 座與同軸路徑、電芯圍欄與過線、背夾、探針／故障注入參數 | 機構維護；`cad_parametric_budget`，已完成 OCCT BREP **CAD 量測** |
| `compatibility`、`ownership` | 無 | `min_reader_major: 2`、拒用 v1、欄位權責 | 更新 `minor_from: "2.0.0"`、`revision_note`（附 `hardware/G3/check.py` 說明） | 機構維護；跨模組共識 |

## 跨領域審查紀錄

> 本表依 [變更流程](../docs/governance/CHANGE_CONTROL.md) 記錄歷程；`2.1.0`（ME-2）尚未取得硬體同版簽核與審核工作者核准前，不得宣稱共同審核完成。

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
| --- | --- | --- | --- |
| 產品負責人 | HW-1c · 2026-12-17 | 已選定 C 案（PCB `68×44×1.6`、外殼 `85×50×24`、含夾約 `30`、NFC `≤1.5`），待 T9 放行 | 外形總尺寸若有變動須重新決定（ME-2 未變動） |
| 硬體開發 | HW-3a · `a7634eb`（PR #6）；G3 輸出 `b8d5617`（PR #7） | 已於 PR #6 全欄同意 `2.0.0`；於 PR #7 交付 `ME2-envelope.step` 與 `probe.csv` | **待對 `2.1.0` 本次 PR 新 head 留六大硬體欄位同版簽核**；於後續 PR 更新 `hardware/G3/check.py` 接受 `2.x` |
| 機構開發 | ME-2（本次提交） | 已完成 `2.1.0` 升版、參數化 CAD（[enclosure_c.py](src/enclosure_c.py)）、STEP/STL 匯出、55/55 全殼最差干涉與故障注入複核（[check_interference.py](check_interference.py)）及舊腳本退役 | 待硬體同版簽核、審核核准合入及另案核准列印試裝 |
| 審核工作者 | PR #6 已核准合入 `001ed07`；ME-2 待 `jctixtw-star` 審核 | 待審核 ME-2 PR 與 [ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md) 三項裁決（ME2-01／02／03） | 最終審核 ME-2 PR 並決定合入 |
