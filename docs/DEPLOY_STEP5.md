# 第 5 步「自動分洞＋成績卡（含罰桿計分）」部署方案（關卡 C 規劃文件 — 只寫不執行）

> **狀態**：規劃文件（尚未執行）。本文件嚴禁提前連線 VPS、執行正式遷移、匯入真實球場或連正式資料庫；須待本關卡 B PR 經審核工作者核准合併，並於關卡 C **另行取得產品負責人明確同意**後，方可依本步驟施作。
>
> **前置手機驗收狀態紀錄**：
> - 第 3 步「認得球桿」手機驗收：**略過**（產品負責人於 2026-12-23 明說「先略過」，關卡 B 獲准開工；不可記為通過）。
> - 第 4 步「衛星地圖」手機驗收：**略過**（產品負責人於 2026-12-23 明說「先略過」，關卡 B 獲准開工；不可記為通過）。

---

## 1. 變更總覽與正式資料影響對照表

| 階段 | 操作內容 | 是否動到正式資料？ | 說明 |
| --- | --- | --- | --- |
| 1. 備份 | `pg_dump` 邏輯備份、備份 `.env`、Nginx 設定、現行映像與原始檔 | **否（唯讀）** | 只讀匯出與本機快照，不寫入任何資料表 |
| 2. 解壓與映像預建 | 解壓套件、CRLF 檢查、以獨立 `TS` 標籤建置前後端映像並自檢 | **否** | 完全不動線上目錄、`:latest` 映像、資料庫與運作中容器 |
| 3. 資料庫遷移（`004_scorecard.sql`） | 新增 4 張只追加表（`course_revisions`、`event_hole_overrides`、`hole_stroke_adjustments`、`suggestion_resolutions`）與各 3 個阻擋觸發器、`golf_app` 僅授 `SELECT, INSERT` | **是（結構新增，不改既有資料）** | **不動 `001–003` 與 `raw_events`、`tag_bindings`、`event_adjustments`**；採 `IF NOT EXISTS` 可冪等重跑 |
| 4. 映像更新與容器切換 | 替換目錄、切換 `:latest` 標籤並以 `--no-build` 重啟 `backend`、`frontend` | **否（應用層切換）** | 不動 `postgres` 容器與 `data/postgres`；IndexedDB 版本維持不變 |
| 5. 匯入球場資料 | 上傳版本庫外之正式球場 JSON（例如揚昇），先 `--check-only` 驗證再執行 `import_courses.py` 寫入 `course_revisions` | **是（追加寫入 `course_revisions`）** | 僅新增球場版本列，內容相同不重複寫入；不改動 `raw_events` |
| 6. 上線檢查 | 檢查網頁路由、API 權限（401／403）、`Cache-Control: no-store`、監聽埠與暫時庫還原演練 | **否（唯讀）** | 不寫入測試資料至正式表；還原演練僅用臨時庫 `golf_restore_test` 驗畢即刪 |
| 7. 回滾 | 還原先前映像與目錄，保留全部資料庫表與既有一切資料 | **否（不刪不改任何資料）** | 嚴禁 `DROP TABLE`、`TRUNCATE`、`DELETE` 或 `docker compose down -v` |

### 預期不變項目（若施作時發現需更動，必須立即停下回報並另求同意）
- `/opt/apps/golf-tracker/.env`（維持原有金鑰與權限 `600`，不新增憑證或外部圖資帳號）。
- `/opt/apps/proxy/conf.d/golf.conf`（Nginx 已將 `/` 反代至 `golf-ui:3000`、`/api/v1/` 反代至 `golf-api:8000`；新增的 `/scorecard` 與 5 個成績 API 沿用既有規則，無需修改 Nginx）。
- DNS、TLS 憑證、主機對外監聽連接埠（僅 `22`、`80`、`443`）與每日備份排程皆維持不變。
- 示範假資料僅存在前端 `frontend/lib/scorecard-demo-data.mjs`（Null Island 虛構球場），**絕不寫入正式資料庫**。

---

## 2. 本機打包並上傳（以強制 LF 換行打包，僅含已核准之 `main` 提交）

> 正式球場 JSON 檔案位於版本庫之外（絕不進入 GitHub 公開版本庫），須於確認核准後另行以 `scp` 上傳至 `/tmp/`，匯入完成後立即移除 `/tmp/` 暫存檔。

```sh
# 1. 從已合併 main 的核准提交 <APPROVED_SHA> 以強制 LF 打包程式碼
git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz \
  -o step5-release.tar.gz <APPROVED_SHA> docker-compose.yml backend frontend
scp step5-release.tar.gz vps:/tmp/step5-release.tar.gz

# 2. 另行上傳版本庫外已驗證之正式球場 JSON（不含於 git archive）
#    例如以 convert_osm_course.py 產出並通過 import_courses.py --check-only 之檔案
scp <LOCAL_OUTSIDE_REPO>/yangsheng_course.json vps:/tmp/yangsheng_course.json
```

---

## 3. 階段一至階段四：備份、映像預建、遷移 `004` 與映像更新（於 VPS 以 `nohup` 執行）

> 執行順序嚴格為：**① 備份（唯讀）→ ② 解壓／CRLF 檢查／預建獨立 TS 映像並容器自檢（不動線上）→ ③ 冪等套用 `004_scorecard.sql`（會新增 4 張新表）→ ④ 替換目錄並以 `--no-build` 啟動新容器**。

```sh
# 登入 VPS 後先固定同一個 TS（後續部署、匯入與回滾均沿用此 TS）
export TS=$(date +%Y%m%d-%H%M%S)
echo "${TS}" > /tmp/step5-deploy.ts
echo "TS=${TS}"

cat <<'EOF' > /tmp/deploy_step5.sh
#!/usr/bin/env bash
set -euo pipefail

TS="${TS:-$(cat /tmp/step5-deploy.ts)}"
echo "[step5] START TS=${TS}"
cd /opt/apps/golf-tracker

# ------------------------------------------------------------------
# ① 備份（不動正式資料）
# ------------------------------------------------------------------
mkdir -p /opt/apps/golf-tracker/backups/pre-migration \
         /opt/apps/golf-tracker/backups/env \
         /opt/apps/golf-tracker/backups/src
chmod 700 /opt/apps/golf-tracker/backups \
          /opt/apps/golf-tracker/backups/pre-migration \
          /opt/apps/golf-tracker/backups/env

# 1.1 遷移前資料庫完整邏輯備份
PRE_TMP="/opt/apps/golf-tracker/backups/pre-migration/.golf-pre-step5-${TS}.dump.tmp"
PRE_OUT="/opt/apps/golf-tracker/backups/pre-migration/golf-pre-step5-${TS}.dump"
trap 'rm -f "$PRE_TMP"' EXIT
docker compose exec -T postgres pg_dump -U postgres -d golf --format=custom --compress=9 > "$PRE_TMP"
test -s "$PRE_TMP"
chmod 600 "$PRE_TMP"
mv "$PRE_TMP" "$PRE_OUT"
docker compose exec -T postgres pg_restore --list < "$PRE_OUT" | wc -l

# 1.2 備份 .env（維持權限 600，不印出內容）與現行 Nginx 設定
cp -p /opt/apps/golf-tracker/.env "/opt/apps/golf-tracker/backups/env/env-pre-step5-${TS}.bak"
chmod 600 "/opt/apps/golf-tracker/backups/env/env-pre-step5-${TS}.bak"
test -s "/opt/apps/golf-tracker/backups/env/env-pre-step5-${TS}.bak"
cp -p /opt/apps/proxy/conf.d/golf.conf "/opt/apps/proxy/conf.d/golf.conf.pre-step5-${TS}.bak"

# 1.3 標記現行運行中映像（供零重建回滾使用）
PREV_FE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-frontend-1)
PREV_BE_ID=$(docker inspect --format='{{.Image}}' golf-tracker-backend-1)
docker tag "$PREV_FE_ID" "golf-tracker-frontend:backup-step5-${TS}"
docker tag "$PREV_BE_ID" "golf-tracker-backend:backup-step5-${TS}"

# 1.4 備份現行 compose.yml、backend/ 與 frontend/ 原始檔
tar --exclude='frontend/node_modules' --exclude='frontend/.next' --exclude='backend/.venv' --exclude='backend/__pycache__' \
  -czf "/opt/apps/golf-tracker/backups/src/app-src-pre-step5-${TS}.tar.gz" \
  -C /opt/apps/golf-tracker compose.yml backend frontend
test -s "/opt/apps/golf-tracker/backups/src/app-src-pre-step5-${TS}.tar.gz"
echo "[step5] BACKUP_DONE TS=${TS}"

# ------------------------------------------------------------------
# ② 解壓、CRLF 檢查、獨立標籤預建映像並自檢（不動線上）
# ------------------------------------------------------------------
rm -rf release.new
mkdir -p release.new
tar -xzf /tmp/step5-release.tar.gz -C release.new
test -f release.new/backend/migrations/004_scorecard.sql
test -f release.new/backend/scorecard_store.py
test -f release.new/backend/import_courses.py
test -f release.new/backend/course_schema.json
test -f release.new/frontend/app/scorecard/page.tsx
test -f release.new/frontend/components/ScorecardWorkspace.tsx

if grep -rnI $'\r' release.new/backend release.new/frontend release.new/docker-compose.yml; then
  echo "[step5] ERROR: CRLF detected in release text files (TS=${TS})" >&2
  exit 1
fi
echo "[step5] CRLF_CHECK=PASS"

docker build -t "golf-tracker-backend:release-${TS}" release.new/backend
docker run --rm --network none "golf-tracker-backend:release-${TS}" \
  python -c "import main, hole_assigner, scorecard_store, import_courses"
echo "[step5] BACKEND_IMAGE_READY tag=golf-tracker-backend:release-${TS}"

docker build -t "golf-tracker-frontend:release-${TS}" release.new/frontend
docker run --rm --network none "golf-tracker-frontend:release-${TS}" npm test
echo "[step5] FRONTEND_IMAGE_READY tag=golf-tracker-frontend:release-${TS}"

# ------------------------------------------------------------------
# ③ 資料庫遷移：套用 004_scorecard.sql（★ 會動到正式資料庫結構：新增 4 張表）
#    嚴禁修改或重跑 001–003；嚴禁 DROP 既有表
# ------------------------------------------------------------------
RAW_BEFORE=$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM raw_events;")
TAG_BEFORE=$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM tag_bindings;")
ADJ_BEFORE=$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM event_adjustments;")

docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf \
  < /opt/apps/golf-tracker/release.new/backend/migrations/004_scorecard.sql

for tbl in course_revisions event_hole_overrides hole_stroke_adjustments suggestion_resolutions; do
  test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
    "SELECT to_regclass('public.${tbl}');")" = "${tbl}"
  test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
    "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type)
     FROM information_schema.role_table_grants
     WHERE table_schema = 'public' AND table_name = '${tbl}' AND grantee = 'golf_app';")" = "INSERT,SELECT"
  test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc \
    "SELECT COUNT(*) FROM pg_trigger WHERE tgrelid = 'public.${tbl}'::regclass AND NOT tgisinternal;")" -eq 3
done

test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM raw_events;")" = "$RAW_BEFORE"
test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM tag_bindings;")" = "$TAG_BEFORE"
test "$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -Atc "SELECT COUNT(*) FROM event_adjustments;")" = "$ADJ_BEFORE"
echo "[step5] MIGRATION_004_VERIFIED TS=${TS}"

# ------------------------------------------------------------------
# ④ 映像更新與容器切換（不動 postgres 與既有資料）
# ------------------------------------------------------------------
rm -rf backend.prev frontend.prev
mv backend backend.prev
mv frontend frontend.prev
cp -p compose.yml compose.yml.prev
mv release.new/backend backend
mv release.new/frontend frontend
mv release.new/docker-compose.yml compose.yml
rm -rf release.new /tmp/step5-release.tar.gz
test "$(stat -c%a /opt/apps/golf-tracker/.env)" = "600"

docker compose config --quiet
docker tag "golf-tracker-backend:release-${TS}" golf-tracker-backend:latest
docker tag "golf-tracker-frontend:release-${TS}" golf-tracker-frontend:latest
docker compose up -d --no-build --no-deps backend frontend

echo "[step5] Waiting 40s for backend and frontend warmup (TS=${TS})..."
sleep 40

docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
echo "[step5] DEPLOY_CONTAINERS_DONE TS=${TS}"
EOF

chmod 700 /tmp/deploy_step5.sh
nohup env TS="${TS}" bash /tmp/deploy_step5.sh > "/tmp/deploy-step5-${TS}.log" 2>&1 < /dev/null &
echo "PID=$! LOG=/tmp/deploy-step5-${TS}.log"
```

---

## 4. 階段五：匯入正式球場資料（★ 會追加寫入正式資料庫 `course_revisions`）

> 僅在階段四容器就緒且 `python main.py` 通過後執行。嚴格**先 `--check-only` 驗證格式，再正式寫入**；日誌只顯示 `course_id`、洞數、標準桿總和與狀態，絕不印出座標。

```sh
cd /opt/apps/golf-tracker

# 5.1 先在容器內只檢查格式、不寫入資料庫（不動正式資料）
docker cp /tmp/yangsheng_course.json golf-tracker-backend-1:/tmp/course_import.json
docker compose exec -T backend python import_courses.py --check-only /tmp/course_import.json

# 5.2 驗證通過後正式匯入（★ 追加寫入 course_revisions；相同內容重跑會顯示 IMPORT_UNCHANGED 不重複新增）
docker compose exec -T backend python import_courses.py /tmp/course_import.json

# 5.3 以 root 身分清除容器內由 docker cp 複製的暫存球場檔，並明確確認已不存在
docker compose exec -T -u 0 backend rm -f /tmp/course_import.json
docker compose exec -T backend test ! -e /tmp/course_import.json
rm -f /tmp/yangsheng_course.json
test ! -e /tmp/yangsheng_course.json

# 5.4 只讀核對匯入筆數（不印出 course_json 座標）
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d golf -c \
  "SELECT id, course_id, name, hole_count, confidence, is_active, created_at FROM course_revisions ORDER BY id DESC LIMIT 5;"
```

---

## 5. 階段六：上線檢查清單（唯讀，不寫入測試資料）

| 檢查項目 | 預期結果 |
| --- | --- |
| `GET https://golf.fatelie.com/`、`/clubs`、`/events`、`/map`、`/scorecard`、`/scorecard?demo=1`、`/sw.js` | 皆回 `200` |
| `GET https://golf.fatelie.com/health`、`/docs`、`/redoc`、`/openapi.json` | 皆回 `404` |
| `GET https://golf.fatelie.com/api/v1/rounds` 與 `/api/v1/rounds/e1`（未帶 Cookie 或帶假 `X-API-Key`／`Bearer`） | 皆回 `401` 且含 `Cache-Control: no-store` |
| `POST https://golf.fatelie.com/api/v1/events/1/hole-override`、`/api/v1/rounds/e1/holes/1/strokes`、`/api/v1/suggestions/resolve`（硬體金鑰／錯誤 Origin／未帶 Cookie） | 依序回 `401`／`403`／`401` 且含 `Cache-Control: no-store` |
| `ss -tln` | 對外監聽僅 `22`、`80`、`443`；無 `3000`、`8000`、`5432` |
| `docker compose exec -T frontend npm test` | 0 failed（含首頁未載入 `maplibre-gl` 與 SW 不快取 5 個成績 API 檢查） |
| 暫時庫還原演練（`golf_restore_test`） | 執行 `backup_db.sh` 後還原至臨時庫 `golf_restore_test`，核對 7 張只追加表（`raw_events`、`tag_bindings`、`event_adjustments` 與 4 張新表）筆數及各 3 個阻擋觸發器，驗畢刪除 `golf_restore_test` 並確認已刪 |

---

## 6. 階段七：回滾方案（絕不刪除、清空或修改任何既有資料）

### 情況 A：目錄尚未替換前失敗（階段 ① 備份、② 建置與自檢、或 ③ 套用 `004` 前）
線上目錄、`:latest` 映像與運行中容器皆未動過，不需重啟任何容器，僅清理本次暫存檔：

```sh
TS="$(cat /tmp/step5-deploy.ts)"
rm -rf /opt/apps/golf-tracker/release.new /tmp/step5-release.tar.gz /tmp/yangsheng_course.json
docker image rm -f "golf-tracker-backend:release-${TS}" "golf-tracker-frontend:release-${TS}" || true
```

### 情況 B：目錄已替換或上線檢查失敗（零重建回滾，保留所有資料表與既有資料）

> **紅線**：回滾全程**嚴禁**執行 `DROP TABLE`、`TRUNCATE`、`DELETE`、`docker compose down -v`，**嚴禁**刪除 `raw_events`、`tag_bindings`、`event_adjustments`、`course_revisions`、`event_hole_overrides`、`hole_stroke_adjustments` 或 `suggestion_resolutions` 內任何資料。舊版後端（第 4 步）不會查詢或修改 4 張新表，留存資料庫完全安全向下相容。

```sh
TS="$(cat /tmp/step5-deploy.ts)"

cat <<'EOF' > /tmp/rollback_step5.sh
#!/usr/bin/env bash
set -euo pipefail

TS="${TS:-$(cat /tmp/step5-deploy.ts)}"
echo "[rollback-step5] START TS=${TS}"
cd /opt/apps/golf-tracker

# 1. 零重建還原前後端映像（不動 postgres、不刪任何表或資料）
docker tag "golf-tracker-frontend:backup-step5-${TS}" golf-tracker-frontend:latest
docker tag "golf-tracker-backend:backup-step5-${TS}" golf-tracker-backend:latest
cp -p compose.yml.prev compose.yml
docker compose up -d --no-build --no-deps --force-recreate backend frontend

# 2. 還原原始檔目錄（以 TS 區隔失敗目錄，不覆蓋主機其他歷史備份）
rm -rf "backend.failed-${TS}" "frontend.failed-${TS}"
mv backend "backend.failed-${TS}"
mv backend.prev backend
mv frontend "frontend.failed-${TS}"
mv frontend.prev frontend

echo "[rollback-step5] Waiting 40s for warmup (TS=${TS})..."
sleep 40
docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
echo "[rollback-step5] DONE TS=${TS}"
EOF

chmod 700 /tmp/rollback_step5.sh
nohup env TS="${TS}" bash /tmp/rollback_step5.sh > "/tmp/rollback-step5-${TS}.log" 2>&1 < /dev/null &
echo "PID=$! LOG=/tmp/rollback-step5-${TS}.log"
```

---

## 7. 手機驗收步驟（產品負責人操作指引，建議 360 px 寬 Android Chrome）

1. **免登入先看示範資料（`/scorecard?demo=1`）**：
   - 確認畫面上方持續標示「**示範資料**」，底部標示「**© OpenStreetMap 貢獻者**」，手機寬度下不需左右滑動、每個按鈕都好點。
   - **球局清單**：應看到 2 場虛構球局（第 1 場 18 洞含待確認／罰桿／漏刷洞；第 2 場 9 洞連打兩圈，標有「**暫定**」與「**這是兩圈加總**」）。
   - **待確認建議（放最上面、一次處理一筆）**：點進第 1 場，確認最上方先顯示一筆白話提示「這兩筆可能是換桿，要隱藏前一筆嗎？」。點「隱藏前一筆」，確認桿數少 1 桿、自動換下一筆待確認；再展開「已處理建議」點「還原為待確認」，確認會回復。
   - **未計入紀錄與改洞號**：點「有幾筆未計入 → 查看並改洞號」，把「不確定洞號」的那一筆改為第 8 洞，回成績卡確認第 8 洞多 1 桿。
   - **成績卡與漏刷洞**：檢視前九、後九、總計（Par、桿數、推桿、罰桿、標準桿差），確認第 6 洞沒有紀錄顯示為「**—**」（不是 0），第 4 洞罰桿顯示為 `2`。
   - **單洞地圖與加減桿**：點進第 4 洞，確認看得到球道線、發球台、果嶺與每一桿標記；按 `+1` 桿再按「還原桿數」確認正常；對任一桿試改洞號或「設為不計」再「還原洞號」。
   - **9 洞連打兩圈**：回球局清單點進第 2 場，確認清楚顯示「**這是兩圈加總**」與白話暫定原因。
   - 重新整理頁面，確認所有示範操作全部恢復原狀。
2. **導覽與正式模式**：
   - 依序開啟 `/`（刷標籤）、`/clubs`（我的球桿）、`/events`（事件清單）、`/map`（衛星地圖），確認每頁都有「**成績**」入口。
   - 登入後開啟 `/scorecard` 檢視正式球局；關閉 Wi-Fi 與行動網路測試離線提示，確認不會把舊成績當成已更新，也不會把失敗的操作顯示成已儲存。
