# CR-ME-01 ｜ `shared/enclosure_dims.json` 2.0.0（C 案）合約修訂與相容性說明

- **提出角色、任務與依據**：機構開發 · ME-1 / ME-1a · 2026-12-17。依 [變更申請範本](../templates/CHANGE_REQUEST.md)、[CR-HW-02](../hardware/CR-ME.md)、[M3 C 案評估](../hardware/M3.md)、[G2 BOM](../hardware/G2/BOM.csv)、[G2 會審](../hardware/G2/REVIEW.md)、PR #6 硬體簽核留言（HW-3 · comment `7796915733`）、[PRD v1.1](../docs/PRD.md) §2.1／§2.5 及 [工程護欄](../AGENTS.md)。
- **變更類型、負責領域、目標檔案及基準版本**：共用合約破壞性升版（Major `draft` → `2.0.0`）；機構開發維護，`pcb.*` 與電氣／射頻相關欄位由硬體開發共同簽核；目標檔案 [shared/enclosure_dims.json](../shared/enclosure_dims.json)；基準 `main@4d31411`。
- **版號與 ME-1a 修訂說明**：PR #6 尚未合入 `main`（主線仍為無版號 `draft`），故維持主版號 **`version: "2.0.0"`** 不跳號，並將狀態標記由 `rev1-c-me1-draft`（`025a526`）更新為 **`rev1-c-me1a-draft`** 以明確區分依 HW-3 意見修訂後的新審查版本。
- **產品需求決定紀錄**：產品負責人於 HW-1c（2026-12-17）已選定 C 案（PCB `68 × 44 × 1.6 mm`、外殼 `85 × 50 × 24 mm`、含閉合背夾約厚 `30 mm`、NFC 感應面成品 `≤ 1.5 mm`），並由審核工作者訂定 [T9 四組六項門檻](../hardware/BRINGUP.md)。ME-1 / ME-1a 均未變更外殼總外形尺寸；任何總外形尺寸變更均須重新交產品負責人決定。
- **數據性質**：本版所有尺寸均屬**規格書估算**（含原廠 PDF 工程圖與 [CR-HW-02](../hardware/CR-ME.md)／[M3](../hardware/M3.md) 裝配預算），**無 CAD 幾何量測、無列印試裝、無實物驗證**。合約改版不等於 T9 放行。

## 現行內容與 2.0.0（`rev1-c-me1a-draft`）擬議差異

單位均為 `mm`。`pcb` 與電氣／射頻耦合欄位標註「硬體簽核」者，須由硬體開發在 PR #6 針對 ME-1a 新提交留下同版簽核紀錄。

| 欄位路徑 | 舊版 `draft` | 新版 `2.0.0`（`rev1-c-me1a-draft`） | 數據性質 | 權責與語意變更說明 |
| --- | --- | --- | --- | --- |
| `version`、`status`、`variant`、`data_basis`、`t9_gate` | 無 / `draft` | `2.0.0` / `rev1-c-me1a-draft` / `C` / `datasheet_estimate` / `required_untested` | 規格書估算 | 機構維護；顯式宣告版號、ME-1a 修訂態與 T9 未測狀態 |
| `units` | `mm` | `mm` | 規格書估算 | 沿用 `mm` |
| `origin` | 無 | 裸板外接矩形左上正面 `(0, 0, 0)`；`+x` 右、`+y` 下朝 Wi-Fi 尾、`+z` 朝外 NFC 面 | 規格書估算 | 機構／硬體共核；對應 M1 基準 |
| `outer`、`wall`、`corner_radius` | 無 / `2` / `4` | 外殼 `85 × 50 × 24`（`x:[-3,47]`、`y:[-3,82]`、`z:[-15.5,8.5]`）、壁厚 `2.0`、圓角 `{outer: 4.0, inner: 2.0}` | 規格書估算 | 機構維護；由純量 `corner_radius` 升為內外圓角物件，不含充電插頭 |
| `cavity`（取代 `internal_height`） | `internal_height: 18` | `81 × 46 × 20`（`x:[-1,45]`、`y:[-1,80]`、`z:[-13.5,6.5]`） | 規格書估算 | 機構維護；移除歧義純量 `internal_height`，明列相對板面 `z=0` 之上下內壁 |
| `clip` | 無 | 背側 `-z` 閉合凸估 `6.0`，含夾總厚約 `30.0`（極值 `z=-21.5`），`y_max=52.0`，夾力繞過電芯 | 規格書估算 | 機構維護；詳 M1，外殼背夾細部待 ME-2 |
| `clearance` | 純量 `0.5`（全周同隙） | 方向物件 `{left: 1, right: 1, top: 1, tail_from_antenna_nominal_tip: 6, tail_from_antenna_max_tip: 5.5, tail_budgeted_min: 5, uniform_all_around: false}` | 規格書估算 | 機構維護；破壞性改為物件，杜絕舊讀者套用 `pcb.length + 2*clearance` |
| `pcb` | `60 × 38 × 1.6` | `68 × 44 × 1.6`（公差上限 `1.8`）、不含懸伸天線、`corner_radius_min: 1.5`、頂切口 `x:[14,30], y:[0,8]`（內角 `R≤1.0`）、淨面積估 `2864 mm²`、邊托固定草案（`1.5 mm` 限 SMD 元件禁放，豁免 `J1`/`SW1`/切口/缺口） | 規格書估算 | **硬體簽核**（HW-3 已同意 `025a526`，ME-1a 補齊 `keepout_scope`） |
| `gnss_pocket` | 無 | `AP.12F.07.0045A` 朝 `-y`、座 `16×8×16`（件 `13.7×6.22×13.7`）；**ME-1a（HW3-03）**：新增 `coax_routing` 明訂同軸主路徑由頂部切口直接走正面 `+z` 至 `J5`，`coax_channel_back`（`x:[0,3]`）改為 `slack_storage_only`（餘長收線），並明訂 `prohibit_crossing_1mm_side_gap: true` | 規格書估算 | **硬體簽核**（依 HW3-03 修訂後待重新簽核） |
| `wifi_keepout` | 無 | `ESP32-S3-WROOM-1-N16` 落板 `x:[13,31], y:[48.5,68]`、懸伸 `y:[68,74]`（上限 `74.5`、`z:[0,1]`）、非 Wi-Fi 止於 `y≤52`、尾空 `y:[68,80]`、各向淨空表 | 規格書估算 | **硬體簽核**（HW-3 已同意 `025a526`） |
| `nfc`（取代 `nfc_face`、`nfc_diameter`） | `nfc_face: 1.5`、`nfc_diameter: 24` | 中心 `(18,24)`、線圈 `Ø24`、非金屬帶 `Ø26 (R=13)`、窗厚 `{nominal: 1.2, tolerance_and_finish_max: 0.3, finished_max: 1.5}`、窗下元件 `≤3.6` | 規格書估算 | **硬體簽核**（HW-3 已同意 `025a526`） |
| `battery_envelope` | 無 | `LP803040` 上限估 `41×30.5×8.3`＋膨脹 `1.0`、背窗 `x:[3,35], y:[9,51]`、背側板件 `0.0 mm`、黏固隔離 `0.5`、探頭與間隙 `0.8` | 規格書估算 | **硬體簽核**（HW-3 已同意 `025a526`） |
| `z_height_limits` | 無 | 正面（`z=0` 起）與背面（PCB 底面起）分區元件高度上限 | 規格書估算 | **硬體簽核**（供 G3 佈局高度 DRC） |
| `interfaces` | 無 | `J1`/`BZ1`/`J5`/`J4`/`J3` 沿用（`J3` 增 `orientation_flexible_xy: true`）；**ME-1a（HW3-01）**：`J2` `proposed_y` 放寬為 `[38.0, 48.0]`（寬 `10.0`），並明列 `extraction_clear_y: [39.0, 47.0]`；**ME-1a（HW3-02）**：`SW1` 改側按 SMD、`x:[0.0, 5.0], y:[29.5, 38.0]`（候選 Panasonic `EVQPUL02K` `1.6 N`，`travel_min: 0.25`、`height_max: 2.5`） | 規格書估算 | **硬體簽核**（依 HW3-01／HW3-02 修訂後待重新簽核） |
| `compatibility`、`ownership` | 無 | 宣告 `min_reader_major: 2`、ME-1a 修訂摘要、拒用舊版與禁止回填舊尺寸、欄位權責清單 | 規格書估算 | 機構維護；跨模組共識 |

## 相容性規則、既有讀者行為與生效順序

1. **強制拒用舊讀者，禁止回填舊尺寸**：
   - 新版 `2.0.0` 為**破壞性改版**。任何新讀者必須先檢查 `version` 主版號為 `2` 且 `units == "mm"`；遇不支援的主版號須明確報錯退出，**嚴禁**靜默回填舊版 `60 × 38`、全周同隙或 `1.5 mm` 名義窗厚。
   - 既有 Scope A 腳本 [cad/hello.py](hello.py) 與 [cad/src/hello_enclosure.py](src/hello_enclosure.py) 均未檢查版號，且假設全周同隙（會將 `68 mm` 板誤算為 `74 mm` 殼長而非 `85 mm`）並將 `nfc_face` 當成名義切深而非成品上限。
   - 本版保留以 `clearance`（物件）、`cavity`、`nfc` 取代舊純量欄位之破相容設計，確保未升級之 `cad/hello.py`（`KeyError: 'nfc_face'`）與 `cad/src/hello_enclosure.py`（`TypeError`）皆立即拋錯拒用。
2. **相依版本與 ME-1a 審查前變動相容性**：
   - 本次新增之 `gnss_pocket.coax_routing`、`interfaces.battery_connector.extraction_clear_y`、`interfaces.power_key` 側按屬性、`pcb.mounting.keepout_scope` 與 `interfaces.service_uart0.orientation_flexible_xy` 均在 `2.0.0` 合入主線前完成，尚未有已合入之下游 v2 讀者依賴 `025a526`；[cad/verify_me1.py](verify_me1.py) 已同步對齊 `rev1-c-me1a-draft`。
   - 本 PR 仍**只修改 `cad/` 與 `shared/enclosure_dims.json`**，不改動既有 `cad/hello.py`、`cad/src/hello_enclosure.py` 或任何硬體／韌體／軟體程式。
   - 生效順序：① 硬體開發針對 ME-1a 新提交完成重新簽核；② 審核工作者 `jctixtw-star` 核准後由 GitHub 自動化合入 `main`；③ 硬體依 `2.0.0` 進行 G3 佈局（並於 G3 前另案更新 `SW1` 側按 BOM／原理圖）匯出 3D；④ 機構於 ME-2 升級 `cad/` 腳本並完成完整外殼與裝配 CAD。
3. **驗收條件與變更失敗處置**：
   - **驗收條件**：`golf-contracts` CI 通過；`python -I cad/verify_me1.py` 全部通過；既有 v1 讀者確認拒用；硬體針對 ME-1a 新提交留全欄同意之同版簽核；審核工作者核准。
   - **失敗處置**：若 G3 佈局發現邊界無法收斂，退回本合約出新版草案重審；若未來 T9 實測（四組六項）未過，C 案不放行，依 [CR-HW-02](../hardware/CR-ME.md) 與 [BRINGUP.md](../hardware/BRINGUP.md) 退回 A 或 B 案並交產品負責人重新決定外形尺寸後另提 CR。

## 跨領域審查紀錄

> 本表依 [變更流程](../docs/governance/CHANGE_CONTROL.md) 記錄審查歷程；ME-1a 新提交尚未取得硬體重新簽核與審核工作者核准前，不得宣稱共同審核完成。

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
| --- | --- | --- | --- |
| 產品負責人 | HW-1c · 2026-12-17 | 已選定 C 案（PCB `68×44×1.6`、外殼 `85×50×24`、含夾約 `30`、NFC `≤1.5`），待 T9 放行 | 外形總尺寸若有變動須重新決定 |
| 硬體開發 | HW-3 · `025a526`（[comment-7796915733](https://github.com/golfamigo/golf-tracker/pull/6#issuecomment-7796915733)） | `pcb`/`wifi_keepout`/`nfc`/`battery_envelope`/`J1`/`BZ1`/`J5`/`J4`/`J3` 同意；確認 `J1` 背錨腳 `x ≥ 37.21` 且腳長 `1.01`、`J2` 插合高 `~5.75 ≤ 5.8`；提出 `HW3-01`（`J2` Y 過窄不同意）、`HW3-02`（`SW1` 改側按放寬）、`HW3-03`（GNSS 同軸正面直進） | **待對 ME-1a 新提交重新簽核**；`SW1` 改選側按於 G3 前另案更新 BOM／原理圖 |
| 機構開發 | ME-1a（本提交） | 已依 `HW3-01`/`02`/`03` 全數修訂 `shared/enclosure_dims.json` 與 `cad/` 文件，納入 [verify_me1.py](verify_me1.py) 並通過全部幾何與相容檢查 | 待硬體重簽與審核核准後，於 ME-2 接手 G3 3D 設計外殼 |
| 審核工作者 | 待 `jctixtw-star` 審核 | 已裁決 `SW1` 採側按 SMD（ME1-03 做法二）；待硬體對 ME-1a 新提交簽核後進行 PR #6 技術審核與 Approve | 最終審核 PR #6 與 ME-1a 新提交 |
