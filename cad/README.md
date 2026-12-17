# 機構開發入口（CAD 與尺寸合約）

本目錄存放 Golf Tracker 參數化機構模型、尺寸合約變更紀錄與跨領域佈局邊界文件。需求見 [PRD v1.1](../docs/PRD.md)，協作規範見 [工程護欄](../AGENTS.md) 與 [機構開發執掌](../roles/MECHANICAL.md)。

## 現行狀態（ME-1 · 2026-12-17）

- **選定方案**：產品負責人已選定 **C 案**（PCB `68 × 44 × 1.6 mm`、外殼 `85 × 50 × 24 mm`、含閉合背夾約厚 `30 mm`、NFC 感應面成品 `≤ 1.5 mm`），**待 [T9 四組六項門檻](../hardware/BRINGUP.md) 實測放行**。
- **尺寸合約（SSOT）**：[shared/enclosure_dims.json](../shared/enclosure_dims.json) 已依 [CR-HW-02](../hardware/CR-ME.md) 更新為 `version: "2.0.0"`、`status: "rev1-c-me1-draft"`。
- **數據性質**：ME-1 所有數值均為**規格書估算**（含裝配公差假設），**尚未執行 CAD 幾何量測、列印試裝或實物驗證**。
- **硬體共同簽核**：`pcb.*` 及電氣／射頻相關欄位須由硬體開發在 ME-1 PR 針對同一提交留下簽核紀錄後，方完成共同審核。

## ME-1 文件索引

- [尺寸合約變更與相容性說明（CR-ME-01）](CR-ENCLOSURE.md) — `shared/enclosure_dims.json` 由 `draft` 升至 `2.0.0` 之欄位對照、破相容規則與審查表
- [C 案 G3 佈局邊界表與待決事項](ME-1-LAYOUT-BOUNDARIES.md) — 給硬體 G3 佈局之板框、原點、固定方式、正背面高度上限、禁放區、介面位置範圍及待裁決技術事項
- [ME-1 交接單](HANDOFF.md) — 分支、基準、驗證證據、未執行項目與接續條件

## Scope A 舊版 CAD 腳本說明

既有 [cad/hello.py](hello.py)、[cad/src/hello_enclosure.py](src/hello_enclosure.py) 與 `cad/output/test_box.{step,stl}` 屬於 Scope A（舊版 `60 × 38` 草案）驗證骨架。依 ME-1 邊界，本次不改動 CAD 腳本；且 `shared/enclosure_dims.json` `2.0.0` 採破壞性結構更新，上述未升級腳本讀取 `2.0.0` 時會明確拋錯拒用（不回填舊尺寸）。將於硬體完成 G3 佈局初稿並匯出 3D 後，在 **ME-2** 另案升級 CAD 腳本與完整參數化外殼模型。
