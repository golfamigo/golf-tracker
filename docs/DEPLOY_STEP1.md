# 第 1 步前端對外部署方案（只寫不執行，待審核核准後另行施作）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前部署、開放對外網址、執行資料庫遷移或更動 DNS；僅供審核工作者技術審核與後續核准後依步驟施作。

## 1. 部署目標與安全邊界

- **主網址**：`https://golf.fatelie.com`（對外僅提供前端 `golf-ui:3000`）。
- **轉址網域**：`https://fatelie.com` 與 `https://www.fatelie.com`（以及三者的 HTTP 80 請求）一律 `301` 永久轉址到 `https://golf.fatelie.com`（保留原始路徑與查詢參數 `$request_uri`）。
- **HTTPS 憑證**：`golf.fatelie.com`、`fatelie.com`、`www.fatelie.com` 三者皆具備有效 HTTPS 憑證（Android Chrome 的 Web NFC 必須在 HTTPS 安全環境下運作）。
- **後端與資料庫完全不對外**：
  - Nginx 不設定任何代理到 `golf-api:8000` 的 location（也不開放 `/api`、`/health` 給外網）。
  - `golf-tracker-backend-1`、`golf-tracker-frontend-1`、`golf-tracker-postgres-1` 三個容器維持不發佈任何主機 port；`postgres` 僅連內部網路 `golf-tracker_database`。
- **嚴格遵守 `C:/Users/88698/shared-ai/vps.md` 規範與 VPS 現況**：
  - 目標主機：`ssh vps`（IP `43.156.74.156`，騰訊雲 Lighthouse，雲端防火牆於 2026-10-21 已確認放行 TCP 22 / 80 / 443）。
  - 既有應用專案位於 `/opt/apps/golf-tracker/compose.yml`（共用外部 Docker 網路 `web`，前端別名 `golf-ui:3000`）。**實測確認 `/opt/apps/golf-tracker` 不是 Git 儲存庫**，原始碼係以 tar 打包上傳部署，且同目錄含 `.env`（權限 600）與 `data/postgres/`。
  - Nginx 與憑證流程以獨立 Docker Compose 專案放於 `/opt/apps/proxy/`，擁有者為 `ubuntu`，掛載共用外部網路 `web`。
  - 所有容器均設定 `restart: unless-stopped` 與 log 上限（`json-file`、`max-size: "10m"`、`max-file: "3"`）。

---

## 2. 部署前 DNS 唯讀核對與 Titan 信箱保護

### 2.1 DNS 現況與紅線

- **現況確認（無需修改 DNS）**：`golf.fatelie.com` 與 `fatelie.com` 的 `A` 紀錄皆已指向 VPS（`43.156.74.156`），`www.fatelie.com` 為指向 `fatelie.com` 的 `CNAME` 紀錄。
- **嚴禁更動 DNS 與 Titan 信箱保護紅線**：
  - 本次部署**不更動任何 DNS 紀錄**，尤其嚴禁修改、刪除或覆寫 `fatelie.com` 的 `MX` 與 `TXT` 紀錄（包含 Titan Mail 收發信主機、SPF、DKIM、DMARC 與網域驗證 TXT）。

### 2.2 部署前唯讀查詢指令

實際施作前先執行唯讀查詢，確認解析結果無意外變動且無指向他處的 `AAAA` 紀錄（避免 Let's Encrypt HTTP-01 優先連至錯誤 IPv6 位址）：

```sh
# 1. 唯讀確認三個網域皆解析至 43.156.74.156，且無異常 AAAA 紀錄
dig +short A golf.fatelie.com fatelie.com www.fatelie.com
dig +short CNAME www.fatelie.com
dig +short AAAA golf.fatelie.com fatelie.com www.fatelie.com

# 2. 留存 Titan 信箱的 MX 與 TXT 快照，部署後複核完全未異動
dig +short MX fatelie.com
dig +short TXT fatelie.com
```

---

## 3. `/opt/apps/proxy/` 目錄與 Docker Compose 規劃

```text
/opt/apps/proxy/
├── compose.yml
├── conf.d/
│   └── golf.conf            # 兩階段：先 HTTP-only 首簽，再切換為完整 HTTPS 設定
└── data/
    └── certbot/
        ├── www/             # ACME HTTP-01 驗證靜態檔（/.well-known/acme-challenge/）
        └── conf/            # Let's Encrypt 憑證與續期設定（權限保護，不進 git）
```

### 3.1 `/opt/apps/proxy/compose.yml` 範本

```yaml
name: proxy

x-defaults: &defaults
  restart: unless-stopped
  logging:
    driver: json-file
    options:
      max-size: "10m"
      max-file: "3"

services:
  nginx:
    <<: *defaults
    image: nginx:alpine
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./conf.d:/etc/nginx/conf.d:ro
      - ./data/certbot/www:/var/www/certbot:ro
      - ./data/certbot/conf:/etc/letsencrypt:ro
    networks:
      - web

  certbot:
    image: certbot/certbot:latest
    profiles: ["certbot"]
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    volumes:
      - ./data/certbot/www:/var/www/certbot
      - ./data/certbot/conf:/etc/letsencrypt

networks:
  web:
    external: true
```

說明：
- `certbot` 使用 `profiles: ["certbot"]`，平常不常駐占用記憶體，僅於首簽與排程續期時以 `docker compose run --rm certbot ...` 啟動，結束即釋放。
- `nginx` 僅開放 `80` 與 `443`，並掛載既有外部網路 `web` 以存取 `golf-ui:3000`。

### 3.2 階段一：首簽用 HTTP-only 設定（`conf.d/golf.conf` 暫時版）

在還沒取得憑證前，Nginx 無法載入尚未存在的 `fullchain.pem`，因此先用 HTTP-only 設定啟動 80 port 供 ACME HTTP-01 驗證：

```nginx
server {
    listen 80 default_server;
    server_name _;
    return 444;
}

server {
    listen 80;
    server_name golf.fatelie.com fatelie.com www.fatelie.com;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
    }

    location / {
        return 301 https://golf.fatelie.com$request_uri;
    }
}
```

### 3.3 階段二：完整 HTTPS 設定（首簽完成後切換之 `conf.d/golf.conf`）

```nginx
server {
    listen 80 default_server;
    server_name _;
    return 444;
}

server {
    listen 80;
    server_name golf.fatelie.com fatelie.com www.fatelie.com;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
    }

    location / {
        return 301 https://golf.fatelie.com$request_uri;
    }
}

server {
    listen 443 ssl default_server;
    http2 on;
    server_name _;
    ssl_certificate /etc/letsencrypt/live/golf.fatelie.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/golf.fatelie.com/privkey.pem;
    return 444;
}

# fatelie.com 與 www.fatelie.com：具備有效 HTTPS 憑證，一律 301 轉址到主網址
server {
    listen 443 ssl;
    http2 on;
    server_name fatelie.com www.fatelie.com;

    ssl_certificate /etc/letsencrypt/live/golf.fatelie.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/golf.fatelie.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 10m;

    return 301 https://golf.fatelie.com$request_uri;
}

# 主網址 golf.fatelie.com：僅反代前端 golf-ui:3000，後端與資料庫完全不對外
server {
    listen 443 ssl;
    http2 on;
    server_name golf.fatelie.com;

    ssl_certificate /etc/letsencrypt/live/golf.fatelie.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/golf.fatelie.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 10m;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;

    # 使用 Docker 內建 DNS 動態解析容器別名，避免前端容器重建後快取舊 IP 造成 502
    resolver 127.0.0.11 valid=30s ipv6=off;
    set $golf_ui_upstream http://golf-ui:3000;

    location / {
        proxy_pass $golf_ui_upstream;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}
```

設計備註：
- 明確不代理 `golf-api:8000`；任何對 `https://golf.fatelie.com/api/...` 或 `/health` 的外網請求皆落到前端 Next.js 回傳 404，不觸及後端容器。
- 初期暫不加上長效 `Strict-Transport-Security`（HSTS）標頭，待三網域憑證與轉址穩定運作後再評估開啟，降低初期排查風險。

---

## 4. 施作步驟（核准後才執行，符合非 Git 目錄與 tar 上傳現況）

> **全程紅線**：所有更新與復原操作**絕不動到 `/opt/apps/golf-tracker/.env`、`/opt/apps/golf-tracker/data/`（含 `data/postgres/`）、`backend/` 與資料庫容器**。

### 4.1 前置檢查（唯讀）
1. 依第 2.2 節唯讀確認三個網域解析至 `43.156.74.156`、無異常 `AAAA`，並留存 `fatelie.com` 的 `MX`/`TXT` 快照。
2. 檢查 VPS 現況：`ssh vps "docker ps && ss -tlnp"`，確認 `80`/`443` 未被占用、`golf-tracker-frontend-1` 在 `web` 網路內健康。
3. 確認 `vps.md` 待辦事項（如 `/var/run/reboot-required`）是否需要先排定重開機窗口。

### 4.2 更新前強制備份（保留目前可用的前端映像與原始檔）
在 VPS 上執行，**確保回滾時可直接切回既有映像而不依賴重新建置**：

```sh
cd /opt/apps/golf-tracker
TS=$(date +%Y%m%d-%H%M%S)

# 1. 保留目前運行中的前端映像（雙標籤：時間戳記備份 + 固定回滾指標）
PREV_IMAGE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-frontend-1)
CURR_IMAGE_NAME=$(docker inspect --format='{{.Config.Image}}' golf-tracker-frontend-1)
echo "PREV_IMAGE_ID=${PREV_IMAGE_ID} CURR_IMAGE_NAME=${CURR_IMAGE_NAME}"
docker tag "$PREV_IMAGE_ID" "golf-tracker-frontend:backup-${TS}"
docker tag "$PREV_IMAGE_ID" "golf-tracker-frontend:rollback-prev"
docker image ls golf-tracker-frontend

# 2. 打包備份目前的 frontend/ 原始檔（排除 node_modules 與 .next，絕不納入 .env 或 data/）
mkdir -p /opt/apps/golf-tracker/backups
tar --exclude='frontend/node_modules' --exclude='frontend/.next' \
  -czf "/opt/apps/golf-tracker/backups/frontend-src-${TS}.tar.gz" \
  -C /opt/apps/golf-tracker frontend
ls -lh "/opt/apps/golf-tracker/backups/frontend-src-${TS}.tar.gz"
```

### 4.3 以 tar 上傳新版 `frontend/` 並僅更新前端容器
1. **在本機**從已合併 `main` 的乾淨提交打包 `frontend/`（僅含 Git 已追蹤檔案，不含本機 `node_modules`、`.next` 或私密檔）：
   ```sh
   git archive --format=tar.gz -o frontend-step1.tar.gz origin/main frontend
   scp frontend-step1.tar.gz vps:/tmp/frontend-step1.tar.gz
   ```
2. **在 VPS** 解壓至暫存目錄核對後替換 `frontend/`，保留舊目錄 `frontend.prev`（絕不碰 `.env`、`data/`、`backend/`、`compose.yml`）：
   ```sh
   cd /opt/apps/golf-tracker
   rm -rf frontend.new
   mkdir -p frontend.new
   tar -xzf /tmp/frontend-step1.tar.gz --strip-components=1 -C frontend.new
   test -f frontend.new/package.json && test -f frontend.new/Dockerfile
   rm -rf frontend.prev
   mv frontend frontend.prev
   mv frontend.new frontend
   rm -f /tmp/frontend-step1.tar.gz
   ```
3. **僅重建並重啟前端容器**（完全不動 `backend` 與 `postgres`）：
   ```sh
   cd /opt/apps/golf-tracker
   docker compose build frontend
   docker compose up -d --no-deps frontend
   docker compose exec -T frontend npm test
   ```
   > 註：前端容器內僅含 `frontend/` 目錄，執行 `docker compose exec -T frontend npm test` 時，所有前端與第 1 步邏輯測試皆須通過（0 failed），而需跨目錄讀取 `../shared/event_schema.json` 的單獨合約比對項目會明確標記 `# SKIP` 說明原因（完整合約比對已於儲存庫環境執行）。

### 4.4 建立 `/opt/apps/proxy/` 並取得三網域憑證
1. 建立 `/opt/apps/proxy/` 目錄、`compose.yml`（第 3.1 節）與階段一 HTTP-only `conf.d/golf.conf`（第 3.2 節）。
2. 啟動 Nginx：`docker compose -f /opt/apps/proxy/compose.yml up -d nginx`。
3. 申請涵蓋三網域之單張 SAN 憑證（`--cert-name golf.fatelie.com`）：
   ```sh
   docker compose -f /opt/apps/proxy/compose.yml run --rm certbot certonly \
     --webroot -w /var/www/certbot \
     --cert-name golf.fatelie.com \
     -d golf.fatelie.com \
     -d fatelie.com \
     -d www.fatelie.com \
     --email <維運通知信箱> \
     --agree-tos --no-eff-email
   ```

### 4.5 切換為完整 HTTPS 設定並設定憑證自動續期
1. 備份階段一設定後替換 `conf.d/golf.conf` 為第 3.3 節完整設定：
   ```sh
   cp /opt/apps/proxy/conf.d/golf.conf /opt/apps/proxy/conf.d/golf.conf.bak
   # 寫入完整 HTTPS 設定後檢查語法並平滑重載
   docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -t
   docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -s reload
   ```
2. 演練並設定憑證自動續期：
   - 演練：`docker compose -f /opt/apps/proxy/compose.yml run --rm certbot renew --dry-run`
   - 在 VPS `ubuntu` 使用者 crontab 設定每日兩次檢查（避開整點），檢查完畢後平滑重載 Nginx：
     ```cron
     17 3,15 * * * docker compose -f /opt/apps/proxy/compose.yml run --rm certbot renew --quiet && docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -s reload
     ```
3. 部署完成後依 `C:/Users/88698/shared-ai/vps.md` 同步章法更新該檔的「現況」、「專案清單」與「變更紀錄」（絕不寫入憑證、金鑰或 `.env` 值）。

---

## 5. 部署後驗證清單

| 驗證項目 | 指令 / 檢查方式 | 預期結果 |
| --- | --- | --- |
| 主網址 HTTP → HTTPS | `curl -sI http://golf.fatelie.com/` | `301` → `https://golf.fatelie.com/` |
| 根網域 HTTP → 主網址 | `curl -sI http://fatelie.com/` | `301` → `https://golf.fatelie.com/` |
| www HTTP → 主網址 | `curl -sI http://www.fatelie.com/` | `301` → `https://golf.fatelie.com/` |
| 根網域 HTTPS 憑證與轉址 | `curl -sI https://fatelie.com/` | TLS 憑證有效，`301` → `https://golf.fatelie.com/` |
| www HTTPS 憑證與轉址 | `curl -sI https://www.fatelie.com/` | TLS 憑證有效，`301` → `https://golf.fatelie.com/` |
| 主網址 HTTPS 頁面 | `curl -sI https://golf.fatelie.com/` | TLS 憑證有效，`200 OK` |
| 憑證 SAN 涵蓋三網域 | `openssl s_client -connect golf.fatelie.com:443 -servername golf.fatelie.com` 檢視 SAN | 包含 `golf.fatelie.com`、`fatelie.com`、`www.fatelie.com` |
| 後端不對外 | `curl -sI https://golf.fatelie.com/health`、`https://golf.fatelie.com/api/v1/events` | 皆回傳前端 404，不回傳後端 JSON |
| 主機開放 port | `ssh vps "ss -tlnp"` | 對外監聽僅 22、80、443；無 3000、8000、5432 |
| 前端容器內測試 | `docker compose -f /opt/apps/golf-tracker/compose.yml exec -T frontend npm test` | 0 failed（合約比對明確標記 SKIP） |
| 續期演練 | `docker compose -f /opt/apps/proxy/compose.yml run --rm certbot renew --dry-run` | 成功通過 |
| Titan 信箱保護 | `dig +short MX fatelie.com` 與 `dig +short TXT fatelie.com` | 與部署前快照完全一致 |
| 跨模組健康腳本 | 本機執行 `scripts/check_env.sh` | VPS 內網 `golf-api:8000/health`、`golf-ui:3000/` 皆通過 |

---

## 6. 復原與回滾方式（零重建、不動 `.env` / `data/` / 資料庫）

1. **緊急關閉對外入口（最快速，完全不影響應用與資料）**：
   - 執行 `docker compose -f /opt/apps/proxy/compose.yml down`。
   - 立即關閉 VPS 80/443 對外連線，回復至僅開放 SSH 22 的部署前狀態；`/opt/apps/golf-tracker/` 所有容器與 `data/postgres` 完全不受影響。
2. **前端容器立即回滾（不依賴重新建置、不依賴外部網路）**：
   - 使用第 4.2 節事先保留的本機映像 `golf-tracker-frontend:rollback-prev` 直接切回，**禁止重新執行 `docker compose build`**：
     ```sh
     cd /opt/apps/golf-tracker
     CURR_IMAGE_NAME=$(docker inspect --format='{{.Config.Image}}' golf-tracker-frontend-1)
     docker tag golf-tracker-frontend:rollback-prev "$CURR_IMAGE_NAME"
     docker compose up -d --no-build --no-deps --force-recreate frontend
     docker compose exec -T frontend npm test
     ```
   - 同步還原 `frontend/` 原始檔，使磁碟檔案與運行中映像保持一致（同樣不觸碰 `.env`、`data/`、`backend/`、`compose.yml`）：
     ```sh
     cd /opt/apps/golf-tracker
     # 若 frontend.prev 仍存在：
     rm -rf frontend.failed
     mv frontend frontend.failed
     mv frontend.prev frontend
     # 或自備份檔還原：
     # tar -xzf /opt/apps/golf-tracker/backups/frontend-src-<TS>.tar.gz -C /opt/apps/golf-tracker
     ```
3. **Nginx 設定檔回滾**：
   - 若修改 `conf.d/golf.conf` 發生異常，還原備份 `cp /opt/apps/proxy/conf.d/golf.conf.bak /opt/apps/proxy/conf.d/golf.conf`，確認 `nginx -t` 通過後執行 `nginx -s reload`。
4. **不可逾越的資料保護紅線**：
   - 回滾全程**嚴禁**修改、覆蓋或刪除 `/opt/apps/golf-tracker/.env`、`/opt/apps/golf-tracker/data/postgres/`，**嚴禁**執行 `docker compose down -v` 或對資料庫執行任何遷移／重置。
   - 保留 `/opt/apps/proxy/data/certbot/conf`，避免反覆重簽觸發 Let's Encrypt 速率限制。
