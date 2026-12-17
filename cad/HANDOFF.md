# ME-2 交接單 ｜ C 案外殼參數化 CAD 與 G3 裝殼干涉複核

依 [交接範本](../templates/HANDOFF.md) 與 [交接規範](../docs/governance/HANDOFF.md) 記錄。**外殼幾何、窗厚與全殼間隙均為 CAD 量測（OCCT BREP）；元件外形與電芯餘量仍為規格書估算；未列印、未開模、未報價、未下單、未實測。**

## 1. 任務、交出角色、接收角色及日期

- **任務**：ME-2 ｜ C 案外殼參數化 CAD 與 G3 裝殼干涉複核
- **交出角色**：機構開發（2026-12-17）
- **接收角色**：
  - **硬體開發**：於本次 PR 對 `shared/enclosure_dims.json` `2.1.0` 之六大硬體欄位（`pcb`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`interfaces`）留同版簽核，並於後續硬體 PR 更新 `hardware/G3/check.py` 接受主版號 `2.x`
  - **審核工作者 `jctixtw-star`**：審核本次 PR、裁決 [ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md) 三項事項（`ME2-01`／`02`／`03`）並核准觸發自動合併
  - **機構開發後續任務**：待核准另案啟動 3D 列印試裝與細部卡扣／密封實測

## 2. 分支、Worktree、提交、PR 及合約版本

- **基準主線**：`main@b8d5617`
- **分支與 Worktree**：`role/mechanical`（專屬機構開發工作目錄）
- **提交與 PR**：`role/mechanical` → `main`（提交雜湊與 PR 編號見本次 PR 頁面；待 `jctixtw-star` 核准後由 GitHub 自動合併，不手動合併）
- **合約版本**：[shared/enclosure_dims.json](../shared/enclosure_dims.json) `version: "2.1.0"`、`status: "rev1-c-me2-draft"`（其餘四份 `shared/*.json` 未改）

## 3. 已完成項目與成果位置

1. **SSOT 加法升版（`2.0.0` → `2.1.0`）**：於 [shared/enclosure_dims.json](../shared/enclosure_dims.json) 新增純機構端 `enclosure_features`（分模面、止口、邊托、NFC 盲觸溝、USB／側鍵／蜂鳴器細部、GNSS 座與同軸路徑、電芯圍欄、背夾、探針與故障注入參數）；六大硬體欄位與外形尺寸 `85 × 50 × 24`（含夾 `30`）完全不變。
2. **參數化外殼 CAD 與 STEP/STL 匯出**：新增 [cad/src/enclosure_c.py](src/enclosure_c.py)（`build123d`，100% 讀取 `enclosure_dims`，零常數硬編碼），產出並回讀驗證 `cad/output/enclosure_c_{upper,lower,button}.{step,stl}` 與 `enclosure_c_assembly.step`（NFC `R=13` 名義窗厚 `1.2000 mm ≤ 1.50 mm` 成品上限、三件自干涉 `0.0000 mm³`）。
3. **G3 最差公差全殼干涉與故障注入腳本**：新增 [cad/check_interference.py](check_interference.py)（根目錄可重跑），於 `1.8 mm` 最差板厚與背件 `-0.20 mm` 偏移下完成 55 項 BREP 干涉、探針可達性（`J3` 7 墊＋`J4` 2 墊＋正面 55 TP＋背面 30 TP）、GNSS 同軸長度（`43.00 mm`）與彎曲半徑（`R_min=6.38 mm`）及故意注入碰撞（`J2 +1.50 mm Z` 檢出 `70.3500 mm³` 拒用）複核，全數通過。
4. **舊版 Scope A 明確退役**：將 [cad/hello.py](hello.py) 與 [cad/src/hello_enclosure.py](src/hello_enclosure.py) 改為顯式退役拒用（禁止回填 v1 尺寸），移除過時之 `cad/output/test_box.{step,stl}`。
5. **報告與文件同步**：新增 [cad/ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md)，更新 [cad/verify_me1.py](verify_me1.py)、[cad/CR-ENCLOSURE.md](CR-ENCLOSURE.md)、[cad/README.md](README.md) 與本交接單。

## 4. 未提交修改、未完成事項與阻礙

- **未提交修改**：提交推送前所有變更均限於 `shared/enclosure_dims.json` 與 `cad/`，無跨界修改。
- **已知相依影響（非阻礙，已列 `ME2-01`）**：`hardware/G3/check.py` 第 47 行目前比對精確字串 `dim["version"] == "2.0.0"`；依 ME-2 邊界不得改動 `hardware/`，須由硬體於下一 PR 放寬為 `2.x`。
- **未完成事項（不在本次範圍）**：列印試裝、卡扣／密封唇實體打樣、探針治具設計、實物組裝與 T9 實測。

## 5. 已執行驗證、環境、結果及證據

- **環境**：Windows PowerShell，單一前景指令、單工執行；Python 3.10+ 與 `cad/.venv`（`build123d` / OCCT）。
- **成功**：
  1. `cad/.venv/Scripts/python.exe cad/src/enclosure_c.py` — 通過：三件實體有效、總包絡 `50.00 × 85.00 × 30.00 mm`（殼厚 `24.00 mm`）、NFC 整圓名義窗厚 `1.2000 mm`、三件自干涉 `0.0000 mm³`。
  2. `cad/.venv/Scripts/python.exe cad/check_interference.py` — 通過：**55 / 55 項通過（0 項失敗）**，完整表見 [ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md) §2；故障注入 `J2 (+1.50 mm Z)` 檢出 `70.3500 mm³` 重疊並拒用。
  3. `python -I cad/verify_me1.py` — 通過：五份 `shared/*.json` 有效、`2.1.0` 合約與 `enclosure_features` 算術一致、2D 正面零重疊、舊腳本退役且回傳非 0、7 份新 STEP/STL 存在、全部文件相對連結有效且零本機私人路徑。
  4. `cad/hello.py` 與 `cad/src/hello_enclosure.py` 單獨實跑 — 通過（預期拒用）：兩者均輸出 `[RETIRED]` 並以非 0 退出，未回填 v1 尺寸。
- **失敗**：無（過程中曾抓出上殼止口槽內側 `0.01 mm` 薄邊干涉、側鍵法蘭重疊方向干涉與同軸雙平面曲率 `R_min < 6.0 mm`，均已於最終版本修正並重跑全數通過）。

## 6. 未執行項目與原因

- **跳過 — 3D 列印試裝、開模、報價、下單與實物量測**：ME-2 任務明示禁止，待審核另案授權。
- **跳過 — T9 四組六項實測（NFC／GNSS／Wi-Fi／6 小時續航／防潑密封）**：尚未有實物 PCBA 與列印件。
- **跳過 — 硬體、韌體、後端、前端建置測試**：本次未改動上述模組（且已知 `hardware/G3/check.py` 需硬體另行更新 `2.x` 比對）。

## 7. 跨領域確認、退件或核准紀錄

- **已核准基準**：PR #6（`001ed07`）已由硬體（HW-3a）與審核工作者完成 `2.0.0` 簽核合入；PR #7（`b8d5617`）交付 G3 3D 輸入。
- **待確認（本次 PR）**：待硬體開發對 `2.1.0` 新 head 留六大硬體欄位同版簽核；待審核工作者 `jctixtw-star` 審核 ME-2 PR 與三項待決事項。

## 8. 自動合併狀態與主線提交

- PR 建立後待 `golf-contracts` CI 綠燈、硬體同版簽核與 `jctixtw-star` Approve 後由 GitHub 自動合併至 `main`；本角色不得手動合併。

## 9. 接手範圍、待決問題及決定者

- **待決項目**（詳 [ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md) §4）：
  1. `ME2-01`：`enclosure_dims 2.1.0` 單一 SSOT 與 `hardware/G3/check.py` 接受 `2.x`（決定者：審核工作者＋硬體開發）
  2. `ME2-02`：分模面防潑止口＋PORON 壓墊＋列印版彈性卡扣（免穿板螺絲）vs 外擴微螺絲柱（決定者：審核工作者；若需擴寬外形則交產品負責人）
  3. `ME2-03`：GNSS `45 mm` 同軸主走正面頂切口螺旋入 `J5`、背面 `-Z` 槽作備用餘長（決定者：審核工作者＋硬體開發，實線待列印試裝複核）
- **後續接手條件**：本 PR 合入後，由審核工作者另案授權 3D 列印試裝，依 [ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md) §3 清單逐項驗證實體配合。
