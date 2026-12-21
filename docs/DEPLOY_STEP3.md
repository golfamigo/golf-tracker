# 第 3 步「認得球桿」前後端與資料庫部署方案（只寫不執行，待審核核准且產品負責人另行同意後施作）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前連線或變更 VPS、套用 `002_tag_bindings.sql` 遷移或重建容器；僅供審核工作者審查及後續取得產品負責人同意後依步驟執行。

## 1. 部署範圍與不變項目

- **本次變更**：
  1. 資料庫僅新增套用編號遷移 `backend/migrations/002_tag_bindings.sql`（新增 Append-Only 的 `tag_bindings` 資料表、觸發器與 `golf_app` `SELECT, INSERT` 權限；**絕不重跑或修改 `001_raw_events.sql` 或 `raw_events`**）。
  2. 更新並重建 `golf-tracker-backend-1` 與 `golf-tracker-frontend-1`（不動 `golf-tracker-postgres-1` 與 `data/postgres`）。
- **預期不變項目（若執行時發現需更動，必須立即停下說明並徵求同意）**：
  - `/opt/apps/golf-tracker/.env`（沿用第 2 步已設定之 `WEB_PASSWORD_HASH`、`SESSION_SECRET`、`ALLOWED_ORIGIN`、`API_KEY`、`DATABASE_URL`，維持權限 `600`）。
  - `/opt/apps/proxy/conf.d/golf.conf`（Nginx 已於第 2 步將 `https://golf.fatelie.com/` 反代至 `golf-ui:3000` 並將 `/api/v1/` 反代至 `golf-api:8000`；新增的 `/clubs` 頁面與 `/api/v1/tags*` 路由直接沿用既有規則，無需修改 Nginx）。
  - DNS、TLS 憑證、主機對外監聽連接埠（維持僅 `22`、`80`、`443`）與每日備份／certbot crontab 排程皆維持不變。

---

## 2. 部署前強制完整備份（須確認全部備份非空且可用才可遷移與更新）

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
PRE_TMP="/opt/apps/golf-tracker/backups/pre-migration/.golf-pre-step3-${TS}.dump.tmp"
PRE_OUT="/opt/apps/golf-tracker/backups/pre-migration/golf-pre-step3-${TS}.dump"
trap 'rm -f "$PRE_TMP"' EXIT
docker compose exec -T postgres pg_dump -U postgres -d golf --format=custom --compress=9 > "$PRE_TMP"
test -s "$PRE_TMP"
chmod 600 "$PRE_TMP"
mv "$PRE_TMP" "$PRE_OUT"
docker compose exec -T postgres pg_restore --list < "$PRE_OUT" | wc -l

# 2. 備份 .env（維持權限 600，不顯示內容）
cp -p /opt/apps/golf-tracker/.env "/opt/apps/golf-tracker/backups/env/env-pre-step3-${TS}.bak"
chmod 600 "/opt/apps/golf-tracker/backups/env/env-pre-step3-${TS}.bak"
test -s "/opt/apps/golf-tracker/backups/env/env-pre-step3-${TS}.bak"

# 3. 備份現行 Nginx 設定（雖預期不動，仍留存快照）
cp -p /opt/apps/proxy/conf.d/golf.conf "/opt/apps/proxy/conf.d/golf.conf.pre-step3-${TS}.bak"
test -s "/opt/apps/proxy/conf.d/golf.conf.pre-step3-${TS}.bak"

# 4. 保留目前可用的前後端映像（零重建回滾用）
PREV_FE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-frontend-1)
PREV_BE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-backend-1)
docker tag "$PREV_FE_ID" "golf-tracker-frontend:backup-step3-${TS}"
docker tag "$PREV_FE_ID" "golf-tracker-frontend:rollback-prev"
docker tag "$PREV_BE_ID" "golf-tracker-backend:backup-step3-${TS}"
docker tag "$PREV_BE_ID" "golf-tracker-backend:rollback-prev"
docker run --rm --network none golf-tracker-frontend:rollback-prev npm test

# 5. 備份現行 compose.yml、backend/ 與 frontend/ 原始檔
tar --exclude='frontend/node_modules' --exclude='frontend/.next' --exclude='backend/.venv' --exclude='backend/__pycache__' \
  -czf "/opt/apps/golf-tracker/backups/src/app-src-pre-step3-${TS}.tar.gz" \
  -C /opt/apps/golf-tracker compose.yml backend frontend
test -s "/opt/apps/golf-tracker/backups/src/app-src-pre-step3-${TS}.tar.gz"
```

---

## 3. 以 LF 換行打包上傳程式碼並替換目錄

1. **在本機**從已合併 `main` 的核准提交（`<APPROVED_SHA>`）以強制 LF 換行打包（避免 Windows CRLF 問題）：
   ```sh
   git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz \
     -o step3-release.tar.gz <APPROVED_SHA> docker-compose.yml backend frontend
   scp step3-release.tar.gz vps:/tmp/step3-release.tar.gz
   ```
2. **在 VPS**（`set -euo pipefail`）解壓驗證關鍵檔案與無 CRLF 後替換（保留 `.prev`，**絕不動 `.env` 與 `data/postgres`**）：
   ```sh
   #!/usr/bin/env bash
   set -euo pipefail
   cd /opt/apps/golf-tracker
   rm -rf release.new
   mkdir -p release.new
   tar -xzf /tmp/step3-release.tar.gz -C release.new
   test -f release.new/backend/migrations/002_tag_bindings.sql
   test -f release.new/backend/club_catalog.json
   test -f release.new/backend/tags_store.py
   test -f release.new/frontend/app/clubs/page.tsx
   test -f release.new/frontend/lib/club_catalog.json
   ! grep -q $'\r' release.new/backend/migrations/002_tag_bindings.sql
   ! grep -q $'\r' release.new/backend/tags_store.py

   rm -rf backend.prev frontend.prev
   mv backend backend.prev
   mv frontend frontend.prev
   cp -p compose.yml compose.yml.prev
   mv release.new/backend backend
   mv release.new/frontend frontend
   mv release.new/docker-compose.yml compose.yml
   rm -rf release.new /tmp/step3-release.tar.gz
   test "$(stat -c%a /opt/apps/golf-tracker/.env)" = "600"
   ```

---

## 4. 只套用 `002_tag_bindings.sql` 遷移並更新前後端容器

```sh
#!/usr/bin/env bash
set -euo pipefail
cd /opt/apps/golf-tracker

# 1. 只套用 002_tag_bindings.sql（不動 001 或 raw_events）
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf \
  < /opt/apps/golf-tracker/backend/migrations/002_tag_bindings.sql

# 2. 僅查詢系統目錄確認 tag_bindings 存在、golf_app 僅有 INSERT,SELECT、三個阻擋觸發器都在
test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT to_regclass('public.tag_bindings');")" = "tag_bindings"

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type)
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND table_name = 'tag_bindings' AND grantee = 'golf_app';")" = "INSERT,SELECT"

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
  "SELECT COUNT(*) FROM pg_trigger WHERE tgrelid = 'public.tag_bindings'::regclass AND NOT tgisinternal;")" -eq 3

# 3. 僅重建並重啟 backend 與 frontend（不動 postgres）
docker compose config --quiet
docker compose build backend frontend
docker compose up -d --no-deps backend frontend

sleep 3
docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
```

---

## 5. 部署後驗證清單與非 0 筆還原實測

1. **執行一次手動備份並還原至暫時庫 `golf_restore_test`**（本次須比對**非 0 筆**的 `raw_events` 與 `tag_bindings` 筆數及兩表各有 3 個阻擋觸發器，驗完僅刪除 `golf_restore_test`）：
   ```sh
   #!/usr/bin/env bash
   set -euo pipefail
   /opt/apps/golf-tracker/backup_db.sh
   LATEST_DUMP=$(ls -1t /opt/apps/golf-tracker/backups/daily/golf-daily-*.dump | head -n 1)

   PROD_RAW=$(docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM public.raw_events;")
   PROD_TAG=$(docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM public.tag_bindings;")
   test "$PROD_RAW" -gt 0

   docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
     -c "DROP DATABASE IF EXISTS golf_restore_test;" \
     -c "CREATE DATABASE golf_restore_test;"

   docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     pg_restore -U postgres -d golf_restore_test --no-owner < "$LATEST_DUMP"

   RESTORED_RAW=$(docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U postgres -d golf_restore_test -Atc "SELECT COUNT(*) FROM public.raw_events;")
   RESTORED_TAG=$(docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U postgres -d golf_restore_test -Atc "SELECT COUNT(*) FROM public.tag_bindings;")
   echo "PROD_RAW=${PROD_RAW} RESTORED_RAW=${RESTORED_RAW} | PROD_TAG=${PROD_TAG} RESTORED_TAG=${RESTORED_TAG}"
   test "$PROD_RAW" = "$RESTORED_RAW"
   test "$PROD_TAG" = "$RESTORED_TAG"

   docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
     -c "DROP DATABASE golf_restore_test;"
   ```
2. **對外驗證清單（不得使用真實密碼，不得寫入測試資料）**：

| 驗證項目 | 預期結果 |
| --- | --- |
| `GET https://golf.fatelie.com/`、`/events`、`/clubs`、`/sw.js` | 皆回 `200` |
| `GET https://golf.fatelie.com/health`、`/docs`、`/redoc`、`/openapi.json` | 皆回 `404` |
| `GET https://golf.fatelie.com/api/v1/tags`（未帶 Cookie 或帶假 `X-API-Key`） | `401` 且含 `Cache-Control: no-store` |
| `GET https://golf.fatelie.com/api/v1/events`（未帶 Cookie） | `401` 且含 `Cache-Control: no-store` |
| `ss -tln` | 對外監聽僅 `22`、`80`、`443`；無 `3000`、`8000`、`5432` |
| `docker compose exec -T frontend npm test` | 0 failed |
| 暫時庫還原實測 | `golf_restore_test` 還原之非 0 筆 `raw_events` 與 `tag_bindings` 筆數一致且已刪除暫時庫 |
| 更新 `C:/Users/88698/shared-ai/vps.md` | 補記第 3 步部署現況、版本與變更紀錄（不含任何密鑰） |

---

## 6. 復原與回滾方式（零重建還原前後端，嚴禁刪除 `raw_events` 或 `tag_bindings`）

```sh
#!/usr/bin/env bash
set -euo pipefail
cd /opt/apps/golf-tracker

# 1. 零重建還原前後端映像（不動 postgres、絕不 DROP TABLE raw_events 或 tag_bindings）
docker tag golf-tracker-frontend:rollback-prev golf-tracker-frontend:latest
docker tag golf-tracker-backend:rollback-prev golf-tracker-backend:latest
cp -p compose.yml.prev compose.yml
docker compose up -d --no-build --no-deps --force-recreate backend frontend

# 2. 還原原始檔目錄（不動 .env 與 data/postgres）
rm -rf backend.failed frontend.failed
mv backend backend.failed && mv backend.prev backend
mv frontend frontend.failed && mv frontend.prev frontend
```

- **手機端 IndexedDB 回滾相容性保證**：第 3 步將球桿／貼紙名稱快取獨立存放於專屬 IndexedDB 資料庫 `golf-tracker-tags-v1`（版本 1），主紀錄資料庫 `golf-tracker-local-v1` **維持版本 2 與原有三個 store（`tap_records`、`device_meta`、`upload_state`），完全不升版**。因此執行上述回滾退回第 2 步舊版前端後，手機瀏覽器仍可正常以版本 2 開啟主資料庫讀取既有紀錄、繼續刷卡存檔與補傳，不會發生 IndexedDB `VersionError`。
- **不可逾越之資料保護紅線**：回滾全程嚴禁刪除、清空或改寫 `raw_events` 與 `tag_bindings` 資料表，嚴禁執行 `docker compose down -v`，嚴禁動到 `data/postgres`、`.env` 或 DNS。
