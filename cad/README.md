# 機構開發入口（CAD、干涉複核與尺寸合約）

本目錄存放 Golf Tracker C 案參數化外殼 CAD 原始碼、STEP/STL 輸出、G3 最差公差全殼干涉複核腳本、尺寸合約變更紀錄與跨領域邊界文件。需求見 [PRD v1.1](../docs/PRD.md)，協作規範見 [工程護欄](../AGENTS.md) 與 [機構開發執掌](../roles/MECHANICAL.md)。

## 現行狀態（ME-2 · 2026-12-17）

- **選定方案**：產品負責人已選定 **C 案**（PCB `68 × 44 × 1.6 mm`、外殼 `85 × 50 × 24 mm`、含閉合背夾約厚 `30 mm`、NFC 感應面成品 `≤ 1.5 mm`），**待 [T9 四組六項門檻](../hardware/BRINGUP.md) 實測放行**。
- **尺寸合約（SSOT）**：[shared/enclosure_dims.json](../shared/enclosure_dims.json) 已於 ME-2 以相容加法升版至 **`version: "2.1.0"`、`status: "rev1-c-me2-draft"`**（新增機構端 `enclosure_features`，六大硬體欄位與 `2.0.0` 完全一致）。
- **數據性質**：外殼體積、包絡、NFC 窗厚（名義 `1.2000 mm`）、55 項最差公差 3D 間隙與同軸彎曲半徑（`R_min = 6.38 mm`）皆為 **CAD 量測（OCCT BREP）**；元件外形、電芯與膨脹餘量仍為 **規格書估算**。**尚未執行 3D 列印試裝、實物組裝或 T9 實測。**
- **跨領域簽核**：本次 PR 涉及 `shared/enclosure_dims.json` 升版，須由硬體開發在 PR 對 `pcb`、`gnss_pocket`、`wifi_keepout`、`nfc`、`battery_envelope`、`interfaces` 留同版簽核紀錄後，交審核工作者 `jctixtw-star` 核准。

## 目錄內容與可重跑指令

所有指令均於**儲存庫根目錄**執行（Windows 單一前景指令，單工執行）：

```powershell
# 1. 產生 C 案參數化上下殼與側鍵 STEP/STL，並執行回讀與 NFC 窗厚量測
cad/.venv/Scripts/python.exe cad/src/enclosure_c.py

# 2. 匯入 cad/output/ 與 hardware/G3/ME2-envelope.step，於最差板厚 1.8 mm / 背件再移 -0.20 mm
#    執行全殼 55 項干涉、探針可達性、同軸彎曲半徑與故意注入碰撞拒用驗證
cad/.venv/Scripts/python.exe cad/check_interference.py

# 3. 驗證五份 shared/*.json、2.1.0 合約算術、舊腳本退役、STEP/STL 存在性與文件相對連結
python -I cad/verify_me1.py
```

### 原始碼、輸出與文件索引

- [cad/src/enclosure_c.py](src/enclosure_c.py) — C 案參數化外殼（`build123d`），全部尺寸讀自 `shared/enclosure_dims.json`，零腳本常數
- [cad/check_interference.py](check_interference.py) — G3 裝殼最差公差 3D 干涉、探針可達性與故障注入驗證腳本
- [cad/verify_me1.py](verify_me1.py) — 合約算術、2D 禁放區、舊版退役與文件連結稽核腳本
- `cad/output/` — C 案 v2.1.0 匯出成果：
  - `enclosure_c_upper.step` / `enclosure_c_upper.stl`（上殼 `+Z` NFC 面）
  - `enclosure_c_lower.step` / `enclosure_c_lower.stl`（下殼 `-Z` 與背夾）
  - `enclosure_c_button.step` / `enclosure_c_button.stl`（齊平防脫側鍵壓頭）
  - `enclosure_c_assembly.step`（三件總組）
- [cad/ME-2-INTERFERENCE.md](ME-2-INTERFERENCE.md) — ME-2 完整最小間隙表、模型版次、未驗證配合清單（CAD／列印／實物）與待決事項
- [cad/CR-ENCLOSURE.md](CR-ENCLOSURE.md) — `shared/enclosure_dims.json` `draft → 2.0.0 → 2.1.0` 合約變更、相容性與跨領域審查紀錄
- [cad/ME-1-LAYOUT-BOUNDARIES.md](ME-1-LAYOUT-BOUNDARIES.md) — C 案 G3 佈局邊界表（ME-1 / ME-1a 基準）
- [cad/HANDOFF.md](HANDOFF.md) — ME-2 交接單

## Scope A 舊版腳本退役聲明

既有 [cad/hello.py](hello.py) 與 [cad/src/hello_enclosure.py](src/hello_enclosure.py) 原屬 Scope A（舊版 v1 `60 × 38` 草案），**已於 ME-2 明確退役**並改為顯式拒絕執行（退出碼非 0，禁止回填 v1 尺寸）；對應之舊檔 `cad/output/test_box.{step,stl}` 已移除。
