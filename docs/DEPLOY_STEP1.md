# 第 1 步前端對外部署方案（只寫不執行，待審核核准後另行施作）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前部署、開放對外網址、執行資料庫遷移或更動 DNS；僅供審核工作者技術審核與後續核准後依步驟施作。

## 1. 部署目標與安全邊界

- **主網址**：`https://golf.fatelie.com`（對外僅提供前端 `golf-ui:3000`）。
- **轉址網域**：`https://fatelie.com` 與 `https://www.fatelie.com`（以及三者的 HTTP 80 請求）一律 `301` 永久轉址到 `https://golf.fatelie.com`（保留原始路徑與查詢參數 `$request_uri`）。
- **HTTPS 憑證**：`golf.fatelie.com`、`fatelie.com`、`www.fatelie.com` 三者皆具備有效 HTTPS 憑證（Android Chrome 的 Web NFC 必須在 HTTPS 安全環境下運作）。
- **後端與資料庫完全不對外**：
  - Nginx 不設定任何代理到 `golf-api:8000` 的 location（也不開放 `/api`、`/health` 給外網）。
  - `golf-tracker-backend-1`、`golf-tracker-frontend-1`、`golf-tracker-postgres-1` 三個容器維持不發佈任何主機 port；`postgres` 僅連內部網路 `golf-tracker_database`。
- **嚴格遵守 `C:/Users/88698/shared-ai/vps.md` 規範**：
  - 目標主機：`ssh vps`（IP `43.156.74.156`，騰訊雲 Lighthouse，雲端防火牆於 2026-10-21 已確認放行 TCP 22 / 80 / 443）。
  - 既有應用專案位於 `/opt/apps/golf-tracker/compose.yml`（共用外部 Docker 網路 `web`，前端別名 `golf-ui:3000`）。
  - Nginx 與憑證流程以獨立 Docker Compose 專案放於 `/opt/apps/proxy/`，擁有者為 `ubuntu`，掛載共用外部網路 `web`。
  - 所有容器均設定 `restart: unless-stopped` 與 log 上限（`json-file`、`max-size: "10m"`、`max-file: "3"`）。

---

## 2. 部署前 DNS 查詢與 Titan 信箱保護（必做）

### 2.1 DNS 分工與紅線

- `golf.fatelie.com`：已指向 VPS（`43.156.74.156`），部署前仍需再查一次確認。
- `fatelie.com` 與 `www.fatelie.com`：由**產品負責人**修改 DNS 紀錄指向 `43.156.74.156`：
  - `fatelie.com`（apex 根網域）：設定 `A` 紀錄指向 `43.156.74.156`（**不可用 CNAME**，避免與 MX / TXT 紀錄衝突）。
  - `www.fatelie.com`：設定 `A` 紀錄指向 `43.156.74.156`（或 CNAME 指向 `golf.fatelie.com`）。
- **Titan 信箱保護紅線**：
  - **嚴禁修改、刪除或覆寫 `fatelie.com` 的任何 `MX` 與 `TXT` 紀錄**（包含 Titan Mail 收發信主機、SPF、DKIM、DMARC 與網域驗證 TXT）。
  - 若存在指向舊主機的 `AAAA`（IPv6）紀錄，需先由產品負責人確認是否移除，避免 Let's Encrypt HTTP-01 驗證優先連線至錯誤的 IPv6 位址而簽發失敗。

### 2.2 部署前唯讀查詢指令

實際部署前先從本機或 VPS 執行唯讀查詢，全部符合後才進下一個階段：

```sh
# 1. 確認三個網域的 A 紀錄都已指向 43.156.74.156，且無指向他處的 AAAA 紀錄
dig +short A golf.fatelie.com fatelie.com www.fatelie.com
dig +short AAAA golf.fatelie.com fatelie.com www.fatelie.com

# 2. 留存並確認 Titan 信箱的 MX 與 TXT 紀錄完整無異動
dig +short MX fatelie.com
dig +short TXT fatelie.com
```

> 若部署當下只有 `golf.fatelie.com` 的 DNS 已就緒，而 `fatelie.com` / `www.fatelie.com` 尚未生效：不得強行申請包含未生效網域的 SAN 憑證（會失敗並消耗 Let's Encrypt 驗證配額）。應先等三者 DNS 皆查詢通過，或經產品負責人確認改採分兩階段簽發（先簽 `golf.fatelie.com`，待根網域 DNS 生效後再以 `--expand` 補上 `fatelie.com` 與 `www.fatelie.com`）。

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

## 4. 施作步驟（核准後才執行）

1. **前置檢查（唯讀）**：
   - 依第 2.2 節確認三個網域 A 紀錄皆指向 `43.156.74.156`、無錯誤 AAAA 紀錄，並記錄 `fatelie.com` 的 MX/TXT 快照。
   - 檢查 VPS 現況：`ssh vps "docker ps && ss -tlnp"`，確認 `80`/`443` 未被占用、`golf-tracker-frontend-1` 在 `web` 網路內健康。
   - 確認 `vps.md` 待辦事項（如 `/var/run/reboot-required`）是否需要先排定重開機窗口。
2. **更新前端容器（不動後端與資料庫）**：
   - 在 `/opt/apps/golf-tracker/` 記錄目前版本（供回滾用）：`git rev-parse HEAD`。
   - 更新至已合併 `main` 的第 1 步版本後，只重建與重啟前端：`docker compose build frontend` → `docker compose up -d --no-deps frontend`。
   - 驗證前端測試：`docker compose exec -T frontend npm test`。
3. **建立 `/opt/apps/proxy/` 並取得三網域憑證**：
   - 建立目錄與 `compose.yml`、階段一 HTTP-only `conf.d/golf.conf`。
   - 啟動 Nginx：`docker compose -f /opt/apps/proxy/compose.yml up -d nginx`。
   - 申請涵蓋三網域之單張 SAN 憑證（`--cert-name golf.fatelie.com`）：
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
4. **切換為完整 HTTPS 設定並重載**：
   - 備份原檔後替換 `conf.d/golf.conf` 為第 3.3 節完整設定。
   - 檢查語法：`docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -t`。
   - 語法通過後重載：`docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -s reload`。
5. **設定憑證自動續期**：
   - 先演練續期：`docker compose -f /opt/apps/proxy/compose.yml run --rm certbot renew --dry-run`。
   - 在 VPS `ubuntu` 使用者 crontab 設定每日兩次續期檢查（避開整點），僅在憑證更新或檢查完畢後平滑重載 Nginx：
     ```cron
     17 3,15 * * * docker compose -f /opt/apps/proxy/compose.yml run --rm certbot renew --quiet && docker compose -f /opt/apps/proxy/compose.yml exec -T nginx nginx -s reload
     ```
6. **同步文件**：
   - 部署完成後依 `C:/Users/88698/shared-ai/vps.md` 同步章法，更新該檔的「現況」、「專案清單」與「變更紀錄」（絕不寫入憑證、金鑰或 `.env` 值）。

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
| 續期演練 | `certbot renew --dry-run` | 成功通過 |
| Titan 信箱保護 | `dig +short MX fatelie.com` 與 `dig +short TXT fatelie.com` | 與部署前快照完全一致 |
| 跨模組健康腳本 | 本機執行 `scripts/check_env.sh` | VPS 內網 `golf-api:8000/health`、`golf-ui:3000/` 皆通過 |

---

## 6. 復原與回滾方式

1. **緊急關閉對外入口（最快速，不影響任何資料）**：
   - 執行 `docker compose -f /opt/apps/proxy/compose.yml down`。
   - 立即關閉 VPS 80/443 對外連線，回復至僅開放 SSH 22 的部署前狀態；`/opt/apps/golf-tracker/` 容器與 `data/postgres` 完全不受影響。
2. **Nginx 設定檔回滾**：
   - 每次修改 `conf.d/golf.conf` 前保留備份（如 `golf.conf.bak`）；若異常即還原備份並執行 `nginx -t` 與 `nginx -s reload`。
3. **前端版本回滾**：
   - 於 `/opt/apps/golf-tracker/` 切回部署前記錄的穩定 commit，只重建前端：`docker compose build frontend` → `docker compose up -d --no-deps frontend`。
   - **禁止**對 `postgres` 執行 `down -v` 或刪除 `/opt/apps/golf-tracker/data/postgres`。
4. **憑證目錄保護**：
   - 回滾時保留 `/opt/apps/proxy/data/certbot/conf`，避免反覆重簽觸發 Let's Encrypt 速率限制。
