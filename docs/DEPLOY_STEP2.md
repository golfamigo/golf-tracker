# 第 2 步前後端與資料庫對外部署方案（只寫不執行，待關卡 B 合併且產品負責人另行同意後施作）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前連線或變更 VPS、套用資料庫遷移、開放 API 路由或修改 Nginx；僅供審核工作者審查及後續取得產品負責人同意後依步驟執行。

## 1. 部署目標與安全邊界

- **對外公開範圍**：
  - `https://golf.fatelie.com/` 與 `/events`：反向代理至前端 `golf-ui:3000`。
  - `https://golf.fatelie.com/api/v1/`：反向代理至後端 `golf-api:8000`（全路徑請求上限 `1m`，`/api/v1/auth/login` 另加 Nginx 限流）。
  - `https://fatelie.com` 與 `https://www.fatelie.com`（及 HTTP 80）：維持 `301` 轉址至 `https://golf.fatelie.com$request_uri`，不掛載 `/api/v1/`。
- **嚴格不對外**：
  - `/health`、`/docs`、`/redoc`、`/openapi.json` 不對外公開（`/docs`、`/redoc`、`/openapi.json` 已於 FastAPI 關閉；`/health` 不由 Nginx 轉發給 `golf-api`，仍由前端回 404）。
  - `postgres:5432` 維持僅連內部網路 `golf-tracker_database`，不發佈任何主機 port。
- **密碼與密鑰處理紅線**：
  - 網頁密碼由**產品負責人直接在自己的終端機以隱藏輸入設定**（於上傳新版 `backend/` 後，執行一行 `python3 /opt/apps/golf-tracker/backend/set_web_auth.py` 並輸入兩次密碼，產生**不含 `$` 符號**之冒號分隔 `scrypt` 雜湊寫入 `.env` 的 `WEB_PASSWORD_HASH`，避免 Docker Compose 讀取 `.env` 時觸發變數展開）；**AI agent 絕不得經手、顯示、傳遞或記錄明文密碼、雜湊或 `.env` 值**。
  - 網頁密碼（`WEB_PASSWORD_HASH`）與硬體金鑰（`API_KEY`）完全分開。

---

## 2. 部署前強制完整備份（須確認全部備份可用才可遷移與更新）

> `/opt/apps/golf-tracker` 不是 Git 儲存庫（實測），原始檔採 tar 上傳。更新前先保留目前可用映像、原始檔、設定與資料庫快照。

```sh
cd /opt/apps/golf-tracker
TS=$(date +%Y%m%d-%H%M%S)
mkdir -p /opt/apps/golf-tracker/backups/pre-migration /opt/apps/golf-tracker/backups/daily /opt/apps/golf-tracker/backups/env /opt/apps/golf-tracker/backups/src
chmod 700 /opt/apps/golf-tracker/backups /opt/apps/golf-tracker/backups/pre-migration /opt/apps/golf-tracker/backups/daily /opt/apps/golf-tracker/backups/env

# 1. 遷移前資料庫完整邏輯備份（獨立存放於 pre-migration/，與每日備份分離、權限 600）
PRE_TMP="/opt/apps/golf-tracker/backups/pre-migration/.golf-pre-step2-${TS}.dump.tmp"
PRE_OUT="/opt/apps/golf-tracker/backups/pre-migration/golf-pre-step2-${TS}.dump"
docker compose exec -T postgres pg_dump -U postgres -d golf --format=custom --compress=9 > "$PRE_TMP"
test -s "$PRE_TMP"
chmod 600 "$PRE_TMP"
mv "$PRE_TMP" "$PRE_OUT"
ls -lh "$PRE_OUT"

# 2. 備份 .env（維持權限 600，不顯示內容）
cp -p /opt/apps/golf-tracker/.env "/opt/apps/golf-tracker/backups/env/env-${TS}.bak"
chmod 600 "/opt/apps/golf-tracker/backups/env/env-${TS}.bak"

# 3. 備份 Nginx 設定
cp -p /opt/apps/proxy/conf.d/golf.conf "/opt/apps/proxy/conf.d/golf.conf.pre-step2-${TS}.bak"

# 4. 保留目前可用的前後端映像（零重建回滾用）
PREV_FE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-frontend-1)
PREV_BE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-backend-1)
docker tag "$PREV_FE_ID" "golf-tracker-frontend:backup-${TS}"
docker tag "$PREV_FE_ID" "golf-tracker-frontend:rollback-prev"
docker tag "$PREV_BE_ID" "golf-tracker-backend:backup-${TS}"
docker tag "$PREV_BE_ID" "golf-tracker-backend:rollback-prev"
docker run --rm --network none golf-tracker-frontend:rollback-prev npm test

# 5. 備份目前 compose.yml、backend/ 與 frontend/ 原始檔（不含 node_modules/.next/.env/data）
tar --exclude='frontend/node_modules' --exclude='frontend/.next' --exclude='backend/.venv' --exclude='backend/__pycache__' \
  -czf "/opt/apps/golf-tracker/backups/src/app-src-${TS}.tar.gz" \
  -C /opt/apps/golf-tracker compose.yml backend frontend
```

---

## 3. 上傳程式碼（先放妥新版 `backend/set_web_auth.py` 與遷移檔）

1. **在本機**從已合併 `main` 的核准提交打包 `docker-compose.yml`、`backend/`、`frontend/`（僅 Git 已追蹤檔案）：
   ```sh
   git archive --format=tar.gz -o step2-release.tar.gz origin/main docker-compose.yml backend frontend
   scp step2-release.tar.gz vps:/tmp/step2-release.tar.gz
   ```
2. **在 VPS** 解壓至暫存目錄核對後替換 `backend/`、`frontend/` 與 `compose.yml`（保留 `.prev`，**絕不碰 `.env` 與 `data/postgres`**）：
   ```sh
   cd /opt/apps/golf-tracker
   rm -rf release.new
   mkdir -p release.new
   tar -xzf /tmp/step2-release.tar.gz -C release.new
   test -f release.new/backend/set_web_auth.py
   test -f release.new/backend/migrations/001_raw_events.sql
   test -f release.new/frontend/public/sw.js
   rm -rf backend.prev frontend.prev
   mv backend backend.prev
   mv frontend frontend.prev
   cp -p compose.yml compose.yml.prev
   mv release.new/backend backend
   mv release.new/frontend frontend
   mv release.new/docker-compose.yml compose.yml
   rm -rf release.new /tmp/step2-release.tar.gz
   ```

---

## 4. 網頁密碼設定（由產品負責人於自己終端機一行完成）、遷移與啟動容器

1. **由產品負責人親自透過 `ssh vps` 在自己終端機執行這一行**（agent 不參與輸入或檢視輸出）：
   ```sh
   # 產品負責人於自己終端機執行（輸入兩次密碼，畫面不顯示）
   python3 /opt/apps/golf-tracker/backend/set_web_auth.py
   ```
   - 腳本特性：
     - 隱藏輸入密碼兩次；若空白、兩次不一致或雜湊失敗，會印出錯誤並**完全不動 `.env`**。
     - 產出的 `WEB_PASSWORD_HASH` 以冒號分隔（`scrypt:16384:8:1:<salt>:<hash>`），**完全不含 `$`**，不會被 Docker Compose 當成環境變數展開。
     - 若 `.env` 尚未設定 `SESSION_SECRET` 或 `ALLOWED_ORIGIN`，自動補齊（`SESSION_SECRET` 僅在缺少時產生，已存在則保留不覆寫）；若未來要更換網頁密碼，重跑同一行指令即可原地替換 `WEB_PASSWORD_HASH` 而不重複寫入，全程維持 `.env` 權限 `600` 且絕不印出密碼、雜湊或密鑰。
   - 確認 `API_KEY` 與 `WEB_PASSWORD_HASH` 分開存在且 `.env` 權限仍為 `600`（不列印檔案內容）。
2. **套用編號 SQL 遷移 `001_raw_events.sql`**（以 `postgres` 管理帳號執行，不動既有資料；自動確認 `golf_app` 對 `raw_events` 僅有 `SELECT, INSERT` 並啟用 `UPDATE/DELETE/TRUNCATE` 阻擋觸發器）：
   ```sh
   cd /opt/apps/golf-tracker
   docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf \
     < /opt/apps/golf-tracker/backend/migrations/001_raw_events.sql
   ```
3. **僅重建並重啟 `backend` 與 `frontend`**（不動 `postgres`）：
   ```sh
   cd /opt/apps/golf-tracker
   docker compose config --quiet
   docker compose build backend frontend
   docker compose up -d --no-deps backend frontend
   docker compose exec -T backend python main.py
   docker compose exec -T frontend npm test
   ```

---

## 5. 更新 `/opt/apps/proxy/conf.d/golf.conf`（僅開放 `/api/v1/`，登入限流、上限 1 MB）

於 `/opt/apps/proxy/conf.d/golf.conf` 頂層加入限流區，並於 `golf.fatelie.com` 443 `server` 區塊新增 `/api/v1/auth/login` 與 `/api/v1/` 路由（`/health` 維持不代理，不對外）：

```nginx
# 登入限流：單一 IP 每分鐘 5 次，允許短暫突發 5 次，超限回 429
limit_req_zone $binary_remote_addr zone=golf_login_limit:10m rate=5r/m;
limit_req_status 429;
```

於 `server_name golf.fatelie.com;` 443 區塊內**保留原有的** `resolver 127.0.0.11 valid=30s ipv6=off;` 與 `set $golf_ui_upstream http://golf-ui:3000;`（**切勿重複新增 `resolver`，否則 `nginx -t` 會失敗**），**只新增** `set $golf_api_upstream` 與以下兩個 `location` 區塊（其餘 80/443 與轉址區塊維持第 1 步設定）：

```nginx
    # 原有兩行保留勿重複新增：
    #   resolver 127.0.0.11 valid=30s ipv6=off;
    #   set $golf_ui_upstream http://golf-ui:3000;
    set $golf_api_upstream http://golf-api:8000;

    location = /api/v1/auth/login {
        limit_req zone=golf_login_limit burst=5 nodelay;
        client_max_body_size 1m;
        proxy_pass $golf_api_upstream;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_no_cache 1;
        proxy_cache_bypass 1;
        proxy_read_timeout 15s;
    }

    location ^~ /api/v1/ {
        client_max_body_size 1m;
        proxy_pass $golf_api_upstream;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_no_cache 1;
        proxy_cache_bypass 1;
        proxy_read_timeout 30s;
    }
```

檢查設定並於 `nginx -t` 通過後才平滑重載；若 `nginx -t` 失敗則立即還原備份並中止：
```sh
if docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -t; then
  docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -s reload
else
  echo "nginx -t 失敗，立即還原備份設定" >&2
  cp -p "/opt/apps/proxy/conf.d/golf.conf.pre-step2-${TS}.bak" /opt/apps/proxy/conf.d/golf.conf
  docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -t
  exit 1
fi
```

---

## 6. 每日資料庫備份（保留 14 份）與暫時庫還原實測

### 6.1 建立每日備份腳本與排程
建立 `/opt/apps/golf-tracker/backup_db.sh`（權限 `700`）：
- 每日備份獨立寫入 `/opt/apps/golf-tracker/backups/daily/golf-daily-<TS>.dump`，與 `/opt/apps/golf-tracker/backups/pre-migration/` 的遷移前備份完全隔離，**絕不會誤刪遷移前備份**。
- 先寫入暫存檔並確認 `pg_dump` 成功且檔案非空（`test -s`），再設為權限 `600` 並原子更名；失敗時自動刪除殘留暫存檔且不執行舊檔清理。

```sh
#!/usr/bin/env bash
set -euo pipefail
BACKUP_DIR="/opt/apps/golf-tracker/backups/daily"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
TS=$(date +%Y%m%d-%H%M%S)
TMP="${BACKUP_DIR}/.golf-daily-${TS}.dump.tmp"
OUT="${BACKUP_DIR}/golf-daily-${TS}.dump"

cleanup() {
  rm -f "$TMP"
}
trap cleanup EXIT

docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
  pg_dump -U postgres -d golf --format=custom --compress=9 > "$TMP"

test -s "$TMP"
chmod 600 "$TMP"
mv "$TMP" "$OUT"

# 僅針對 daily/ 內的 golf-daily-*.dump 保留最新 14 份，絕不動 pre-migration/
mapfile -t DAILY_FILES < <(ls -1t "${BACKUP_DIR}"/golf-daily-*.dump 2>/dev/null || true)
if (( ${#DAILY_FILES[@]} > 14 )); then
  rm -f -- "${DAILY_FILES[@]:14}"
fi
```

於 `ubuntu` crontab 新增每日 `02:30` 排程（保留既有 certbot 續期排程）：
```cron
30 2 * * * /opt/apps/golf-tracker/backup_db.sh
```

### 6.2 實測一次還原到暫時資料庫（不動正式 `golf` 庫）
部署完成並寫入至少 1 筆測試紀錄後，執行一次每日備份並還原至暫時資料庫 `golf_restore_test` 驗證可用性，驗完立刻刪除暫時資料庫：

```sh
/opt/apps/golf-tracker/backup_db.sh
LATEST_DUMP=$(ls -1t /opt/apps/golf-tracker/backups/daily/golf-daily-*.dump | head -n 1)

docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c "DROP DATABASE IF EXISTS golf_restore_test;" \
  -c "CREATE DATABASE golf_restore_test;"

docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
  pg_restore -U postgres -d golf_restore_test --no-owner < "$LATEST_DUMP"

# 比對正式庫與還原暫時庫之 raw_events 筆數與觸發器存在
docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
  psql -U postgres -d golf_restore_test -c "SELECT COUNT(*) AS restored_count FROM raw_events;"

# 驗證完畢立即清除暫時資料庫
docker compose -f /opt/apps/golf-tracker/compose.yml exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c "DROP DATABASE golf_restore_test;"
```

---

## 7. 部署後驗證清單

| 驗證項目 | 預期結果 |
| --- | --- |
| `curl -sI https://golf.fatelie.com/health` | `404`（後端健康資訊維持不對外） |
| `curl -sI https://golf.fatelie.com/docs`、`/redoc`、`/openapi.json` | 皆回 `404`（已關閉） |
| `curl -sI https://golf.fatelie.com/api/v1/events`（未帶 Cookie） | `401` 且含 `Cache-Control: no-store` |
| `POST /api/v1/auth/login` 超過限流次數 | 回 `429` |
| `POST /api/v1/events` 超過 1 MB 請求體 | 回 `413`（Nginx 攔截） |
| `ss -tln` | 對外監聽僅 `22`、`80`、`443`；無 `3000`、`8000`、`5432` |
| `docker compose exec -T frontend npm test` | 0 failed |
| 暫時庫還原實測 | `golf_restore_test` 成功還原 `raw_events` 且已刪除暫時庫 |
| 更新 `C:/Users/88698/shared-ai/vps.md` | 補記新現況、專案清單、每日備份排程與變更紀錄（不含任何密鑰） |

---

## 8. 復原與回滾方式（只還原程式與 Nginx，嚴禁刪除 `raw_events` 資料表）

1. **還原 Nginx 設定**：
   ```sh
   cp -p /opt/apps/proxy/conf.d/golf.conf.pre-step2-<TS>.bak /opt/apps/proxy/conf.d/golf.conf
   docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -t
   docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -s reload
   ```
2. **零重建還原前後端映像**（不動 `postgres`、**絕不 `DROP TABLE raw_events` 或刪除已收到之事件**）：
   ```sh
   cd /opt/apps/golf-tracker
   docker tag golf-tracker-frontend:rollback-prev golf-tracker-frontend:latest
   docker tag golf-tracker-backend:rollback-prev golf-tracker-backend:latest
   cp -p compose.yml.prev compose.yml
   docker compose up -d --no-build --no-deps --force-recreate backend frontend
   ```
3. **還原原始檔目錄**（同步磁碟與運行映像一致，不動 `.env` 與 `data/postgres`）：
   ```sh
   cd /opt/apps/golf-tracker
   rm -rf backend.failed frontend.failed
   mv backend backend.failed && mv backend.prev backend
   mv frontend frontend.failed && mv frontend.prev frontend
   ```
4. **不可逾越之資料保護紅線**：
   - 回滾全程**嚴禁**刪除、清空或改寫 `raw_events` 資料表，**嚴禁**執行 `docker compose down -v`，**嚴禁**覆寫或刪除 `data/postgres`。
