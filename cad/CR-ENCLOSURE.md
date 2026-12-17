# CR-ME-01 ｜ `shared/enclosure_dims.json` 2.0.0（C 案）合約修訂與相容性說明

- **提出角色、任務與依據**：機構開發 · ME-1 · 2026-12-17。依 [變更申請範本](../templates/CHANGE_REQUEST.md)、[CR-HW-02](../hardware/CR-ME.md)、[M3 C 案評估](../hardware/M3.md)、[G2 BOM](../hardware/G2/BOM.csv)、[G2 會審](../hardware/G2/REVIEW.md)、[PRD v1.1](../docs/PRD.md) §2.1／§2.5 及 [工程護欄](../AGENTS.md)。
- **變更類型、負責領域、目標檔案及基準版本**：共用合約破壞性升版（Major `draft` → `2.0.0`）；機構開發維護，`pcb.*` 與電氣／射頻相關欄位由硬體開發共同簽核；目標檔案 [shared/enclosure_dims.json](../shared/enclosure_dims.json)；基準 `main@4d31411`。
- **產品需求決定紀錄**：產品負責人於 HW-1c（2026-12-17）已選定 C 案（PCB `68 × 44 × 1.6 mm`、外殼 `85 × 50 × 24 mm`、含閉合背夾約厚 `30 mm`、NFC 感應面成品 `≤ 1.5 mm`），並由審核工作者訂定 [T9 四組六項門檻](../hardware/BRINGUP.md)。本次未變更外殼總外形尺寸；任何總外形尺寸變更均須重新交產品負責人決定。
- **數據性質**：本版所有尺寸均屬**規格書估算**（含 [CR-HW-02](../hardware/CR-ME.md) 與 [M3](../hardware/M3.md) 之裝配預算與工程假設），**無 CAD 量測、無列印試裝、無實物驗證**。合約改版不等於 T9 放行。

## 現行內容與 2.0.0 擬議差異

單位均為 `mm`。`pcb` 與電氣／射頻耦合欄位標註「硬體簽核」者，須由硬體開發在 PR 針對同一提交留下簽核紀錄。

| 欄位路徑 | 舊版 `draft` | 新版 `2.0.0`（`rev1-c-me1-draft`） | 數據性質 | 權責與語意變更說明 |
| --- | --- | --- | --- | --- |
| `version`、`status`、`variant`、`data_basis`、`t9_gate` | 無 / `draft` | `2.0.0` / `rev1-c-me1-draft` / `C` / `datasheet_estimate` / `required_untested` | 規格書估算 | 機構維護；顯式宣告版號、C 案草案態與 T9 未測狀態 |
| `units` | `mm` | `mm` | 規格書估算 | 沿用 `mm` |
| `origin` | 無 | 裸板外接矩形左上正面 `(0, 0, 0)`；`+x` 右、`+y` 下朝 Wi-Fi 尾、`+z` 朝外 NFC 面 | 規格書估算 | 機構／硬體共核；對應 M1 基準 |
| `outer`、`wall`、`corner_radius` | 無 / `2` / `4` | 外殼 `85 × 50 × 24`（`x:[-3,47]`、`y:[-3,82]`、`z:[-15.5,8.5]`）、壁厚 `2.0`、圓角 `{outer: 4.0, inner: 2.0}` | 規格書估算 | 機構維護；由純量 `corner_radius` 升為內外圓角物件，不含充電插頭 |
| `cavity`（取代 `internal_height`） | `internal_height: 18` | `81 × 46 × 20`（`x:[-1,45]`、`y:[-1,80]`、`z:[-13.5,6.5]`） | 規格書估算 | 機構維護；移除歧義純量 `internal_height`，明列相對板面 `z=0` 之上下內壁 |
| `clip` | 無 | 背側 `-z` 閉合凸估 `6.0`，含夾總厚約 `30.0`（極值 `z=-21.5`），`y_max=52.0`，夾力繞過電芯 | 規格書估算 | 機構維護；詳 M1，外殼背夾細部待 ME-2 |
| `clearance` | 純量 `0.5`（全周同隙） | 方向物件 `{left: 1, right: 1, top: 1, tail_from_antenna_nominal_tip: 6, tail_from_antenna_max_tip: 5.5, tail_budgeted_min: 5, uniform_all_around: false}` | 規格書估算 | 機構維護；破壞性改為物件，杜絕舊讀者套用 `pcb.length + 2*clearance` |
| `pcb` | `60 × 38 × 1.6` | `68 × 44 × 1.6`（公差上限 `1.8`）、不含懸伸天線、`corner_radius_min: 1.5`、頂切口 `x:[14,30], y:[0,8]`（內角 `R≤1.0`）、淨面積估 `2864 mm²`、邊托固定草案 | 規格書估算 | **硬體簽核**（板框、切口、板厚、邊托禁放帶） |
| `gnss_pocket` | 無 | `AP.12F.07.0045A` 朝 `-y`、座 `16×8×16`（件 `13.7×6.22×13.7`）、背面左側同軸槽 `x:[0,3]`（線徑上限 `1.23`、線長 `45±2.5`） | 規格書估算 | **硬體簽核**（天線方向、切口與同軸路徑） |
| `wifi_keepout` | 無 | `ESP32-S3-WROOM-1-N16` 落板 `x:[13,31], y:[48.5,68]`、懸伸 `y:[68,74]`（上限 `74.5`、`z:[0,1]`）、非 Wi-Fi 止於 `y≤52`、尾空 `y:[68,80]`、各向淨空表 | 規格書估算 | **硬體簽核**（懸伸區、饋點地、禁壓與 T9 偏離值） |
| `nfc`（取代 `nfc_face`、`nfc_diameter`） | `nfc_face: 1.5`、`nfc_diameter: 24` | 中心 `(18,24)`、線圈 `Ø24`、非金屬帶 `Ø26 (R=13)`、窗厚 `{nominal: 1.2, tolerance_and_finish_max: 0.3, finished_max: 1.5}`、窗下元件 `≤3.6` | 規格書估算 | **硬體簽核**（線圈尺寸、鐵氧體側、窗厚與元件限高） |
| `battery_envelope` | 無 | `LP803040` 上限估 `41×30.5×8.3`＋膨脹 `1.0`、背窗 `x:[3,35], y:[9,51]`、背側板件 `0.0 mm`、黏固隔離 `0.5`、探頭與間隙 `0.8` | 規格書估算 | **硬體簽核**（電芯包絡與背側禁件，待供應商簽圖） |
| `z_height_limits` | 無 | 正面（`z=0` 起）與背面（PCB 底面起）分區元件高度上限 | 規格書估算 | **硬體簽核**（供 G3 佈局高度 DRC） |
| `interfaces` | 無 | `J1` USB-C、`BZ1` 壓電、`J2` 電池座（擬議）、`SW1` 側鍵（待 G2-02 確認）、`J5` 同軸座、`J4` 線圈焊盤（擬議）、`J3` 七點救援 | 規格書估算 | **硬體簽核**（各介面座標範圍與電氣配合） |
| `compatibility`、`ownership` | 無 | 宣告 `min_reader_major: 2`、拒用舊版與禁止回填舊尺寸、欄位權責清單 | 規格書估算 | 機構維護；跨模組共識 |

## 相容性規則、既有讀者行為與生效順序

1. **強制拒用舊讀者，禁止回填舊尺寸**：
   - 新版 `2.0.0` 為**破壞性改版**。任何新讀者必須先檢查 `version` 主版號為 `2` 且 `units == "mm"`；遇不支援的主版號須明確報錯退出，**嚴禁**靜默回填舊版 `60 × 38`、全周同隙或 `1.5 mm` 名義窗厚。
   - 既有 Scope A 腳本 [cad/hello.py](hello.py) 與 [cad/src/hello_enclosure.py](src/hello_enclosure.py) 均未檢查版號，且假設全周同隙（會將 `68 mm` 板誤算為 `74 mm` 殼長而非 `85 mm`）並將 `nfc_face` 當成名義切深而非成品上限。
   - 本次刻意將 `clearance` 改為物件、以 `cavity` 取代 `internal_height`、以 `nfc` 取代 `nfc_face` 與 `nfc_diameter`。經實測驗證，未升級之 `cad/hello.py`（`KeyError: 'nfc_face'`）與 `cad/src/hello_enclosure.py`（`TypeError`）在讀取 `2.0.0` 時均會**立即報錯拒用**，不會靜默輸出錯誤幾何。
2. **相依版本與生效順序**：
   - 本 PR（`role/mechanical`）為 ME-1，**只修改機構文件與 `shared/enclosure_dims.json`**，不改動 `cad/hello.py`、`cad/src/hello_enclosure.py` 或任何硬體／韌體／軟體程式。
   - 本 PR 須由硬體開發對同一提交之 `pcb.*` 與電氣／射頻欄位留下簽核紀錄，並由審核工作者 `jctixtw-star` 核准後經 GitHub 自動化合入 `main` 方生效。
   - 生效後之接續順序：① 硬體依 `2.0.0` 與 [ME-1 佈局邊界](ME-1-LAYOUT-BOUNDARIES.md) 進行 G3 佈局並匯出初稿 3D；② 機構於 ME-2 另案升級 `cad/` 腳本以支援 `2.0.0` 並建立完整參數化外殼與裝配干涉模型。
   - `shared/hardware_pins.json`（`2.0.0 / rev1-g2`）、`event_schema.json`、`api_contract.json` 與 `health_schema.json` 本次均不變更。
3. **驗收條件與變更失敗處置**：
   - **驗收條件**：`golf-contracts` CI 通過；`shared/enclosure_dims.json` 各軸幾何加總自洽；既有 v1 讀者確認會拒用而非靜默誤算；硬體對 `pcb.*` 與電氣欄位同版簽核；審核工作者裁決待決事項並核准。
   - **失敗處置**：若 G3 佈局發現板框、介面區或高度上限無法收斂，退回本合約出新版草案重審；若未來 T9 實測（四組六項）未過，C 案不放行，依 [CR-HW-02](../hardware/CR-ME.md) 與 [BRINGUP.md](../hardware/BRINGUP.md) 退回 A 或 B 案並交產品負責人重新決定外形尺寸後另提 CR。

## 跨領域審查紀錄

> 本表依 [變更流程](../docs/governance/CHANGE_CONTROL.md) 記錄同一送審版本之審查狀態；未取得硬體與審核工作者意見前，不得宣稱共同審核完成。

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
| --- | --- | --- | --- |
| 產品負責人 | HW-1c · 2026-12-17 | 已選定 C 案（PCB `68×44×1.6`、外殼 `85×50×24`、含夾約 `30`、NFC `≤1.5`），待 T9 放行 | 外形總尺寸若有變動須重新決定 |
| 機構開發 | ME-1（本 PR） | 已依 CR-HW-02 更新 `shared/enclosure_dims.json` 至 `2.0.0` 並產出 G3 佈局邊界表，全數為規格書估算 | 待 ME-2 接手 G3 3D 進行外殼 CAD、探針治具、線束與按鍵細部 |
| 硬體開發 | 待 PR 同版簽核 | 待硬體於 PR 針對 `pcb.*`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`interfaces` 與 [佈局邊界表](ME-1-LAYOUT-BOUNDARIES.md) 留同版簽核紀錄 | 確認 `J2` 落點／過線缺口、邊托禁放帶、`SW1`（G2-02）、`J2` 實物 3D 高度 |
| 審核工作者 | 待 `jctixtw-star` 審核 | 待審核 ME-1 PR 與[待決技術事項](ME-1-LAYOUT-BOUNDARIES.md) | 裁決固定方式、`J2` 落點、`SW1` 方向、v2.0.0 破相容策略 |
