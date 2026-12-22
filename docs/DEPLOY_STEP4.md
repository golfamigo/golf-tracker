# 第 4 步「衛星地圖」前後端與資料庫部署方案（只寫不執行，待審核核准且產品負責人另行同意後施作）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前連線或變更 VPS、套用遷移或重建容器；僅供審核工作者審查及後續取得產品負責人同意後依步驟執行。

## 1. 部署範圍與不變項目

- **本次變更**：
  1. 資料庫僅確認／重套編號遷移 `backend/migrations/003_event_adjustments.sql`（**註：`003_event_adjustments.sql` 已於 `TS=20261222-065201` 套用，且 `event_adjustments` 目前為 0 筆空表**；腳本採 `CREATE TABLE IF NOT EXISTS`、`CREATE INDEX IF NOT EXISTS`、`CREATE OR REPLACE FUNCTION`、`DROP TRIGGER IF EXISTS` 與條件授權，重跑完全冪等安全。**嚴禁 `DROP TABLE` 後重建，嚴禁重跑或修改 `001_raw_events.sql`、`002_tag_bindings.sql`、`raw_events` 或 `tag_bindings`**）。
  2. 先以本次 `TS` 獨立標籤建置並驗證前後端新映像（不覆蓋 `latest`、不動線上目錄與容器），通過後再替換目錄並以已建好的映像啟動 `golf-tracker-backend-1` 與 `golf-tracker-frontend-1`（不動 `golf-tracker-postgres-1` 與 `data/postgres`）。
  3. 示範假資料僅存在前端固定檔 `frontend/lib/map-demo-data.mjs`，**絕不寫入正式資料庫、遷移或部署腳本**。
- **主機既有失敗目錄留存規範**：
  - 主機上因 `TS=20261222-065201` 回滾所保留的 `/opt/apps/golf-tracker/backend.failed` 與 `/opt/apps/golf-tracker/frontend.failed` **先予保留，部署腳本不得先行清除**。
  - **清除時機**：僅在下次第 4 步正式部署完成、通過全部對外驗證與 `golf_restore_test` 還原演練、並經審核者唯讀複核通過後，再手動移除 `backend.failed` 與 `frontend.failed`。
- **預期不變項目（若執行時發現需更動，必須立即停下說明並徵求同意）**：
  - `/opt/apps/golf-tracker/.env`（維持原有 `WEB_PASSWORD_HASH`、`SESSION_SECRET`、`ALLOWED_ORIGIN`、`API_KEY`、`DATABASE_URL` 與權限 `600`，不新增金鑰或外部圖資帳號）。
  - `/opt/apps/proxy/conf.d/golf.conf`（Nginx 已於第 2 步將 `https://golf.fatelie.com/` 反代至 `golf-ui:3000` 並將 `/api/v1/` 反代至 `golf-api:8000`；新增的 `/map` 頁面與 `/api/v1/map/*`、`/api/v1/events/*/adjustments` 路由直接沿用既有規則，**無需修改 Nginx**）。
  - DNS、TLS 憑證、主機對外監聽連接埠（維持僅 `22`、`80`、`443`）與每日備份／certbot crontab 排程皆維持不變。

---

## 2. 空照圖來源與條款摘要（與本部署相依之合規要求）

- **預設啟用圖資**：內政部國土測繪中心 `PHOTO2`（正射影像圖，臺灣通用）
  - 網址樣板：`https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}`
  - 官方條款：`https://maps.nlsc.gov.tw/pro/use_clause.jsp` 與 `https://maps.nlsc.gov.tw/S09SOA/`（`免申請服務介接說明表.pdf`）
  - 合規實作：畫面底端常駐顯示 `圖資來源：內政部國土測繪中心（正射影像圖 PHOTO2）`、不移除影像既有浮水印、不於伺服器或 Service Worker 快取空照圖磚（`golf-tracker-shell-v5` 僅處理同源殼層，排除跨源與 `/wmts/`、`/MapServer/tile/`、`/api/`）。
- **備用圖資設定（預設停用）**：`frontend/lib/map-tiles.mjs` 僅保留 Esri World Imagery 設定項目且預設 `enabled: false`（畫面不提供切換）；因 Esri 官方規範須確認帳號與存取金鑰條件，待日後完成條款確認後再行評估啟用。

---

## 3. 本機打包並上傳（以強制 LF 換行打包）

在本機從已合併 `main` 的核准提交（`<APPROVED_SHA>`）以強制 LF 換行打包並上傳至 VPS：

```sh
git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz \
  -o step4-release.tar.gz <APPROVED_SHA> docker-compose.yml backend frontend
scp step4-release.tar.gz vps:/tmp/step4-release.tar.gz
```

---

## 4. 在 VPS 以 `nohup` 執行部署腳本（全程固定同一個 `TS`）

> 執行順序嚴格為：**備份 → 解壓與 CRLF 檢查 → 以本次 `TS` 獨立標籤先建置並驗證新映像（含 `import main` 與前端 `npm test`）→ 冪等套用 `003` → 替換目錄 → 將驗證完畢之映像標記為 `latest` 並以 `--no-build` 啟動（不再重建）**。
> 若映像建置或容器內自檢失敗，線上的 `backend/`、`frontend/`、`compose.yml`、`:latest` 映像、資料庫與運作中容器都**完全沒動過**。

### 4.1 產生並執行主部署腳本 `/tmp/deploy_step4.sh`

```sh
# 登入 VPS 後先固定同一個 TS（後續每段與回滾均沿用此 TS）
export TS=$(date +%Y%m%d-%H%M%S)
echo "${TS}" > /tmp/step4-deploy.ts
echo "TS=${TS}"

cat <<'EOF' > /tmp/deploy_step4.sh
#!/usr/bin/env bash
set -euo pipefail

TS="${TS:-$(cat /tmp/step4-deploy.ts)}"
echo "[step4] START TS=${TS}"
cd /opt/apps/golf-tracker

# ------------------------------------------------------------------
# 階段 A：部署前強制完整備份（使用同一個 TS）
# ------------------------------------------------------------------
mkdir -p /opt/apps/golf-tracker/backups/pre-migration \
         /opt/apps/golf-tracker/backups/env \
         /opt/apps/golf-tracker/backups/src
chmod 700 /opt/apps/golf-tracker/backups \
          /opt/apps/golf-tracker/backups/pre-migration \
          /opt/apps/golf-tracker/backups/env

# 1. 遷移前資料庫完整邏輯備份（獨立存放於 pre-migration/）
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
echo "[step4] BACKUP_DONE TS=${TS}"

# ------------------------------------------------------------------
# 階段 B：解壓檢查、零 CRLF 驗證，先建置獨立 TS 標籤新映像並完成容器自檢
# （本階段完全不動線上 backend/、frontend/、compose.yml、:latest、資料庫與運作中容器）
# ------------------------------------------------------------------
rm -rf release.new
mkdir -p release.new
tar -xzf /tmp/step4-release.tar.gz -C release.new
test -f release.new/backend/migrations/003_event_adjustments.sql
test -f release.new/backend/map_store.py
test -f release.new/backend/.dockerignore
test -f release.new/frontend/app/map/page.tsx
test -f release.new/frontend/components/MapWorkspace.tsx
test -f release.new/frontend/components/MapCanvas.tsx
test -f release.new/frontend/lib/map-tiles.mjs
test -f release.new/frontend/lib/map-geometry.mjs
test -f release.new/docker-compose.yml

# 明確檢查 backend、frontend 與 docker-compose.yml 全部文字檔皆不含 CR
if grep -rnI $'\r' release.new/backend release.new/frontend release.new/docker-compose.yml; then
  echo "[step4] ERROR: CRLF detected in release text files (TS=${TS})" >&2
  exit 1
fi
echo "[step4] CRLF_CHECK=PASS"

# 使用本次 TS 獨立標籤建置，絕不先覆蓋 latest
docker build -t "golf-tracker-backend:release-${TS}" release.new/backend
docker run --rm --network none "golf-tracker-backend:release-${TS}" python -c "import main"
echo "[step4] BACKEND_IMAGE_READY tag=golf-tracker-backend:release-${TS}"

docker build -t "golf-tracker-frontend:release-${TS}" release.new/frontend
docker run --rm --network none "golf-tracker-frontend:release-${TS}" npm test
echo "[step4] FRONTEND_IMAGE_READY tag=golf-tracker-frontend:release-${TS}"

# ------------------------------------------------------------------
# 階段 C：冪等套用 003_event_adjustments.sql（不得 DROP、不得重跑 001/002）
# 註：003 已於 TS=20261222-065201 套用且 event_adjustments 為空表，重跑本檔安全
# ------------------------------------------------------------------
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf \
  < /opt/apps/golf-tracker/release.new/backend/migrations/003_event_adjustments.sql

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT to_regclass('public.event_adjustments');")" = "event_adjustments"

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type)
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND table_name = 'event_adjustments' AND grantee = 'golf_app';")" = "INSERT,SELECT"

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT COUNT(*) FROM pg_trigger WHERE tgrelid = 'public.event_adjustments'::regclass AND NOT tgisinternal;")" -eq 3
echo "[step4] MIGRATION_003_VERIFIED TS=${TS}"

# ------------------------------------------------------------------
# 階段 D：替換目錄並直接以已建好之獨立標籤映像啟動（不再重建）
# （不動主機既有的 backend.failed / frontend.failed）
# ------------------------------------------------------------------
rm -rf backend.prev frontend.prev
mv backend backend.prev
mv frontend frontend.prev
cp -p compose.yml compose.yml.prev
mv release.new/backend backend
mv release.new/frontend frontend
mv release.new/docker-compose.yml compose.yml
rm -rf release.new /tmp/step4-release.tar.gz
test "$(stat -c%a /opt/apps/golf-tracker/.env)" = "600"
echo "[step4] DIR_SWAPPED TS=${TS}"

docker compose config --quiet
docker tag "golf-tracker-backend:release-${TS}" golf-tracker-backend:latest
docker tag "golf-tracker-frontend:release-${TS}" golf-tracker-frontend:latest
docker compose up -d --no-build --no-deps backend frontend

# 容器更新後等待 40 秒讓前後端完整就緒再進行驗證
echo "[step4] Waiting 40s for backend and frontend warmup (TS=${TS})..."
sleep 40

docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
echo "[step4] DONE TS=${TS}"
EOF

chmod 700 /tmp/deploy_step4.sh
nohup env TS="${TS}" bash /tmp/deploy_step4.sh > "/tmp/deploy-step4-${TS}.log" 2>&1 < /dev/null &
echo "PID=$! LOG=/tmp/deploy-step4-${TS}.log"
```

### 4.2 檢視部署進度

```sh
TS="$(cat /tmp/step4-deploy.ts)"
tail -n 50 "/tmp/deploy-step4-${TS}.log"
```

---

## 5. 部署後驗證清單（對外驗收，不寫入測試資料）

| 驗證項目 | 預期結果 |
| --- | --- |
| `GET https://golf.fatelie.com/`、`/clubs`、`/events`、`/map`、`/map?demo=1`、`/sw.js` | 皆回 `200` |
| `GET https://golf.fatelie.com/health`、`/docs`、`/redoc`、`/openapi.json` | 皆回 `404` |
| `GET https://golf.fatelie.com/api/v1/map/days`（未帶 Cookie 或帶假 `X-API-Key`） | `401` 且含 `Cache-Control: no-store` |
| `GET https://golf.fatelie.com/api/v1/map/days/2026-12-21`（未帶 Cookie 或帶假 `X-API-Key`） | `401` 且含 `Cache-Control: no-store` |
| `GET https://golf.fatelie.com/api/v1/map/days/0001-01-01` 與 `9999-12-31`（已登入） | 由 GitHub 測試涵蓋回 `400`（不得回 `500`），線上不以密碼實測 |
| `POST https://golf.fatelie.com/api/v1/events/1/adjustments`（未帶 Cookie／錯誤 Origin／硬體金鑰） | 依序回 `403`／`401` 且含 `Cache-Control: no-store` |
| `ss -tln` | 對外監聽僅 `22`、`80`、`443`；無 `3000`、`8000`、`5432` |
| `docker compose exec -T frontend npm test` | 0 failed（含首頁未載入 `maplibre-gl` 與 SW v5 檢查） |
| 暫時庫還原實測（`golf_restore_test`） | 執行 `backup_db.sh` 後還原比對 `raw_events`、`tag_bindings`、`event_adjustments` 筆數及各 3 個阻擋觸發器，驗畢刪除 `golf_restore_test` 並確認已刪 |

---

## 6. 手機驗收步驟（建議 360 px 寬 Android Chrome）

1. **免登入示範模式驗證（`/map?demo=1`）**：
   - 確認畫面上方持續顯示「**示範資料**」徽章與說明，地圖底部顯示「**圖資來源：內政部國土測繪中心（正射影像圖 PHOTO2）**」，畫面未出現未授權備用圖資切換按鈕。
   - 確認空照圖清晰載入，依序顯示球桿名稱、「未綁定」與「▲ 罰桿貼紙」不同圖示，相鄰點位連線並標示整數碼數。
   - **單指拖點**：直接單指按住任一點位拖曳，確認點位跟隨手指移動、地圖不會同時平移、拖曳中即時更新前後碼數；放開後出現「已微調位置」與「還原位置」按鈕，且**地圖視窗位置不會上下跳動**。
   - **拖曳後平移與縮放**：放開點位後，在空照圖空白處單指平移地圖、雙指縮放地圖，確認皆流暢正常。
   - **還原位置**：點「還原位置」，確認點位回到原始座標且碼數回復。
   - **隱藏與還原**：點「隱藏此點」，確認該點移入下方「已隱藏點位」清單、前後兩點直接重新連線並重算碼數；再於隱藏清單點「還原顯示」，確認點位與連線復原。
   - **近點與清單連動**：在「路線點位與碼數」清單點選連續推桿（#5–#7）或換桿重複點（#2–#3），確認地圖自動定位放大，且操作卡顯示「附近有多個相近點位」可直接一鍵切換。
   - **無定位與時間不明**：捲動至下方確認「無定位紀錄」與「時間不明」皆僅列於清單，未畫點、未連線。
   - **切換日期與重整**：切換到 `2026-12-20` 檢視第二天資料；重新整理頁面後，先前拖曳與隱藏全部恢復原狀。
2. **正式模式、斷網提示與導覽入口驗證**：
   - 分別開啟 `/`（刷標籤頁）、`/clubs`（我的球桿）、`/events`（事件清單），確認三頁均有「**衛星地圖**」入口，且刷標籤頁開啟速度與離線刷卡／補傳不受影響。
   - 登入後開啟 `/map` 檢視實際資料。
   - **關閉 Wi-Fi 與行動網路**（不要使用飛航模式）測試離線提示：確認地圖下方顯示離線與空照圖讀取失敗提示，且點位連線、下方清單與碼數仍可正常檢視；重新開啟 Wi-Fi 或行動網路後空照圖自動恢復載入。

---

## 7. 復原與回滾方式（分「目錄尚未替換」與「已替換」兩種情況，嚴禁刪除任何歷史表）

### 情況一：目錄尚未替換（階段 A 備份、階段 B 解壓／CRLF／建置新映像、或階段 C 套用 `003` 前失敗）

此階段線上 `backend/`、`frontend/`、`compose.yml`、`:latest` 映像與運作中容器皆**完全未被改動**，**不需要重建或重啟任何容器**，也不得重複執行部署腳本。確認日誌失敗點後，僅清理本次未啟用的暫存物並回報：

```sh
TS="$(cat /tmp/step4-deploy.ts)"
rm -rf /opt/apps/golf-tracker/release.new /tmp/step4-release.tar.gz
docker image rm -f "golf-tracker-backend:release-${TS}" "golf-tracker-frontend:release-${TS}" || true
```

### 情況二：目錄已替換後才失敗（階段 D 啟動或驗證失敗）

僅在確認 `backend.prev` 與 `frontend.prev` 皆由**本次 `TS`** 所產生時，以 `nohup` 執行零重建回滾（全程沿用同一個 `TS`，不覆蓋既有 `backend.failed`／`frontend.failed`，並保留 `event_adjustments`）：

```sh
# 登入 VPS 後讀取同一個 TS 並以 nohup 執行回滾腳本
TS="$(cat /tmp/step4-deploy.ts)"

cat <<'EOF' > /tmp/rollback_step4.sh
#!/usr/bin/env bash
set -euo pipefail

TS="${TS:-$(cat /tmp/step4-deploy.ts)}"
echo "[rollback-step4] START TS=${TS}"
cd /opt/apps/golf-tracker

# 1. 零重建還原前後端映像（不動 postgres、絕不 DROP TABLE raw_events / tag_bindings / event_adjustments）
docker tag "golf-tracker-frontend:backup-step4-${TS}" golf-tracker-frontend:latest
docker tag "golf-tracker-backend:backup-step4-${TS}" golf-tracker-backend:latest
cp -p compose.yml.prev compose.yml
docker compose up -d --no-build --no-deps --force-recreate backend frontend

# 2. 還原原始檔目錄（保留既有 backend.failed / frontend.failed，本次失敗目錄以 TS 區隔）
rm -rf "backend.failed-${TS}" "frontend.failed-${TS}"
mv backend "backend.failed-${TS}"
mv backend.prev backend
mv frontend "frontend.failed-${TS}"
mv frontend.prev frontend

echo "[rollback-step4] Waiting 40s for warmup (TS=${TS})..."
sleep 40
docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
echo "[rollback-step4] DONE TS=${TS}"
EOF

chmod 700 /tmp/rollback_step4.sh
nohup env TS="${TS}" bash /tmp/rollback_step4.sh > "/tmp/rollback-step4-${TS}.log" 2>&1 < /dev/null &
echo "PID=$! LOG=/tmp/rollback-step4-${TS}.log"
```

- **資料、離線相容性與失敗目錄清理規範**：
  - 回滾後 `event_adjustments` 保留於資料庫中完全不影響第 3 步舊版後端運作（舊版不會查詢或修改該表）。
  - 第 4 步未改動任何 IndexedDB 資料庫結構（`golf-tracker-local-v1` 維持版本 2、`golf-tracker-tags-v1` 維持版本 1），退回舊版前端後手機刷卡與補傳 100% 相容。
  - 回滾全程嚴禁刪除、清空或改寫 `raw_events`、`tag_bindings` 與 `event_adjustments`，嚴禁執行 `docker compose down -v`，嚴禁動到 `data/postgres`、`.env`、Nginx 或 DNS。
  - 主機上既有之 `backend.failed`、`frontend.failed`（以及若本次產生之 `backend.failed-${TS}`、`frontend.failed-${TS}`），須待後續第 4 步成功部署並通過對外驗證、`golf_restore_test` 還原驗證及審核者唯讀複核後，再手動清除。
