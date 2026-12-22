# 變更申請與設計規格：第 5 步「自動分洞＋成績卡（含罰桿計分）」（關卡 A）

- **提出角色、任務與依據**：軟體開發；第 5 步「自動分洞＋成績卡（含罰桿計分）」重大設計關卡 A（只交規格、合約、分洞核心與單元測試；不做頁面、不寫遷移檔、不碰線上）。依據產品負責人 2026-12-22 同意開做、`AGENTS.md` 紅線 1／3／5、`docs/PRD.md`（3.2、5.1–5.3）、`shared/web_api_contract.json` v1.2、`backend/map_store.py` 與 `backend/migrations/001–003`。
- **變更類型、負責領域、目標檔案及基準版本**：
  - 變更類型：網頁 API 合約升級（v1.2 → v1.3）、新增球場匯入格式合約、修訂 `AGENTS.md` Scope A 段落、交付純 Python 分洞核心與單元測試。
  - 負責領域：軟體開發（提出）；審核工作者（技術審核與核准）。不涉及 `event_schema.json`、`api_contract.json` 或任何硬體／韌體／機構介面。
  - 目標檔案：
    - `shared/web_api_contract.json`（v1.2 → v1.3）
    - `shared/course_schema.json`（新增 v1.0）
    - `shared/demo_course.json`（新增虛構測試與示範球場）
    - `AGENTS.md`（修訂開發與部署段落）
    - `docs/CR-STEP5-CONTRACTS.md`（本文件）
    - `backend/hole_assigner.py`（純 Python 自動分洞核心）
    - `backend/test_smoke.py`、`backend/test_step5_core.py`
    - `backend/Dockerfile`、`backend/.dockerignore`
  - 基準版本：`origin/main` `5c73b68`，分支 `role/software`。
- **本次不做範圍**：球桿碼數統計、資料匯出、球道圖、旗桿位置、球局模擬、分析演算法及裝置驅動。

---

## 1. 球場資料格式（`shared/course_schema.json` v1.0）

GitHub 儲存庫為公開專案，**任何真實球場路線、果嶺座標與真實刷卡軌跡皆不得進入版本庫**。正式環境改由 CLI 指令將符合 `shared/course_schema.json` 的固定格式 JSON 匯入資料庫；版本庫僅存放一座位於 Null Island (`0°, 0°`) 的完全虛構 18 洞球場（`shared/demo_course.json`）供自動化測試與示範模式使用。

### 1.1 結構與欄位

| 階層 | 欄位 | 型別／規則 | 說明 |
| --- | --- | --- | --- |
| 頂層 | `schema_version` | `"1.0"` | 固定版本識別 |
| 頂層 | `courses` | `array` (1..200) | 支援單檔匯入多座球場 |
| `course` | `course_id` | `^[a-z0-9][a-z0-9_-]{0,63}$` | 球場穩定識別碼 |
| `course` | `name` | `string` (1..80) | 球場顯示名稱 |
| `course` | `hole_count` | `9 \| 18` | 9 洞或 18 洞，須與 `holes` 長度一致 |
| `course` | `source` | `string` (1..200) | 資料來源（如 OSM 擷取日期與航照判讀來源） |
| `course` | `attribution` | `string` (1..200) | 頁面版權標示（實地 OSM 資料標示 `© OpenStreetMap 貢獻者`） |
| `course` | `confidence` | `"high" \| "medium" \| "low"` | 球場整體座標確定程度 |
| `hole` | `hole` | `integer` (1..18) | 洞號；9 洞允許 `1..9` 或 `10..18`，18 洞必須為 `1..18` 且不可重複 |
| `hole` | `par` | `integer` (3..6) | 該洞標準桿 |
| `hole` | `route` | `[[lat, lon], ...]` (≥ 2 點) | 由發球台至果嶺的路線折線（WGS84） |
| `hole` | `greens` | `array` (1..2) | 每洞 1 或 2 個果嶺中心：`{label: "single"\|"left"\|"right", lat, lon, source?, confidence?}` |
| `hole` | `source` / `confidence` | 選填來源 + 必填確定程度 | 允許單洞覆寫來源與確定程度 |

### 1.2 球場比對與未知球場處理

- 僅使用未隱藏且有有效座標（`current_lat`, `current_lon`）之點位進行球場比對。
- 先做粗篩外框（`±0.1°`），再投影至各候選球場的 WGS84 局部切平面計算每個點位到最近洞路線／果嶺的距離。
- 門檻：有定位點總數為 `K` 時，至少 `min_required = 1`（`K ≤ 2`）或 `max(2, ceil(0.25 * K))`（`K ≥ 3`）個點位落在 `150 m` 內才視為匹配。多座球場同時符合時，取命中點數較多者，平手取命中點平均距離較短者，再平手取 `course_id` 字典序。
- 若無任何已知球場符合，該場球局照樣列出，標記 `course_status = "unknown_course"`、`course_message = "沒有這座球場的資料"`，**不硬分洞**，未隱藏點位自動分洞結果一律標不確定（`null`），但仍允許使用者手動指定洞號。

---

## 2. 資料表設計（預計於關卡 B 以 `004_scorecard.sql` 交付）

遵循 `AGENTS.md` 紅線 1 與 `003_event_adjustments.sql` 慣例：
- **現有表不動**：`raw_events`、`tag_bindings`、`event_adjustments` 及 `001–003` 遷移檔完全不修改。
- **新表一律 Append-Only**：每張表均掛載 `BEFORE UPDATE`、`BEFORE DELETE`、`BEFORE TRUNCATE` 觸發器（拋出 `ERRCODE = '42501'`），`REVOKE ALL FROM PUBLIC`，且 `golf_app` 僅授予 `SELECT, INSERT` 與對應序列 `USAGE, SELECT`。
- **分洞結果即時計算，不寫回 `raw_events`**。

### 2.1 晚到補傳不遺失／不串場的識別設計

球局邊界是依「相鄰有時間刷卡間隔嚴格大於 3 小時（`> 10800 s`）」即時切分；若裝置事後補傳較早或中段事件，原本的首筆事件與球局起迄時間都可能改變，甚至使兩個暫時分開的片段合併成同一場。因此 **所有使用者寫入一律錨定至不可變的 `raw_events(id)`，絕不存入推導出的 `round_id` 或時間區間**：

| 使用者操作 | 持久化資料表 | 穩定錨定鍵 | 晚到補傳時為何不遺失、不串場 |
| --- | --- | --- | --- |
| 改洞號／不計／還原 | `event_hole_overrides` | `event_id` → `raw_events(id)` | 每筆事件 ID 永不改變，歸屬哪一場就跟著那一場計算 |
| 建議接受／拒絕／還原 | `suggestion_resolutions` | `(suggestion_type, target_event_id, paired_event_id)` → `raw_events(id)` | 兩筆原始事件 ID 組合唯一且不變，重算與補傳後仍精準對應原建議 |
| 單洞手動加減桿／還原 | `hole_stroke_adjustments` | `(anchor_event_id, hole_number)`；`anchor_event_id` → `raw_events(id)` | 改採**目標值設定（`set` / `reset`）**而非增量累加。寫入時錨定至該洞最早事件 ID（漏刷空洞則錨定至該場最早有時間事件 ID）；查詢單場時撈出所有 `anchor_event_id = ANY(:round_event_ids)` 且 `hole_number = h` 的紀錄，**取 `id` 最大（最後寫入）的一筆作為該洞有效 `manual_delta`**。補傳合併兩段球局且同一洞原本各有錨點時，直接以最後寫入者為準（Last-Write-Wins），既不會遺失也不會重複相加；他場事件集合互不相交，絕不串場 |
| URL 路徑 `round_id` | 無須落盤 | 格式 `e<event_id>`（規範值為該場時間最早事件 ID） | `GET/POST /api/v1/rounds/{round_id}` 解析 `<event_id>` 並尋找**目前包含該事件 ID 的球局**；即使補傳導致首筆事件前移，舊 `round_id` 仍可解析到正確球局 |

### 2.2 四張 Append-Only 新表定義（設計基準）

1. **`course_revisions`**（球場版本紀錄，CLI 匯入只追加，最新 `id` 為現行版）：
   - `id BIGSERIAL PRIMARY KEY`
   - `course_id TEXT NOT NULL CHECK (course_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$')`
   - `name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80)`
   - `hole_count SMALLINT NOT NULL CHECK (hole_count IN (9, 18))`
   - `source TEXT NOT NULL CHECK (length(btrim(source)) BETWEEN 1 AND 200)`
   - `attribution TEXT NOT NULL CHECK (length(btrim(attribution)) BETWEEN 1 AND 200)`
   - `confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low'))`
   - `course_json JSONB NOT NULL`
   - `is_active BOOLEAN NOT NULL DEFAULT true`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - 索引：`idx_course_revisions_course_id_id ON (course_id, id DESC)`

2. **`event_hole_overrides`**（單點人工指定洞號／不計／還原）：
   - `id BIGSERIAL PRIMARY KEY`
   - `event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT`
   - `action TEXT NOT NULL CHECK (action IN ('set', 'reset'))`
   - `hole_number SMALLINT NULL`
   - 約束：`(action = 'set' AND hole_number BETWEEN 0 AND 18) OR (action = 'reset' AND hole_number IS NULL)`（`0` 代表不屬於任何洞／不計）
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - 索引：`idx_event_hole_overrides_event_id_id ON (event_id, id DESC)`
   - 並發鎖：`pg_advisory_xact_lock(hashtextextended('event_hole_override:' || event_id, 0))`

3. **`hole_stroke_adjustments`**（單洞手動加減桿／還原，採目標值覆寫語意以確保重送冪等）：
   - `id BIGSERIAL PRIMARY KEY`（全域遞增寫入序號，同時作為球局合併多錨點時的 Last-Write-Wins 排序依據）
   - `anchor_event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT`
   - `hole_number SMALLINT NOT NULL CHECK (hole_number BETWEEN 1 AND 18)`
   - `action TEXT NOT NULL CHECK (action IN ('set', 'reset'))`
   - `manual_delta SMALLINT NOT NULL`
   - 約束：`(action = 'set' AND manual_delta BETWEEN -10 AND 20 AND manual_delta <> 0) OR (action = 'reset' AND manual_delta = 0)`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - 索引：`idx_hole_stroke_adjustments_anchor_hole_id ON (anchor_event_id, hole_number, id DESC)`
   - **並發鎖與冪等寫入**：寫入前先將傳入 `round_id` 解析為該球局規範首事件 ID `canonical_event_id`，並以 `pg_advisory_xact_lock(hashtextextended('hole_stroke_adj:' || canonical_event_id || ':' || hole_number, 0))` 序列化同場同洞寫入。若請求目標值與該洞目前有效 `manual_delta` 相同（包含已為 `0` 時再送 `reset`），**不新增紀錄**並直接回傳 `changed = false, adjustment_id = null`（杜絕手機弱網重送或連點重複加桿）。
   - **取值規則（含晚到補傳合併球局多錨點情境）**：查詢該球局全部事件集合內 `anchor_event_id = ANY(:round_event_ids) AND hole_number = h` 的所有紀錄，**取 `ORDER BY id DESC LIMIT 1`（全場該洞最後一筆寫入）**：
     - 無紀錄或最新一筆 `action = 'reset'` → `manual_delta = 0`、`has_manual_adjustment = false`。
     - 最新一筆 `action = 'set'` → `manual_delta = row.manual_delta`、`has_manual_adjustment = true`。
     - **合併情境示例**：若球局原因漏傳暫時拆成片段 A（事件 `E1..E20`）與片段 B（事件 `E30..E50`），使用者先在片段 A 對第 5 洞送出 `set manual_delta=1`（`id=100, anchor=E10`），後來又在片段 B 對第 5 洞送出 `set manual_delta=2`（`id=105, anchor=E30`）；當晚到補傳 `E25` 將 A、B 合併成同一場 `{E1..E50}` 後，兩筆錨點皆在 `:round_event_ids` 內，系統依 `ORDER BY id DESC LIMIT 1` 取 `id=105` 的 `manual_delta = 2`（不相加成 3）。若片段 A 只改第 5 洞、片段 B 只改第 12 洞，兩洞各自取到最新值皆不遺失；之後對合併後球局的第 5 洞送出 `reset`（`id=110`），即一併覆蓋舊錨點歸零。

4. **`suggestion_resolutions`**（換桿與暫定球建議處理紀錄）：
   - `id BIGSERIAL PRIMARY KEY`
   - `suggestion_type TEXT NOT NULL CHECK (suggestion_type IN ('club_switch', 'provisional_merge'))`
   - `target_event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT`
   - `paired_event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT`
   - `action TEXT NOT NULL CHECK (action IN ('accept', 'reject', 'reset'))`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - 約束：`target_event_id <> paired_event_id`
   - 索引：`idx_suggestion_resolutions_key_id ON (suggestion_type, target_event_id, paired_event_id, id DESC)`
   - **交易一致性與有效狀態判定**：
     - 同一交易內以固定字典序取得 `pg_advisory_xact_lock`（同時鎖建議鍵與 `event_adjustment:{target_event_id}` 防死鎖）。
     - 查詢時，任一建議鍵的有效狀態**同時取決於最新處理紀錄（`latest_action`）與 `target_event_id` 目前是否隱藏（`target_is_hidden`）**：
       1. `latest_action = 'accept'` 且 `target_is_hidden = true` → 有效狀態為 **`accepted`**。
       2. `latest_action = 'accept'` 且 `target_is_hidden = false`（使用者接受建議後，又在地圖頁親手把該點還原顯示）→ 有效狀態視為 **`rejected`**（代表使用者決定保留該桿，計桿正常納入，**不再重新提示**，並保留於 `resolved_suggestions` 供檢視或還原）。
       3. `latest_action = 'reject'` → 有效狀態為 **`rejected`**（不再提示）。
       4. 無紀錄或 `latest_action = 'reset'` → 有效狀態為 **`pending`**（若符合即時偵測條件即顯示於 `pending_suggestions`）。
     - 寫入轉換規則：
       - 送出 `accept`：若有效狀態已為 `accepted` → `changed = false`；否則追加 `accept` 並同交易向 `event_adjustments` 追加 `hide`（若尚未隱藏）。
       - 送出 `reject`：若 `latest_action = 'reject'` → `changed = false`；否則追加 `reject`，且若先前有效狀態為 `accepted`（`target_is_hidden = true`）則同交易追加 `show`（若係由地圖頁還原顯示後再明確送 `reject`，則只補寫 `reject` 紀錄固化使用者意願，不動 `event_adjustments`）。
       - 送出 `reset`：若無紀錄或 `latest_action = 'reset'` → `changed = false`；否則追加 `reset`，且僅當先前有效狀態為 `accepted`（`target_is_hidden = true`）時同交易追加 `show`（若先前已在地圖頁還原顯示，則僅追加 `reset` 讓建議重新回到待確認，不動 `event_adjustments`）。
   - **`resolved_suggestions` 的產生來源（重算與補傳不消失）**：
     - `resolved_suggestions` **必須直接由該場已持久化的 `suggestion_resolutions` 最新紀錄產生**（撈取 `target_event_id = ANY(:round_event_ids) AND paired_event_id = ANY(:round_event_ids)` 且最新 `action IN ('accept', 'reject')` 的所有鍵，並套用上述有效狀態規則）。
     - 絕不依賴「即時相鄰兩筆未隱藏事件」重新匹配來決定是否保留於 `resolved_suggestions`——即使 `target_event_id` 因接受建議而已隱藏、或晚到補傳事件插在兩筆原始事件之間，已處理紀錄仍完整保留於 `resolved_suggestions`，確保使用者隨時能看到並還原。`hole_number` 於 `target_event_id` 隱藏時改取 `paired_event_id` 的有效洞號（無則 `null`）。
     - 即時偵測僅針對**不在 `resolved_suggestions` 中**（無紀錄或最新為 `reset`）的候選配對產生 `pending_suggestions`。

---

## 3. 計分、建議與暫定規則

### 3.1 球局切分與排序
- 所有 `utc_time IS NOT NULL` 的 `raw_events` 依 `(utc_time ASC, id ASC)` 排序。
- 相鄰兩筆時間差 `Δt > 10800 秒`（嚴格大於 3 小時）即切分為新球局；剛好 3 小時（`10800 秒`）仍屬同一場。可跨午夜（例如 22:00 打到隔日 02:30 仍為同一場）。
- `utc_time IS NULL` 的事件無法判定時間歸屬，不計入球局與成績卡，於 `/api/v1/rounds` 以 `unknown_time_event_count` 提示。
- 地圖頁 `/api/v1/map/days` 與 `/api/v1/map/days/{date}` 維持既有按 `Asia/Taipei` 日期歸類，完全不變。

### 3.2 自動分洞與人工指定優先
- 分洞輸入僅取未隱藏事件（`is_hidden = false`），座標使用拖曳後有效座標（`current_lat, current_lon`）。
- 演算法採純 Python 移植之方法 B（參數與 `params2.json["B"]` 一致）＋ 孤立飄點防護（詳見第 5 節）。
- 有效洞號：`effective_hole = manual_hole`（若 `event_hole_overrides` 最新動作為 `set`），否則 `auto_hole`；已隱藏事件 `effective_hole = null`。重算絕不覆寫人工指定。

### 3.3 單洞與總桿公式
對每個洞 `h ∈ 1..18`，僅計算 `is_hidden = false` 且 `effective_hole = h` 之事件：
- `club_strokes`：`tag_kind == 'club'`（含 `active` 與已停用但保留歷史對應的 `disabled`）筆數。
- `putts`：`tag_kind == 'club'` 且 `club_category == 'putter'` 筆數。
- `penalty_strokes`：`tag_kind == 'penalty'` 筆數（每刷一次 `+1`；連刷兩次 `+2`）。
- 未綁定貼紙（`tag_kind IS NULL`）：**不計桿（`0`）**，列出於 `unbound_tags` 並將成績標為暫定。
- `raw_strokes = club_strokes + penalty_strokes`。
- 該洞呈現規則：
  - 若 `raw_strokes == 0` 且 `manual_delta == 0`：`has_record = false`、`strokes = null`、`putts = null`、`to_par = null`（頁面顯示 **`—`**，絕不顯示 `0` 桿）。
  - 若 `raw_strokes + manual_delta >= 1`：`has_record = true`、`strokes = raw_strokes + manual_delta`、`to_par = strokes - par`（已知標準桿時）。
  - 寫入手動加減桿採**目標值冪等語意**（`action: "set"` 搭配目標 `manual_delta ∈ [-10, 20] \ {0}`，或 `action: "reset"` 歸零）：重送相同目標值回傳 `changed = false` 且不新增紀錄；若計算結果 `raw_strokes + manual_delta < 1`，回傳 `HTTP 409`。若先減桿後又隱藏點位導致 `< 1`，即時計算改標 `has_record = false`、`strokes = null` 並列入 `provisional_reasons`（`invalid_hole_strokes`），絕不顯示 0 或負桿。
- 前九（`1..9`）、後九（`10..18`）、總計（`1..18`）：`played_par` 只加總 `has_record = true` 的球洞標準桿，`to_par = strokes - played_par`（避免只打 9 洞時出現 `-36` 誤導）。

### 3.4 建議觸發條件（一律須使用者確認）
1. **換桿建議（`club_switch`）**：
   - 相鄰兩筆未隱藏且有時間的已綁定球桿事件 `(e_prev, e_curr)`（非罰桿、非未綁定）。
   - `0 <= Δt <= 120` 秒。
   - 兩筆皆有有效座標且球面距離 `<= 15.0` 公尺。
   - 球桿不同（`tag_uid` 不同且球桿身分不同：若兩者皆有 `club_code` 則比對 `club_code` 不同，否則比對 `tag_name` 不同）。
   - 若兩筆皆已分到明確洞號（`> 0`）則須為同一洞。
   - 建議動作：隱藏前一筆 `target_event_id = e_prev.id`（`paired_event_id = e_curr.id`）。近果嶺切球後推桿可能誤觸，故**僅提建議、絕不自動隱藏**。
2. **暫定球合併建議（`provisional_merge`，嚴守 `AGENTS.md` 紅線 3）**：
   設 `V` 為該場**全部未隱藏且有時間的事件**，嚴格依整場時間順序 `(utc_time ASC, id ASC)` 排列（包含已歸洞、洞外 `0` 與不確定 `null` 之事件）：
   - **球場與位置明確**：必須已匹配已知球場（`course_status == "matched"`）且該洞有路線幾何（`len(route) >= 2`）；`e_first = V[i]` 與 `e_second = V[i + 1]` 皆須具備有效座標（`current_lat/lon != null`，不得為無定位推論點）。球場未知或任一點位置不明，一律**不提出建議**。
   - **該洞第 1 桿資格（含發球台鄰近門檻）**：
     - `e_first` 與 `e_second` 的 `effective_hole` 皆為同一明確洞號 `h ∈ 1..18`，且 `e_first` 是該洞按時間排序之第 1 筆未隱藏事件；緊鄰 `e_first` 之前的全場事件 `V[i - 1]`（若存在）不得為不確定（`effective_hole IS NULL`），避免把漏判第 1 桿後的第 2 桿誤認為開球。
     - **發球台鄰近門檻**：設 `d_tee = spherical_distance_meters(e_first, hole.route[0])`（`e_first` 有效座標至該洞路線起點 `route[0]` 的球面距離），`L = route_length_m(hole.route)`（該洞路線總長），必須滿足 **`d_tee <= min(80.0, 0.35 * L)` 公尺**。
     - **門檻理由**：一般標準球場黑／藍／白／金／紅（長梯至女梯）發球台分佈跨度在 Par 4／Par 5 約 `40–65 公尺`，加上手機／手持裝置 GPS 誤差約 `10–15 公尺`，上限 `80 公尺` 足以涵蓋各色發球台（無論 OSM `route[0]` 標於後梯、中梯或前梯皆以徑向距離容納）；同時 Par 4／Par 5 若開球漏刷、球道上第 2 桿（如 7 鐵打薄再打一次）通常距發球台 `150–240 公尺`，會被 `80 公尺` 嚴格排除。對較短的 Par 3（如 `L = 120–170 公尺`），以 `0.35 * L`（`42–60 公尺`）動態收斂門檻，既能容納 Par 3 各色發球台（跨度約 `20–40 公尺`）與定位誤差，又能排除開球漏刷後果嶺邊的補切重打。
   - **紅線 3 球桿白名單與同位置連刷**：
     - 兩筆皆為 `tag_kind == 'club'`，且 `club_category ∈ {'wood', 'hybrid', 'iron'}`（嚴格排除 `putter`、`wedge` 與未分類）。
     - 同一支球桿（相同 `tag_uid`，或相同非空 `club_code`），兩筆有效座標球面距離 `<= 15.0` 公尺、時間差 `0 <= Δt <= 900` 秒。
     - `e_second` 必須在**整場時間順序 `V` 中緊接 `e_first`**（`V[i + 1]`），確保兩桿之間沒有任何罰桿貼紙、未綁定貼紙或其他球桿介入（即使中間的罰桿貼紙飄移成不確定或洞外，亦會直接打斷而**絕不誤提**）。
   - **後續無罰桿介入（以整場時間順序判斷）**：
     - 自 `V[i + 2]` 起依整場時間順序往後掃描，直到遇到該洞 `h` 的下一筆未隱藏事件 `V[j]`（若先遇到歸屬其他實洞 `1..18` 且 `!= h` 的事件即停止）。
     - **凡於區間 `V[i + 2 .. j]` 內出現任何 `tag_kind == 'penalty'`（無論該罰桿事件本身被分在洞 `h`、洞外 `0` 或不確定 `null`），均視為有罰桿介入（情境 B，確認 OB 啟用暫定球），一律不提出建議**；若出現未綁定貼紙（`tag_kind IS NULL`）或該洞無後續 `tag_kind == 'club'` 事件，屬資格不明，亦不提出建議。
     - 僅當區間無任何罰桿／未綁定介入且存在 `V[j]` 為該洞 `h` 的下一筆 `tag_kind == 'club'` 擊球，才產生 `provisional_merge` 建議（`target_event_id = e_second.id`、`paired_event_id = e_first.id`）。

### 3.5 暫定成績（`is_provisional`）與重複球洞（`repeated_holes`）判定
只要符合以下任一項，`is_provisional = true`，並於 `provisional_reasons` 完整列出：
- `unknown_course`：不在已知球場附近（「沒有這座球場的資料」）
- `uncertain_events`：存在 `is_hidden = false` 且 `effective_hole IS NULL` 的點位
- `pending_suggestions`：存在有效狀態為 `pending` 的換桿或暫定球建議
- `unbound_tags`：存在 `is_hidden = false` 且 `tag_kind IS NULL` 的未綁定貼紙
- `missing_holes`：已匹配球場時，有紀錄的洞數少於球場總洞數（9 或 18 洞）
- `repeated_holes`：同一場內有球洞在離開他洞後又回來重複擊球（例如 9 洞球場打兩圈、或前九連打兩次）。本步不自動拆成兩張成績卡，但絕不當成正常單圈成績無聲相加。
  - **判定方式（排除單一誤分點誤報）**：
    1. 僅取該場**未隱藏、有時間且 `effective_hole ∈ 1..18`** 之事件，依 `(utc_time ASC, id ASC)` 排序（不確定 `null` 與洞外 `0` 不構成離洞）。
    2. 將連續相同洞號合併為造訪段落（runs）`R = [(h_0, cnt_0), (h_1, cnt_1), ...]`。
    3. 對任一洞 `h ∈ 1..18`，僅把 **`cnt >= 2`** 的段落視為一次實質造訪（單點孤立誤分不會成立）。
    4. 若洞 `h` 存在兩次實質造訪 `R[a]` 與 `R[b]`（`a < b`），且兩者之間所有他洞段落（`a < m < b` 且 `R[m].hole != h`）滿足「**至少涵蓋 2 個不同的他洞**」或「**他洞事件總數 >= 3 筆**」，即認定洞 `h` 為重複擊球並列入 `repeated_holes`（依洞號升冪排列）。
    - 說明：單點誤分（如第 6 洞其中 1 桿誤分到第 5 洞，或第 5 洞中段 1 桿誤分到第 6 洞造成 `(5,2),(6,1),(5,2)`）因不符合「兩次造訪皆 `>= 2` 筆」或「中間至少 2 個他洞／3 筆他洞事件」，不會被誤判為重打。
- `invalid_hole_strokes`：手動減桿與後續隱藏組合使該洞計算結果 `<= 0`

---

## 4. 計分規則完整範例

以下範例假設標準 18 洞球場（Par 72，前九 Par 36、後九 Par 36），所有刷卡皆已綁定對應球桿或罰桿貼紙。

### 範例 1：罰兩桿（當地規則球道拋球／移開再刷連續兩次罰桿）
- **情境（第 4 洞，Par 4）**：開球 `1W` 出界 → 依當地規則於球道邊拋球，連續刷「罰桿貼紙」兩次（間隔 1 秒，各 +1）→ `7I` 攻果嶺 → `PT` 兩推。
- **有效事件序列**：`1W` (+1) → `罰桿貼紙` (+1) → `罰桿貼紙` (+1) → `7I` (+1) → `PT` (+1, putt) → `PT` (+1, putt)。
- **計算結果**：`club_strokes = 4`、`penalty_strokes = 2`、`manual_delta = 0` → **`strokes = 6`（+2，Double Bogey）**、`putts = 2`。

### 範例 2：OB 原地重打（未打暫定球，確認出界直接重打）
- **情境（第 1 洞，Par 4）**：開球 `1W` 明確飛出 OB 樁 → 原地刷「罰桿貼紙」（+1）→ 再用 `1W` 打第 3 桿 → `8I` 上果嶺 → `PT` 兩推。
- **有效事件序列**：`1W` (+1) → `罰桿貼紙` (+1) → `1W` (+1) → `8I` (+1) → `PT` (+1, putt) → `PT` (+1, putt)。
- **建議判定**：兩筆 `1W` 中間夾有罰桿貼紙，**不觸發**暫定球合併建議。
- **計算結果**：`club_strokes = 5`、`penalty_strokes = 1` → **`strokes = 6`（+2）**、`putts = 2`。

### 範例 3：暫定球情境 A（第一顆球找到了，免罰桿）
- **情境（第 5 洞，Par 4）**：開球 `1W` (#101) 疑似 OB → 原地補打暫定球 `1W` (#102，相距 2m、間隔 50s) → 走上前找到第一顆球，不刷罰桿貼紙，直接拿 `7I` (#103) 打第 2 桿 → `PT` (#104, #105) 兩推。
- **建議判定**：符合紅線 3 白名單（第 5 洞第 1 桿、`wood` 非推桿非挖起桿、同支 `1W`、距離 2m ≤ 15m、後續 `#103` 為球桿且無罰桿介入）→ 產生 `provisional_merge` 建議（`target_event_id = 102`, `paired_event_id = 101`），成績暫標 `is_provisional = true`。
- **使用者接受建議後**：`#102` 被隱藏（可隨時還原）。
- **計算結果**：`club_strokes = 4`（#101, #103, #104, #105）、`penalty_strokes = 0` → **`strokes = 4`（Par）**、`putts = 2`。

### 範例 4：暫定球情境 B（第一顆球確定遺失／OB，啟用暫定球）
- **情境（第 7 洞，Par 5）**：開球 `1W` (#201) 疑似 OB → 原地補打暫定球 `1W` (#202，相距 1.5m、間隔 60s) → 找不到第一顆球，走到暫定球位置先刷「罰桿貼紙」(#203，+1) → 再拿 `5W` (#204) 打第 4 桿 → `PW` (#205) 上果嶺 → `PT` (#206, #207) 兩推。
- **建議判定**：`#202` 後緊接罰桿貼紙 `#203` → **不觸發**暫定球合併建議（零誤報）。
- **計算結果**：`club_strokes = 6`（#201, #202, #204, #205, #206, #207）、`penalty_strokes = 1`（#203）→ **`strokes = 7`（+2）**、`putts = 2`。

### 範例 5：漏刷（單桿漏刷與整洞漏刷）
- **子情境 5a（單桿漏刷 — 第 3 洞，Par 3）**：開球 `6I` 上果嶺，兩推只刷了第 1 推 `PT`（漏刷 OK 短推）。
  - 系統顯示 `club_strokes = 2`、`strokes = 2` → 使用者送出 `action: "set", manual_delta: 1` → **`strokes = 3`（Par）**；若手機弱網重複送出相同 `manual_delta: 1`，後端回傳 `changed = false` 不重複加桿；按「還原」（`action: "reset"`）即歸零。
- **子情境 5b（整洞漏刷 — 第 6 洞，Par 3）**：整洞未刷任何貼紙。
  - 系統顯示 `has_record = false`、`strokes = null`（畫面呈現 **`—`**，絕不顯示 `0`），並於 `provisional_reasons` 列出 `missing_holes: [6]`，標記「暫定」。
  - 若使用者確認該洞實際打 4 桿，可送出 `action: "set", manual_delta: 4`（錨定至該場最早有時間事件 ID），該洞立即變為 `strokes = 4`（+1），且不再列為缺洞；按「還原」後恢復為 `—`。

### 範例 6：從第 10 洞出發（後九先打、再打前九）
- **情境**：07:00 從第 10 洞開球打完 `10..18`（9 洞共 41 桿，Par 36），中場休息 20 分鐘（未超過 3 小時，維持同一球局），09:30 接續打 `1..9`（9 洞共 39 桿，Par 36）。
- **自動分洞**：方法 B 啟始先驗同時給予第 1 洞與第 10 洞高權重，跨洞轉移支援循環 `18 → 1`（`step = (0 - 17) % 18 = 1`），因此 `10..18 → 1..9` 完整歸洞無障礙。
- **成績卡呈現**：洞表仍按標準洞號 `1..18` 排列：`front9`（1–9 洞）顯示 `39`（+3）、`back9`（10–18 洞）顯示 `41`（+5）、`total` 顯示 `80`（+8），無缺洞且無待確認項時 `is_provisional = false`。

### 範例 7：9 洞球場連打兩圈（同一洞重複擊球，`repeated_holes`）
- **情境（9 洞球場，Par 36）**：08:00 打第一圈第 `1..9` 洞（共 40 桿，其中第 1 洞 Par 4 打 4 桿：`1W, 7I, PT, PT`），休息 15 分鐘（未超過 3 小時，屬同一球局），10:15 接著打第二圈第 `1..9` 洞（共 42 桿，其中第 1 洞打 5 桿：`1W, 8I, PW, PT, PT`）。
- **造訪段落與重複判定**：對第 1 洞而言，第一圈實質造訪 4 筆（`>= 2`），中間經過第 `2..9` 洞共 8 個不同他洞（`>= 2` 個他洞且 `>= 3` 筆事件），第二圈再造訪 5 筆（`>= 2`）；其餘第 `2..9` 洞同理皆符合重複條件。
- **計算結果（本步不拆成兩張成績卡）**：
  - 第 1 洞累加顯示 `strokes = 9`（4 + 5）、`putts = 4`；9 洞累計 `total.strokes = 82`、`played_par = 36`、`to_par = +46`。
  - **暫定標記**：`is_provisional = true`，且 `provisional_reasons` 包含 `{ "code": "repeated_holes", "label": "同一場中有 9 洞重複擊球，桿數為多輪累加", "count": 9, "holes": [1, 2, 3, 4, 5, 6, 7, 8, 9], "event_ids": [], "tag_uids": [] }`，明確提醒使用者該成績為多圈累加而非單圈異常高桿。
- **對照（單點誤分不誤報）**：若標準 18 洞球局中，第 5 洞正常打 4 桿，接著第 6 洞第 2 桿誤分到第 5 洞（形成 `(5, 4), (6, 1), (5, 1), (6, 3)`），第 5 洞第二次僅 1 筆（`< 2`）且中間僅 1 洞 1 筆，**不觸發** `repeated_holes`。

---

## 5. 分洞核心移植與弱點補強摘要（關卡 A 實測證據）

- **實作位置**：`backend/hole_assigner.py`（純 Python 標準函式庫 `math`，**零新增第三方套件**，無需 `numpy`；單場 18 洞耗時約 25 ms）。
- **基準逐點比對（`points2_exam.json`，不入庫）**：
  - 關閉飄點防護（`enable_drift_guard=False`）與 `E:\gitHub\GOLF\osm-hole-test\assign.py` 方法 B（`params2.json["B"]`、`greens.json`）逐點比對：`22,226` 點中 **0 點差異**（完全一致，含四捨五入後 3 位小數信心值；原版分錯 9 點、不確定 326 點）。
  - 啟用飄點防護（`enable_drift_guard=True`，預設）於 `points2_exam.json` 比對：
    - 分錯：`9 → 9`（**+0 點，未增加**）
    - 不確定：`326 (1.4668%) → 346 (1.5567%)`（**+20 點，+0.0899 個百分點**，遠低於 0.5 個百分點上限）
    - 全部 20 筆差異點皆為中場 9→10（19 點）或 9→11 跳洞（1 點）間的單點孤立會館／練習場誤刷，由洞外 `0` 轉為保守的「不確定（`None`）」交由使用者確認；多點誤刷群聚與開局前／結束後之誤刷均不受影響。
- **已知弱點補強（5% 點位飄移 70–170 公尺，調參與驗收分離種子）**：
  - 調參資料與種子：`points2_train.json` + 亂數種子 `20260101–20260105`（純拓樸三條規則，未改動 HMM 原參數、未新增距離魔數，完全未接觸考卷）。
  - 驗收資料與種子：`points2_exam.json` + 全新獨立亂數種子 `20261222–20261226`（5 組平均）：
    - 原版 `assign.py`：平均分錯 `2.149%`（435–498 / 22,226）
    - 新版 `hole_assigner.py`：平均分錯 **`0.666%`**（129–167 / 22,226，5 組最高 `0.751%`，全數遠低於 `< 1.0%` 目標）。

---

## 6. 相容性、相依順序與關卡 B 前置條件

- **相容性**：
  - `shared/web_api_contract.json` 由 `1.2` 升至 `1.3`，為純新增端點與規則，既有的登入、登出、事件清單、貼紙綁定與地圖 API 完全向下相容。
  - `shared/event_schema.json` 與 `shared/api_contract.json`（v1.2）零變動，硬體／韌體端無需修改。
  - 所有第 5 步端點嚴格拒絕硬體金鑰（`Bearer` / `X-API-Key` 一律回 `HTTP 401`），所有寫入端點強制驗證 `Origin`（不符回 `HTTP 403`）與 `Cache-Control: no-store`。
- **生效順序與關卡 B 追蹤項目**：
  1. 本關卡 A PR 經審核工作者核准並由 GitHub 自動化合併至 `main`。
  2. **關卡 B 開工前置條件**：須先由產品負責人確認第 3、4 步手機驗收已完成，或明說略過，才開始實作 `004_scorecard.sql`、API、頁面、完整測試與 `DEPLOY_STEP5.md`。
  3. **關卡 B 併入項目（依 PR #20 審核意見）**：
     - 成績頁須顯示「有幾筆未計入（不屬於任何洞）」，並可點進去改洞號。
     - 以 100 場合成資料實測 `GET /api/v1/rounds`（球局清單）執行速度並回報結果。
  4. **關卡 C 部署前置條件**：動手部署、執行遷移與匯入真實球場 JSON 前，逐項列出並取得產品負責人明確同意。

## 7. 審核工作者裁決與受影響角色共同審核欄

- 2026-12-22（PR #20，`98e2834`）：退件。分洞核心已通過（勿改動）；要求修正 4 項規格／合約問題：（1）接受建議後於地圖頁還原顯示視為 `rejected` 且 `resolved_suggestions` 由處理紀錄產生不得因重算／補傳消失；（2）新增 `repeated_holes` 暫定原因、防單點誤分判定與計分範例；（3）手動加減桿改為目標值 `action: "set", manual_delta` 確保重送冪等並定義補傳合併多錨點 Last-Write-Wins 取值；（4）暫定球建議新增發球台鄰近門檻 `min(80.0, 0.35 * L)` 與整場時間順序罰桿檢查（涵蓋飄移成不確定／洞外之罰桿）。本次修正版待複審。

| 受影響角色 | 審查版本 | 結論與證據 | 未決項目 |
| --- | --- | --- | --- |
| 軟體開發（提案者） | 本次修正提交 | 已依 PR #20 審核意見修訂合約 v1.3、設計規格與合約測試，分洞核心維持原審通過版本未動 | 待審核工作者複審核准；關卡 B 開工前待產品負責人確認第 3、4 步手機驗收狀態 |
| 審核工作者 | `98e2834` | 退件（分洞核心通過；規格與合約 4 項待修） | 待針對本次修正提交複審 |
