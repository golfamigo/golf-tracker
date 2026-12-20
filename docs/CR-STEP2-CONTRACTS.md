# 變更申請：第 2 步合約修訂（關卡 A）

- **提出角色、任務與依據**：軟體開發；第 2 步「上傳不漏不重複」重大設計之關卡 A（先改 SSOT，核准合併後再進入關卡 B 實作）。依據 `AGENTS.md` 紅線 1、5、Scope A、第 2 步任務單及 PR #15 審核工作者裁定。
- **變更類型、負責領域、目標檔案及基準版本**：
  - 變更類型：跨模組合約修訂與新增網頁 API 合約（重大設計關卡 A）。
  - 負責領域：軟體（提出）；韌體（就 `shared/event_schema.json` 與 `shared/api_contract.json` 共同審核）；審核工作者（裁決與核准）。
  - 目標檔案：`shared/event_schema.json`、`shared/api_contract.json`（1.1 → 1.2）、`shared/web_api_contract.json`（新增）、`backend/test_smoke.py`、`docs/governance/CHANGE_CONTROL.md`、`docs/CR-STEP2-CONTRACTS.md`。
  - 基準版本：`main` `e6c856e`。

## 現行內容與擬議差異

### 1. `shared/event_schema.json`
- **現行**：`uptime_ms`、`sats`、`battery_mv` 僅接受整數（不可 `null`）；無整數上限；無 `accuracy_m` 欄位；僅有頂層單一 `if/then/else` 規範 `lat`/`lon` 成對。
- **擬議**：
  - `uptime_ms`、`sats`、`battery_mv` 放寬為 `["integer", "null"]`（`minimum: 0`），仍為必填；說明文字明確規定**硬體裝置仍必須送出整數，不得填 `null`，`null` 僅供無法取得的手機網頁使用，且不得填假值**（並於 `api_contract.json` 以 JSON Schema `if/then/else` 結構強制檢查）。
  - `boot_id`、`seq`、`uptime_ms`、`sats`、`battery_mv` 皆加上 `maximum: 9007199254740991`（資料庫以 `BIGINT` 存放，避免超大數值造成寫入失敗後無限重試）。
  - 新增選填 `accuracy_m`（`["number", "null"]`, `minimum: 0`，單位公尺），缺少視同 `null`，不得換算成 `hdop`。
  - 改以 `allOf` 同時強制三條條件：
    1. 保留 `lat`/`lon` 成對規則（`lat` 為 `null` 時 `lon` 必為 `null`，否則 `lon` 必為數字）。
    2. `uptime_ms` 為 `null` 時 `utc_time` 必須是字串（禁止完全無時間戳記）。
    3. `lat` 為 `null` 時 `accuracy_m` 不得有數值（允許省略或 `null`）。
  - 維持 `additionalProperties: false`，明定手機本機狀態欄 `location_status` 只留在手機，不上傳。

### 2. `shared/api_contract.json`（`1.1` → `1.2`）
- **現行**：僅列出硬體 `Bearer` / `X-API-Key` 認證；未限制每批上限；未依 `device_id` 區分手機與硬體的結構約束；未定義送出順序、同批重複鍵、內容不可變與數值比對精度規則。
- **擬議**：
  - 版本升為 `1.2`，`events` 加上 `maxItems: 100`（每批 1～100 筆、單次請求上限 1 MB）。
  - **依 `device_id` 結構強制檢查（`if/then/else`）**：符合 `^phone-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$` 者判定為手機，`boot_id` 必須為 `0`；其餘一律判定為硬體，`uptime_ms`、`sats`、`battery_mv` 必須為整數（格式錯誤的 `phone-` 識別碼亦歸入硬體分支，搭配 `null` 會被拒絕）。
  - **每批送出與寫入順序**：用戶端每批依 `seq` 由小到大送出（多 boot 批次依 `(boot_id, seq)` 由小到大），伺服器依陣列順序寫入，確保 `id` 依事件順序遞增。
  - **同一鍵內容固定不變（防回補時間造成永遠 409）**：同一 `(device_id, boot_id, seq)` 的原始內容自第一次送出起固定，重送必須送完全相同內容；送出後才以 `uptime_ms` 反推或回補的時間只能存為衍生狀態，不得改寫該原始事件。
  - **同批重複鍵處理**：同一批次出現重複 `(boot_id, seq)` 時，內容依比對規則相同則只存一筆、只回一個 ACK；內容不同則整批 `409`、無部分寫入、無 ACK。
  - **數值與內容比對規則**：`tag_uid` 不分大小寫、`utc_time` 比對同一瞬間、缺少的 `accuracy_m` 等於 `null`、數值欄位（`lat`、`lon`、`hdop`、`accuracy_m`）以數值相等比對（如 `25` 等於 `25.0`），且儲存不得降低精度。
  - 保留 `Bearer` 與 `X-API-Key` 給硬體，新增網頁登入 cookie（`golf_session`，`HttpOnly` / `Secure` / `SameSite=Strict` / 90 天有效，搭配 `Origin` 檢查）給手機。
  - 整批同交易寫入、提交後才 ACK；`400`、`401`、`403`、`409`、`503` 均不得部分寫入、無 ACK；用戶端遇 `400`/`409` 拆小批次隔離問題筆，問題筆保留並標示。

### 3. `shared/web_api_contract.json`（新增 `1.0`）
- 定義網頁登入（`POST /api/v1/auth/login`）、登出（`POST /api/v1/auth/logout`）與事件清單（`GET /api/v1/events`）。
- **排序與翻頁**：事件清單**只依 `id DESC` 排序**，`before_id` 語意為嚴格 `id < before_id`，杜絕跨頁漏筆；`source`（`phone` / `hardware`）與 `api_contract.json` 的 `device_id` 判斷規則完全一致。
- **登入有效期與安全**：登入 cookie `golf_session` 有效期為登入後 **90 天**（`Max-Age=7776000`），搭配 `HttpOnly`、`Secure`、`SameSite=Strict`、`Cache-Control: no-store`、寫入請求驗 `Origin`、登入限流（`429`）、未登入回 `401`、關閉 `/docs`、`/redoc`、`/openapi.json`。

## 產品需求決定紀錄

- 產品負責人已於 2026-12-20 驗收通過第 1 步，授權依 Scope A 四步計畫進入第 2 步「上傳不漏不重複」，並按重大設計分關卡 A（合約）→ 關卡 B（實作）→ 關卡 C（部署）推進。

## 影響範圍、相容性、相依版本與生效順序

- **硬體／韌體相容性（向下相容）**：
  - 現有硬體事件格式（整數 `uptime_ms`、`sats`、`battery_mv`，不含 `accuracy_m`）完全通過新版 `event_schema.json` 與 `api_contract.json` 1.2，且結構層即會擋下硬體誤送 `null` 的缺陷。
  - 韌體同步須確認：每批 ≤ 100 筆且依序送出、同一鍵自第一次送出起內容固定（事後回補時間存衍生狀態不改寫原 payload）、整批原子寫入與同批重複鍵規則。
- **關卡 B 必測執行行為連動**：翻頁不漏筆、同批重複鍵（同內容只存一筆回一 ACK、異內容整批 409）、提交後回應遺失重送等執行期行為，將列入關卡 B 必測項目。
- **生效順序**：本 PR（關卡 A）修正版經審核工作者複審後，再由韌體角色針對最新提交審查確認，經審核工作者核准並由 GitHub 自動化合併至 `main` 後，軟體開發才開工關卡 B。

## 驗收條件及變更失敗時的處理

- **驗收條件**：
  1. `shared/event_schema.json`、`shared/api_contract.json`、`shared/web_api_contract.json` 通過 Draft 2020-12 Schema 檢查與 `golf-contracts` CI。
  2. 合約測試通過正反全案：硬體未定位／有定位、手機有定位／無定位；拒絕完全無時間、無座標卻有誤差、只有半個座標、多餘欄位（含 `location_status`）、硬體三欄位各自為 `null`、手機 `boot_id` 非 `0`、格式錯誤的 `phone-` 識別碼搭配 `null`、五個整數欄位超過上限 `9007199254740991`、單批超過 100 筆與重複 ACK。
  3. 韌體角色完成針對本修正版本之審查並留下意見。
- **失敗處理**：本 PR 不動執行期程式碼與 VPS；若複審仍有異議，續於 `role/software` 修正後重送。

## 審核工作者裁決與對應版本

- 2026-12-20（`c2aa5b1`）：退件，要求修正事件清單排序翻頁、回補時間不可變語意、依 `device_id` 結構強制檢查及補齊四項邊界行為與對應測試。
- 修正版待審核工作者複審。

## 受影響角色共同審核欄

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
| --- | --- | --- | --- |
| 軟體開發（提案者） | 本次修正提交 | 已依 PR #15 退件意見完成四項修正與新增測試 | 待複審與韌體審查 |
| 韌體開發（限 `shared/event_schema.json`、`shared/api_contract.json`） | 待修正版複審後審查 | **尚未審查（韌體未留下意見前，不得宣稱共同審核完成）** | 待韌體確認整數欄位結構檢查、每批 100 筆依序送出、同一鍵首送後內容固定（回補時間存衍生狀態）、同批重複鍵與比對規則 |
