# 第 4 步「衛星地圖」前後端與資料庫部署方案（只寫不執行，待審核核准且產品負責人另行同意後施作）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前連線或變更 VPS、套用 `003_event_adjustments.sql` 遷移或重建容器；僅供審核工作者審查及後續取得產品負責人同意後依步驟執行。

## 1. 部署範圍與不變項目

- **本次變更**：
  1. 資料庫僅新增套用編號遷移 `backend/migrations/003_event_adjustments.sql`（新增 Append-Only 的 `event_adjustments` 資料表、外鍵參考 `raw_events(id)`、三個阻擋觸發器與 `golf_app` `SELECT, INSERT` 權限；**絕不重跑或修改 `001_raw_events.sql`、`002_tag_bindings.sql`、`raw_events` 或 `tag_bindings`**）。
  2. 更新並重建 `golf-tracker-backend-1` 與 `golf-tracker-frontend-1`（不動 `golf-tracker-postgres-1` 與 `data/postgres`）。
  3. 示範假資料僅存在前端固定檔 `frontend/lib/map-demo-data.mjs`，**絕不寫入正式資料庫、遷移或部署腳本**。
- **預期不變項目（若執行時發現需更動，必須立即停下說明並徵求同意）**：
  - `/opt/apps/golf-tracker/.env`（維持原有 `WEB_PASSWORD_HASH`、`SESSION_SECRET`、`ALLOWED_ORIGIN`、`API_KEY`、`DATABASE_URL` 與權限 `600`，不新增金鑰或外部圖資帳號）。
  - `/opt/apps/proxy/conf.d/golf.conf`（Nginx 已於第 2 步將 `https://golf.fatelie.com/` 反代至 `golf-ui:3000` 並將 `/api/v1/` 反代至 `golf-api:8000`；新增的 `/map` 頁面與 `/api/v1/map/*`、`/api/v1/events/*/adjustments` 路由直接沿用既有規則，**無需修改 Nginx**）。
  - DNS、TLS 憑證、主機對外監聽連接埠（維持僅 `22`、`80`、`443`）與每日備份／certbot crontab 排程皆維持不變。

---

## 2. 空照圖來源與條款摘要（與本部署相依之合規要求）

- **預設圖資**：內政部國土測繪中心 `PHOTO2`（正射影像圖，臺灣通用）
  - 網址樣板：`https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}`
  - 官方條款：`https://maps.nlsc.gov.tw/pro/use_clause.jsp` 與 `https://maps.nlsc.gov.tw/S09SOA/`（`免申請服務介接說明表.pdf`）
  - 合規實作：畫面底端常駐顯示 `圖資來源：內政部國土測繪中心（正射影像圖 PHOTO2）`、不移除影像既有浮水印、不於伺服器或 Service Worker 快取空照圖磚（`golf-tracker-shell-v5` 僅處理同源殼層，排除跨源與 `/wmts/`、`/MapServer/tile/`、`/api/`）。
- **備用圖資**：Esri World Imagery（`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`），免帳號金鑰，集中於 `frontend/lib/map-tiles.mjs` 並提供畫面一鍵切換。

---

## 3. 部署前強制完整備份（須確認全部備份非空且可用才可遷移與更新）

> 所有 VPS 腳本須以 `set -euo pipefail` 執行，記下實際 `TS` 值供後續驗證與回滾使用。

```sh
#!/usr/bin/env bash
set -euo pipefail

cd /opt/apps/golf-tracker
TS=$(date +%Y%m%d-%H%M%S)
echo "TS=${TS}"

mkdir -p /opt/apps/golf-tracker/backups/pre-migration \
         /opt/apps/golf-tracker/backups/env \
         /opt/apps/golf-tracker/backups/src
chmod 700 /opt/apps/golf-tracker/backups \
          /opt/apps/golf-tracker/backups/pre-migration \
          /opt/apps/golf-tracker/backups/env

# 1. 遷移前資料庫完整邏輯備份（獨立存放於 pre-migration/，絕不受每日備份清理影響）
PRE_TMP="/opt/apps/golf-tracker/backups/pre-migration/.golf-pre-step4-${TS}.dump.tmp"
PRE_OUT="/opt/apps/golf-tracker/backups/pre-migration/golf-pre-step4-${TS}.dump"
trap 'rm -f "$PRE_TMP"' EXIT
docker compose exec -T postgres pg_dump -U postgres -d golf --format=custom --compress=9 > "$PRE_TMP"
test -s "$PRE_TMP"
chmod 600 "$PRE_TMP"
mv "$PRE_TMP" "$PRE_OUT"
docker compose exec -T postgres pg_restore --list < "$PRE_OUT" | wc -l

# 2. 備份 .env（維持權限 600，不顯示內容）
cp -p /opt/apps/golf-tracker/.env "/opt/apps/golf-tracker/backups/env/env-pre-step4-${TS}.bak"
chmod 600 "/opt/apps/golf-tracker/backups/env/env-pre-step4-${TS}.bak"
test -s "/opt/apps/golf-tracker/backups/env/env-pre-step4-${TS}.bak"

# 3. 備份現行 Nginx 設定（雖預期不動，仍留存快照）
cp -p /opt/apps/proxy/conf.d/golf.conf "/opt/apps/proxy/conf.d/golf.conf.pre-step4-${TS}.bak"
test -s "/opt/apps/proxy/conf.d/golf.conf.pre-step4-${TS}.bak"

# 4. 保留目前可用的前後端映像（零重建回滾用）
PREV_FE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-frontend-1)
PREV_BE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-backend-1)
docker tag "$PREV_FE_ID" "golf-tracker-frontend:backup-step4-${TS}"
docker tag "$PREV_FE_ID" "golf-tracker-frontend:rollback-prev"
docker tag "$PREV_BE_ID" "golf-tracker-backend:backup-step4-${TS}"
docker tag "$PREV_BE_ID" "golf-tracker-backend:rollback-prev"

# 5. 備份現行 compose.yml、backend/ 與 frontend/ 原始檔
tar --exclude='frontend/node_modules' --exclude='frontend/.next' --exclude='backend/.venv' --exclude='backend/__pycache__' \
  -czf "/opt/apps/golf-tracker/backups/src/app-src-pre-step4-${TS}.tar.gz" \
  -C /opt/apps/golf-tracker compose.yml backend frontend
test -s "/opt/apps/golf-tracker/backups/src/app-src-pre-step4-${TS}.tar.gz"
```

---

## 4. 以 LF 換行打包上傳程式碼並替換目錄

1. **在本機**從已合併 `main` 的核准提交（`<APPROVED_SHA>`）以強制 LF 換行打包（避免 Windows CRLF 問題）：
   ```sh
   git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz \
     -o step4-release.tar.gz <APPROVED_SHA> docker-compose.yml backend frontend
   scp step4-release.tar.gz vps:/tmp/step4-release.tar.gz
   ```
2. **在 VPS**（`set -euo pipefail`）解壓驗證關鍵檔案與無 CRLF 後替換（保留 `.prev`，**絕不動 `.env` 與 `data/postgres`**）：
   ```sh
   #!/usr/bin/env bash
   set -euo pipefail
   cd /opt/apps/golf-tracker
   rm -rf release.new
   mkdir -p release.new
   tar -xzf /tmp/step4-release.tar.gz -C release.new
   test -f release.new/backend/migrations/003_event_adjustments.sql
   test -f release.new/backend/map_store.py
   test -f release.new/frontend/app/map/page.tsx
   test -f release.new/frontend/components/MapWorkspace.tsx
   test -f release.new/frontend/components/MapCanvas.tsx
   test -f release.new/frontend/lib/map-tiles.mjs
   test -f release.new/frontend/lib/map-geometry.mjs
   ! grep -q $'\r' release.new/backend/migrations/003_event_adjustments.sql
   ! grep -q $'\r' release.new/backend/map_store.py

   rm -rf backend.prev frontend.prev
   mv backend backend.prev
   mv frontend frontend.prev
   cp -p compose.yml compose.yml.prev
   mv release.new/backend backend
   mv release.new/frontend frontend
   mv release.new/docker-compose.yml compose.yml
   rm -rf release.new /tmp/step4-release.tar.gz
   test "$(stat -c%a /opt/apps/golf-tracker/.env)" = "600"
   ```

---

## 5. 只套用 `003_event_adjustments.sql` 遷移並更新前後端容器

```sh
#!/usr/bin/env bash
set -euo pipefail
cd /opt/apps/golf-tracker

# 1. 只套用 003_event_adjustments.sql（絕不動 001、002、raw_events 或 tag_bindings）
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf \
  < /opt/apps/golf-tracker/backend/migrations/003_event_adjustments.sql

# 2. 僅查詢系統目錄確認 event_adjustments 存在、golf_app 僅有 INSERT,SELECT、三個阻擋觸發器都在
test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT to_regclass('public.event_adjustments');")" = "event_adjustments"

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type)
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND table_name = 'event_adjustments' AND grantee = 'golf_app';")" = "INSERT,SELECT"

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT COUNT(*) FROM pg_trigger WHERE tgrelid = 'public.event_adjustments'::regclass AND NOT tgisinternal;")" -eq 3

# 3. 僅重建並重啟 backend 與 frontend（不動 postgres）
docker compose config --quiet
docker compose build backend frontend
docker compose up -d --no-deps backend frontend

sleep 3
docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
```

---

## 6. 部署後驗證清單（對外驗收，不寫入測試資料）

| 驗證項目 | 預期結果 |
| --- | --- |
| `GET https://golf.fatelie.com/`、`/clubs`、`/events`、`/map`、`/map?demo=1`、`/sw.js` | 皆回 `200` |
| `GET https://golf.fatelie.com/health`、`/docs`、`/redoc`、`/openapi.json` | 皆回 `404` |
| `GET https://golf.fatelie.com/api/v1/map/days`（未帶 Cookie 或帶假 `X-API-Key`） | `401` 且含 `Cache-Control: no-store` |
| `GET https://golf.fatelie.com/api/v1/map/days/2026-12-21`（未帶 Cookie 或帶假 `X-API-Key`） | `401` 且含 `Cache-Control: no-store` |
| `POST https://golf.fatelie.com/api/v1/events/1/adjustments`（未帶 Cookie／錯誤 Origin／硬體金鑰） | 依序回 `403`／`401` 且含 `Cache-Control: no-store` |
| `ss -tln` | 對外監聽僅 `22`、`80`、`443`；無 `3000`、`8000`、`5432` |
| `docker compose exec -T frontend npm test` | 0 failed（含首頁未載入 `maplibre-gl` 與 SW v5 檢查） |
| 暫時庫還原實測（`golf_restore_test`） | 比對 `raw_events`、`tag_bindings`、`event_adjustments` 筆數及各 3 個阻擋觸發器，驗畢刪除 `golf_restore_test` |

---

## 7. 手機驗收步驟（建議 360 px 寬 Android Chrome）

1. **免登入示範模式驗證（`/map?demo=1`）**：
   - 確認畫面上方持續顯示「**示範資料**」徽章與說明，地圖底部顯示「**圖資來源：內政部國土測繪中心（正射影像圖 PHOTO2）**」。
   - 確認空照圖清晰載入，依序顯示球桿名稱、「未綁定」與「▲ 罰桿貼紙」不同圖示，相鄰點位連線並標示整數碼數。
   - **單指拖點**：直接單指按住任一點位拖曳，確認拖曳時地圖不會同時跟著滑動、上方與連線碼數即時跳動；放開後出現「已微調位置」與「還原位置」按鈕。
   - **還原位置**：點「還原位置」，確認點位回到原始座標且碼數回復。
   - **隱藏與還原**：點「隱藏此點」，確認該點移入下方「已隱藏點位」清單、前後兩點直接重新連線並重算碼數；再於隱藏清單點「還原顯示」，確認點位與連線復原。
   - **近點與清單連動**：在「路線點位與碼數」清單點選連續推桿（#5–#7）或換桿重複點（#2–#3），確認地圖自動定位放大，且操作卡顯示「附近有多個相近點位」可直接一鍵切換。
   - **無定位與時間不明**：捲動至下方確認「無定位紀錄」與「時間不明」皆僅列於清單，未畫點、未連線。
   - **切換日期與重整**：切換到 `2026-12-20` 檢視第二天資料；重新整理頁面後，先前拖曳與隱藏全部恢復原狀。
2. **正式模式與導覽入口驗證**：
   - 分別開啟 `/`（刷標籤頁）、`/clubs`（我的球桿）、`/events`（事件清單），確認三頁均有「**衛星地圖**」入口，且刷標籤頁開啟速度與離線刷卡／補傳不受影響。
   - 登入後開啟 `/map` 檢視實際資料，切換圖資至「Esri 備用」與切回「國土測繪 PHOTO2」，確認來源標示同步更新。
   - 開啟飛航模式測試離線提示：確認上方顯示離線與空照圖讀取失敗提示，但下方點位清單與碼數仍可正常閱讀。

---

## 8. 復原與回滾方式（零重建還原前後端，嚴禁刪除任何歷史表）

```sh
#!/usr/bin/env bash
set -euo pipefail
cd /opt/apps/golf-tracker

# 1. 零重建還原前後端映像（不動 postgres、絕不 DROP TABLE raw_events / tag_bindings / event_adjustments）
docker tag golf-tracker-frontend:rollback-prev golf-tracker-frontend:latest
docker tag golf-tracker-backend:rollback-prev golf-tracker-backend:latest
cp -p compose.yml.prev compose.yml
docker compose up -d --no-build --no-deps --force-recreate backend frontend

# 2. 還原原始檔目錄（不動 .env 與 data/postgres）
rm -rf backend.failed frontend.failed
mv backend backend.failed && mv backend.prev backend
mv frontend frontend.failed && mv frontend.prev frontend
```

- **資料與離線相容性保護**：
  - 回滾後 `event_adjustments` 保留於資料庫中完全不影響第 3 步舊版後端運作（舊版不會查詢或修改該表）。
  - 第 4 步未改動任何 IndexedDB 資料庫結構（`golf-tracker-local-v1` 維持版本 2、`golf-tracker-tags-v1` 維持版本 1），退回舊版前端後手機刷卡與補傳 100% 相容。
  - 回滾全程嚴禁刪除、清空或改寫 `raw_events`、`tag_bindings` 與 `event_adjustments`，嚴禁執行 `docker compose down -v`，嚴禁動到 `data/postgres`、`.env`、Nginx 或 DNS。
