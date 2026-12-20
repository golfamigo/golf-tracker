# 變更申請：第 2 步合約修訂（關卡 A）

- **提出角色、任務與依據**：軟體開發；第 2 步「上傳不漏不重複」重大設計之關卡 A（先改 SSOT，核准合併後再進入關卡 B 實作）。依據 `AGENTS.md` 紅線 1、5、Scope A 與第 2 步任務單。
- **變更類型、負責領域、目標檔案及基準版本**：
  - 變更類型：跨模組合約修訂與新增網頁 API 合約（重大設計關卡 A）。
  - 負責領域：軟體（提出）；韌體（就 `shared/event_schema.json` 與 `shared/api_contract.json` 共同審核）；審核工作者（裁決與核准）。
  - 目標檔案：`shared/event_schema.json`、`shared/api_contract.json`（1.1 → 1.2）、`shared/web_api_contract.json`（新增）、`backend/test_smoke.py`、`docs/governance/CHANGE_CONTROL.md`、`docs/CR-STEP2-CONTRACTS.md`。
  - 基準版本：`main` `e6c856e`。

## 現行內容與擬議差異

### 1. `shared/event_schema.json`
- **現行**：`uptime_ms`、`sats`、`battery_mv` 僅接受整數（不可 `null`）；無 `accuracy_m` 欄位；僅有頂層單一 `if/then/else` 規範 `lat`/`lon` 成對。
- **擬議**：
  - `uptime_ms`、`sats`、`battery_mv` 放寬為 `["integer", "null"]`（`minimum: 0`），仍為必填；說明文字明確規定**硬體裝置仍必須送出整數，不得填 `null`，`null` 僅供無法取得的手機網頁使用，且不得填假值**。
  - 新增選填 `accuracy_m`（`["number", "null"]`, `minimum: 0`，單位公尺），缺少視同 `null`，不得換算成 `hdop`。
  - 改以 `allOf` 同時強制三條條件：
    1. 保留 `lat`/`lon` 成對規則（`lat` 為 `null` 時 `lon` 必為 `null`，否則 `lon` 必為數字）。
    2. `uptime_ms` 為 `null` 時 `utc_time` 必須是字串（禁止完全無時間戳記）。
    3. `lat` 為 `null` 時 `accuracy_m` 不得有數值（允許省略或 `null`）。
  - 維持 `additionalProperties: false`，明定手機本機狀態欄 `location_status` 只留在手機，不上傳。

### 2. `shared/api_contract.json`（`1.1` → `1.2`）
- **現行**：僅列出硬體 `Bearer` / `X-API-Key` 認證；未限制每批上限；未定義手機裝置識別與內容比對細節。
- **擬議**：
  - 版本升為 `1.2`，`events` 新增 `maxItems: 100`（每批 1～100 筆，單次請求體積上限 1 MB）。
  - 保留 `Authorization: Bearer` 與 `X-API-Key` 給硬體，新增網頁登入 cookie（`golf_session`，`HttpOnly` / `Secure` / `SameSite=Strict`，搭配 `Origin` 檢查）給手機網頁。
  - 定義手機裝置識別：`device_id` 為 `"phone-<UUID>"`（首次使用產生並存於手機，清掉網站資料會產生新 UUID 不撞號）、`boot_id` 固定 `0`、`seq` 沿用既有單調流水號。
  - 明確交易原子性與 ACK 規則：整批在同一資料庫交易寫入、提交後才 ACK；`400`、`401`、`403`、`409`、`503` 或任何非 `200` 都不得有 ACK，也不得部分寫入。
  - 明確冪等內容比對規則：`tag_uid` 不分大小寫、`utc_time` 比對同一瞬間、缺少的 `accuracy_m` 等於 `null`；其餘欄位一致則回 ACK，不同則整批 `409` 且不覆寫原資料。
  - 明確用戶端錯誤隔離策略：遇 `400` 或 `409` 拆小批次找出問題事件，其餘照常上傳，問題事件保留於本機並標示，不得刪除。

### 3. `shared/web_api_contract.json`（新增 `1.0`）
- 定義網頁登入（`POST /api/v1/auth/login`）、登出（`POST /api/v1/auth/logout`）與事件清單（`GET /api/v1/events`，最新在上、以 `limit` + `before_id` 分頁、未登入回 `401`）。
- 明確全部 API 回應設 `Cache-Control: no-store`、寫入請求驗證 `Origin`、登入限流（`429`）、關閉 `/docs`、`/redoc`、`/openapi.json`。

## 產品需求決定紀錄

- 產品負責人已於 2026-12-20 驗收通過第 1 步，授權依 Scope A 四步計畫進入第 2 步「上傳不漏不重複」，並按重大設計分關卡 A（合約）→ 關卡 B（實作）→ 關卡 C（部署）推進。

## 影響範圍、相容性、相依版本與生效順序

- **硬體／韌體相容性（向下相容）**：
  - 現有硬體事件格式（整數 `uptime_ms`、`sats`、`battery_mv`，不含 `accuracy_m`）完全通過新版 `event_schema.json`。
  - 現有硬體認證（`Bearer` / `X-API-Key`）、請求結構與 ACK 結構完全相容 `api_contract.json` 1.2；韌體僅須確認分批大小 ≤ 100 筆與 `400`/`409` 整批不部分寫入之語意。
- **前端相容性**：第 1 步 `frontend/tests/step1.test.mjs` 比對 `event_schema.json` 的 `tag_uid.pattern` 維持不變，不受破壞。
- **生效順序**：本 PR（關卡 A）須先取得韌體確認與審核工作者核准並合併至 `main` 後，軟體開發才開工關卡 B（前後端實作、遷移與測試）。

## 驗收條件及變更失敗時的處理

- **驗收條件**：
  1. `shared/event_schema.json`、`shared/api_contract.json`、`shared/web_api_contract.json` 均通過 Draft 2020-12 Schema 檢查與 `golf-contracts` CI。
  2. 合約測試覆蓋並通過：硬體未定位、硬體有定位、手機有定位、手機無定位（含省略與 `null` `accuracy_m`）；並確實拒絕完全無時間、無座標卻有誤差、只有半個座標、多餘欄位（含 `location_status`）、單批超過 100 筆與重複 ACK。
  3. 韌體角色完成針對本提交版本的審查並留下意見。
- **失敗處理**：本 PR 不動執行期程式碼與 VPS；若遭退件或共審提出異議，於 `role/software` 修正合約後重新送審。

## 審核工作者裁決與對應版本

- 待審核工作者於 PR 審查後記錄。

## 受影響角色共同審核欄

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
| --- | --- | --- | --- |
| 軟體開發（提案者） | 待填入本 PR 最新提交 | 已完成合約與自動化測試，待送審 | 無 |
| 韌體開發（限 `shared/event_schema.json`、`shared/api_contract.json`） | 待審查 | **尚未審查（韌體未留下意見前，不得宣稱共同審核完成）** | 待韌體確認整數欄位約束、每批 100 筆上限、全批交易原子性與內容比對規則 |
