# 球道圖（course_schema v1.1）部署與匯入方案（只寫不執行）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前連線 VPS、更換線上映像或匯入真實球場；須待本 PR 經審核工作者核准合併，並取得產品負責人明確部署授權後，方可依本步驟施作。操作 VPS 前務必先重讀 `~/shared-ai/vps.md`。

---

## 1. 變更總覽與正式資料影響對照表

本次更新**不新增資料表、不執行資料庫遷移**（沿用既有 `course_revisions` 只追加表與 `001–004` 結構）。

| 階段 | 操作內容 | 是否動到正式資料？ | 說明 |
| --- | --- | --- | --- |
| 1. 備份 | 資料庫邏輯備份、備份 `.env`、Nginx 設定、現行映像與原始檔 | **否（唯讀）** | 驗證備份非空與 `pg_restore --list`，失敗即中止 |
| 2. 預建新映像與自檢 | 解壓套件、CRLF 檢查、以獨立 `TS` 標籤建置前後端映像並 `--network none` 自檢 | **否** | 不動線上目錄、`:latest` 映像、資料庫與運作中容器 |
| 3. 更換前後端映像並啟動 | 替換目錄、切換 `:latest` 標籤並以 `--no-build` 重啟 `backend`、`frontend`，暖機 40 秒 | **否（應用層切換）** | 不動 `postgres` 容器、`data/postgres`、`.env` 與 Nginx |
| 4. 匯入揮皇 v1.1 球道圖 | 上傳版本庫外 `huihuang_course_map.json`、核對 SHA-256、先 `--check-only` 再執行 `import_courses.py`、刪除暫存檔 | **是（於 `course_revisions` 追加 1 筆新版本列）** | 不覆寫或刪除既有 `huihuang-18` v1.0 舊列與 `yangsheng-18`；內容相同重跑回 `IMPORT_UNCHANGED`；絕不改動 `raw_events` |
| 5. 上線檢查 | 檢查網頁路由、新增 2 個唯讀 API 權限（401 與 `Cache-Control: no-store`）、既有成績 API 不含 `outlines`、監聽埠與前端自檢 | **否（唯讀）** | 不寫入測試或示範資料至正式庫 |
| 6. 回滾 | 零重建還原先前映像與目錄，保留 `course_revisions` 內所有版本列與全部既有資料 | **否（不刪不改任何資料）** | 舊版（v1.0）後端讀取含 `outlines` 的 v1.1 `course_json` 可正常運作（忽略未用欄位）；嚴禁 `DROP`／`DELETE`／`TRUNCATE` |

### 預期不變項目（若施作時發現需更動，立即停止並回報）
- `/opt/apps/golf-tracker/.env`（權限維持 `600`，不讀不印內容）
- `/opt/apps/proxy/conf.d/golf.conf`（既有 `/api/v1/` 反代規則已涵蓋新增的 `/api/v1/courses/maps` 與 `/api/v1/courses/{course_id}/map`）
- DNS、TLS 憑證、信箱紀錄、對外監聽連接埠（僅 `22`、`80`、`443`）、每日 `02:30` 備份排程、`postgres` 容器與 `data/postgres`
- `yangsheng-18` 既有資料列與內容雜湊（本次僅追加 `huihuang-18` 新版）

---

## 2. 本機打包並上傳（僅含已核准之 `main` 提交，球場檔另外處理）

```sh
# 1. 以強制 LF 從已合併 main 的核准提交 <APPROVED_SHA> 打包
git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz \
  -o hole-map-release.tar.gz <APPROVED_SHA> docker-compose.yml backend frontend
scp hole-map-release.tar.gz vps:/tmp/hole-map-release.tar.gz
```

---

## 3. 階段一至三：備份、預建新映像與更換前後端容器（於 VPS 以 `nohup` 執行）

```sh
export TS=$(date +%Y%m%d-%H%M%S)
echo "${TS}" > /tmp/hole-map-deploy.ts
echo "TS=${TS}"

cat <<'EOF' > /tmp/deploy_hole_map.sh
#!/usr/bin/env bash
set -euo pipefail

TS="${TS:-$(cat /tmp/hole-map-deploy.ts)}"
echo "[hole-map] START TS=${TS} TIME=$(date -Iseconds)"
cd /opt/apps/golf-tracker

# ------------------------------------------------------------------
# ① 備份（唯讀，不動正式資料）
# ------------------------------------------------------------------
mkdir -p /opt/apps/golf-tracker/backups/pre-migration \
         /opt/apps/golf-tracker/backups/env \
         /opt/apps/golf-tracker/backups/src
chmod 700 /opt/apps/golf-tracker/backups \
          /opt/apps/golf-tracker/backups/pre-migration \
          /opt/apps/golf-tracker/backups/env

PRE_TMP="/opt/apps/golf-tracker/backups/pre-migration/.golf-pre-holemap-${TS}.dump.tmp"
PRE_OUT="/opt/apps/golf-tracker/backups/pre-migration/golf-pre-holemap-${TS}.dump"
trap 'rm -f "$PRE_TMP"' EXIT
docker compose exec -T postgres pg_dump -U postgres -d golf --format=custom --compress=9 > "$PRE_TMP"
test -s "$PRE_TMP"
chmod 600 "$PRE_TMP"
mv "$PRE_TMP" "$PRE_OUT"
docker compose exec -T postgres pg_restore --list < "$PRE_OUT" | wc -l

cp -p /opt/apps/golf-tracker/.env "/opt/apps/golf-tracker/backups/env/env-pre-holemap-${TS}.bak"
chmod 600 "/opt/apps/golf-tracker/backups/env/env-pre-holemap-${TS}.bak"
test -s "/opt/apps/golf-tracker/backups/env/env-pre-holemap-${TS}.bak"
cp -p /opt/apps/proxy/conf.d/golf.conf "/opt/apps/proxy/conf.d/golf.conf.pre-holemap-${TS}.bak"

PREV_FE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-frontend-1)
PREV_BE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-backend-1)
docker tag "$PREV_FE_ID" "golf-tracker-frontend:backup-holemap-${TS}"
docker tag "$PREV_BE_ID" "golf-tracker-backend:backup-holemap-${TS}"

tar --exclude='frontend/node_modules' --exclude='frontend/.next' --exclude='backend/.venv' --exclude='backend/__pycache__' \
  -czf "/opt/apps/golf-tracker/backups/src/app-src-pre-holemap-${TS}.tar.gz" \
  -C /opt/apps/golf-tracker compose.yml backend frontend
test -s "/opt/apps/golf-tracker/backups/src/app-src-pre-holemap-${TS}.tar.gz"
echo "[hole-map] BACKUP_DONE TS=${TS} TIME=$(date -Iseconds)"

# ------------------------------------------------------------------
# ② 解壓、CRLF 檢查、獨立標籤預建映像並自檢（不動線上）
# ------------------------------------------------------------------
rm -rf release.new
mkdir -p release.new
tar -xzf /tmp/hole-map-release.tar.gz -C release.new
test -f release.new/backend/course_schema.json
test -f release.new/backend/import_courses.py
test -f release.new/backend/scorecard_store.py
test -f release.new/frontend/components/HoleMapPanel.tsx
test -f release.new/frontend/components/ScorecardWorkspace.tsx

if grep -rnI $'\r' release.new/backend release.new/frontend release.new/docker-compose.yml; then
  echo "[hole-map] ERROR: CRLF detected (TS=${TS})" >&2
  exit 1
fi
echo "[hole-map] CRLF_CHECK=PASS"

docker build -t "golf-tracker-backend:release-${TS}" release.new/backend
docker run --rm --network none "golf-tracker-backend:release-${TS}" \
  python -c "import main, hole_assigner, scorecard_store, import_courses"
echo "[hole-map] BACKEND_IMAGE_READY tag=golf-tracker-backend:release-${TS}"

docker build -t "golf-tracker-frontend:release-${TS}" release.new/frontend
docker run --rm --network none "golf-tracker-frontend:release-${TS}" npm test
echo "[hole-map] FRONTEND_IMAGE_READY tag=golf-tracker-frontend:release-${TS}"

# ------------------------------------------------------------------
# ③ 更換前後端映像並啟動（不動 postgres 與既有資料）
# ------------------------------------------------------------------
rm -rf backend.prev frontend.prev
mv backend backend.prev
mv frontend frontend.prev
cp -p compose.yml compose.yml.prev
mv release.new/backend backend
mv release.new/frontend frontend
mv release.new/docker-compose.yml compose.yml
rm -rf release.new /tmp/hole-map-release.tar.gz
test "$(stat -c%a /opt/apps/golf-tracker/.env)" = "600"

docker compose config --quiet
docker tag "golf-tracker-backend:release-${TS}" golf-tracker-backend:latest
docker tag "golf-tracker-frontend:release-${TS}" golf-tracker-frontend:latest
docker compose up -d --no-build --no-deps backend frontend

echo "[hole-map] Waiting 40s for warmup (TS=${TS})..."
sleep 40

docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
echo "[hole-map] DEPLOY_CONTAINERS_DONE TS=${TS} TIME=$(date -Iseconds)"
EOF

chmod 700 /tmp/deploy_hole_map.sh
nohup env TS="${TS}" bash /tmp/deploy_hole_map.sh > "/tmp/deploy-holemap-${TS}.log" 2>&1 < /dev/null &
echo "PID=$! LOG=/tmp/deploy-holemap-${TS}.log"
```

---

## 4. 階段四：匯入揮皇 v1.1 球道圖（★ 追加寫入 `course_revisions`）

> 僅在階段三容器就緒且 `python main.py` 通過後執行。嚴格核對上傳前後 SHA-256、先 `--check-only` 再正式匯入；全程不得印出任何座標。

```sh
# 4.1 本機上傳（版本庫外檔案）
scp "E:/gitHub/GOLF/huihuang_course_map.json" vps:/tmp/huihuang_course_map.json

# 4.2 於 VPS 核對 SHA-256（須與本機轉換檔一致）並先 --check-only
cd /opt/apps/golf-tracker
sha256sum /tmp/huihuang_course_map.json
docker cp /tmp/huihuang_course_map.json golf-tracker-backend-1:/tmp/course_import.json
docker compose exec -T -u 0 backend chmod 644 /tmp/course_import.json
docker compose exec -T backend python import_courses.py --check-only /tmp/course_import.json
# 預期輸出：CHECK_OK course_id=huihuang-18 holes=18 par_total=72 confidence=medium outlines=318

# 4.3 驗證通過後正式匯入（★ 追加 1 筆新版本列；再跑一次應回 IMPORT_UNCHANGED）
docker compose exec -T backend python import_courses.py /tmp/course_import.json

# 4.4 以 root 身分刪除容器內暫存檔並確認已刪除；刪除主機 /tmp 暫存檔並確認已刪除
docker compose exec -T -u 0 backend rm -f /tmp/course_import.json
docker compose exec -T backend test ! -e /tmp/course_import.json
rm -f /tmp/huihuang_course_map.json
test ! -e /tmp/huihuang_course_map.json

# 4.5 只讀核對 course_revisions（不印出座標；確認揚昇未變、揮皇新增一版含 318 個外框）
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -c \
  "SELECT id, course_id, name, hole_count, confidence, is_active,
          COALESCE(jsonb_array_length(course_json->'outlines'), 0) AS outline_count,
          created_at
   FROM course_revisions ORDER BY id ASC;"
```

---

## 5. 階段五：上線檢查清單（唯讀，不寫入測試資料）

| 檢查項目 | 預期結果 |
| --- | --- |
| `GET https://golf.fatelie.com/`、`/clubs`、`/events`、`/map`、`/scorecard`、`/scorecard?demo=1`、`/sw.js` | 皆回 `200` |
| `GET https://golf.fatelie.com/health`、`/docs`、`/redoc`、`/openapi.json` | 皆回 `404` |
| `GET https://golf.fatelie.com/api/v1/courses/maps` 與 `/api/v1/courses/huihuang-18/map`（無 Cookie、假 `X-API-Key`、假 `Bearer`） | 皆回 `401` 且含 `Cache-Control: no-store` |
| 既有成績 API `GET /api/v1/rounds` 與 `/api/v1/rounds/e1`（無 Cookie／假硬體金鑰） | 皆回 `401` 且含 `Cache-Control: no-store` |
| `ss -tln` | 對外監聽僅 `22`、`80`、`443`；無 `3000`、`8000`、`5432` |
| `docker compose exec -T frontend npm test` | 0 failed（含 SW 不快取 `/api/v1/courses/maps` 與 `/api/v1/courses/*/map`） |
| 不變項核對 | `postgres` 與 `proxy-nginx-1` 未重啟、`.env`（600）與 `golf.conf` 雜湊未變、`raw_events`／`tag_bindings`／`event_adjustments` 筆數未變、`yangsheng-18` 未變 |
| 手機實機驗收（由產品負責人登入操作） | 成績頁球局清單點「看球場圖」僅見揮皇且可翻 1–18 洞；單洞頁可疊顯桿次與球道圖；無圖球場（揚昇）照舊顯示示意圖 |

---

## 6. 階段六：回滾方案（絕不刪除、清空或修改任何既有資料）

> **紅線與相容性保證**：回滾全程**嚴禁**對 `course_revisions` 或任何資料表執行 `DELETE`、`TRUNCATE`、`DROP TABLE` 或 `docker compose down -v`。舊版後端（第 5 步 `2f53f4e`）的 `parse_course_geometry` 與 `build_loaded_course` 會安全忽略 `course_json` 內的 `outlines` 欄位，直接保留資料庫內所有版本列即可安全退回。

### 情況 A：目錄尚未替換前失敗（階段 ① 或 ②）
線上目錄與運作中容器未變，僅清理本次暫存檔與預建映像：

```sh
TS="$(cat /tmp/hole-map-deploy.ts)"
rm -rf /opt/apps/golf-tracker/release.new /tmp/hole-map-release.tar.gz /tmp/huihuang_course_map.json
docker image rm -f "golf-tracker-backend:release-${TS}" "golf-tracker-frontend:release-${TS}" || true
```

### 情況 B：目錄已替換、匯入後或上線檢查失敗（零重建回滾，保留全部資料）

```sh
TS="$(cat /tmp/hole-map-deploy.ts)"

cat <<'EOF' > /tmp/rollback_hole_map.sh
#!/usr/bin/env bash
set -euo pipefail

TS="${TS:-$(cat /tmp/hole-map-deploy.ts)}"
echo "[rollback-holemap] START TS=${TS} TIME=$(date -Iseconds)"
cd /opt/apps/golf-tracker

# 1. 零重建還原前後端映像（不動 postgres、不刪任何資料表或 course_revisions 列）
docker tag "golf-tracker-frontend:backup-holemap-${TS}" golf-tracker-frontend:latest
docker tag "golf-tracker-backend:backup-holemap-${TS}" golf-tracker-backend:latest
cp -p compose.yml.prev compose.yml
docker compose up -d --no-build --no-deps --force-recreate backend frontend

# 2. 還原原始檔目錄
rm -rf "backend.failed-${TS}" "frontend.failed-${TS}"
mv backend "backend.failed-${TS}"
mv backend.prev backend
mv frontend "frontend.failed-${TS}"
mv frontend.prev frontend

echo "[rollback-holemap] Waiting 40s for warmup (TS=${TS})..."
sleep 40
docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
echo "[rollback-holemap] DONE TS=${TS} TIME=$(date -Iseconds)"
EOF

chmod 700 /tmp/rollback_hole_map.sh
nohup env TS="${TS}" bash /tmp/rollback_hole_map.sh > "/tmp/rollback-holemap-${TS}.log" 2>&1 < /dev/null &
echo "PID=$! LOG=/tmp/rollback-holemap-${TS}.log"
```
