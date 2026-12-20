# Golf Tracker · Scope A

AI 協作入口：[共同規範](AGENTS.md) · [五角色執掌與啟動提示詞](roles/README.md) · [工作流程](docs/governance/WORKFLOW.md)

離線紀錄器、VPS 分析服務與參數化機構的開發專案。需求見 [PRD v1.1](docs/PRD.md)。環境稽核報告僅在本機保留。Scope A 開放至手機代替硬體之刷標籤、上傳、綁定球桿與地圖檢視（分四步逐步由產品負責人手機驗收）；目前已完成第 1 步「Android Chrome NFC 刷標籤頁與瀏覽器本機只增儲存」上線，並於本分支實作第 2 步「上傳不漏不重複、離線重新開頁、網頁登入與事件清單」（待審核核准與產品負責人同意後才部署）。尚未加入綁球桿、互動地圖、自動分洞、罰桿計分、成績卡或球桿統計。

## 開發環境

Linux / macOS 建議 Python 3.12、Node 22、npm、Git、PlatformIO Core、GNU C++ 或 Apple Command Line Tools、SSH 用戶端。Docker Compose 僅使用 VPS 上的版本。以下從本目錄依序執行，服務指令各自佔用前景，結束後再執行下一項。

```sh
uv venv backend/.venv --python 3.12
uv pip install --python backend/.venv/bin/python -r backend/requirements.txt
uv venv cad/.venv --python 3.12
uv pip install --python cad/.venv/bin/python -r cad/requirements.txt
# 尚未安裝 pio 時
uv tool install platformio
bash scripts/check_env.sh
```

Windows 將各模組的 .venv/bin/python 換成 .venv/Scripts/python.exe，健康檢查使用 Git Bash。腳本透過 ssh vps 檢查容器、PostGIS 和兩個 HTTP 回應。請先設定 SSH 別名及金鑰，無須複製 VPS 的 .env。

### 本機 Windows PowerShell

從儲存庫根目錄執行。若已有 .tools 可略過兩個安裝指令。以下環境變數只影響當前終端。

```powershell
$env:Path = "$HOME\.platformio\penv\Scripts;$PWD\.tools\toolchain-gccmingw32\bin;$env:Path"
uv pip install --target .tools/pio intelhex==2.3.0
pio pkg install --global --tool platformio/toolchain-gccmingw32 --storage-dir "$PWD\.tools"
$env:PYTHONPATH = "$PWD\.tools\pio"
$env:PLATFORMIO_RUN_JOBS = "1"
pio run -d firmware -e esp32-s3 -j 1
pio test -d firmware -e native
& 'C:\Program Files\Git\bin\bash.exe' scripts/check_env.sh
```

## 最小驗證

| 模組 | 指令與預期結果 |
| --- | --- |
| 韌體 | `pio run -d firmware -e esp32-s3 -j 1` 產生 firmware.bin。實機另行燒錄後以 `pio device monitor -b 115200` 讀取 Hello Golf Tracker |
| Native | `PLATFORMIO_RUN_JOBS=1 pio test -d firmware -e native` 驗證共用問候字串及秒轉毫秒 |
| API | `backend/.venv/bin/python -m pytest -q backend` 驗證 ASGI、合約、球桿目錄同步、安全性與設定腳本；提供唯讀 `DATABASE_URL` 時僅加測 `test_postgis` 空間查詢。會重建 `raw_events` 與 `tag_bindings` 資料表的資料庫整合測試預設跳過，**嚴禁指向正式 `golf` 資料庫**，僅允許於 CI 臨時本機 PostGIS（`REQUIRE_DB_TESTS=1`、`ADMIN_DATABASE_URL` 指向 `127.0.0.1`/`localhost` 之專用測試庫 `golf_ci_test`）依序套用 001、002 執行。以 `backend/.venv/bin/python -m uvicorn main:app --app-dir backend` 啟動，瀏覽 http://127.0.0.1:8000/health |
| PostgreSQL | `backend/.venv/bin/python backend/main.py` 在唯讀交易查詢 PostGIS 版本和 SRID 4326。失敗時不修改資料庫 |
| 隔離空間測試 | `cd scripts/spatial && npm ci && npm test` 在獨立記憶體 PostgreSQL WASM 建立 PostGIS，結束即釋放，不使用 DATABASE_URL |
| 前端 | 於 frontend 執行 `npm ci && npm run build && npm test`（含靜態頁 smoke 測試與第 1／2／3 步刷標籤、本機升版儲存、自動補傳、重試異常紀錄、離線 Service Worker 快取、球桿綁定與離線名稱顯示自動化測試；僅含 `frontend/` 的容器內會明確跳過需 `../shared/` 的合約比對），接著 `npm start` 瀏覽 http://localhost:3000。開發用 `npm run dev` |
| CAD | `cad/.venv/bin/python cad/src/hello_enclosure.py` 匯出 cad/output/test_box.stl 與 test_box.step，回讀 STEP 量測感應區與底板厚度 |

GET /health 依 shared/health_schema.json 回傳服務狀態、PostgreSQL 連線及 PostGIS_Version()。完整成功回 200，未設定 DATABASE_URL、無法連線或空間查詢失敗回 503。未設定連線的本機測試會跳過真實資料庫案例。

## 資料庫與部署

GOLF 使用獨立 VPS 專案目錄，docker-compose.yml 在伺服器上命名為 compose.yml。VPS 的 .env 權限為 600，透過 COMPOSE_PROFILES=vps-db 啟用 postgres。未指定 profile 時只有應用服務。local-db 只保留舊名稱相容性，本機不執行 Compose。

postgres:5432 只供 database 網路內的後端使用。主機資料位於 data/postgres，禁止覆蓋、刪除或以新密碼重新初始化。全新環境須先建立獨立的 golf_app 登入角色並授予 golf 連線及 public schema 使用權，將該帳號密碼寫入伺服器 DATABASE_URL。管理員密碼獨立保存，API_KEY 限伺服器與裝置。SYNC_ENDPOINT 及 TILE_URL 預留。

透過 ssh vps 登入後，在專案目錄依次執行下列唯讀驗證。

```sh
docker compose ps
docker compose exec -T backend python main.py
docker compose exec -T frontend npm test
```

共用 web 網路的 golf-api:8000、golf-ui:3000 供 Nginx 代理使用。部署方案見 [docs/DEPLOY_STEP1.md](docs/DEPLOY_STEP1.md)、[docs/DEPLOY_STEP2.md](docs/DEPLOY_STEP2.md)（皆已上線），以及第 3 步部署方案 [docs/DEPLOY_STEP3.md](docs/DEPLOY_STEP3.md)（只寫不執行，待審核核准與產品負責人另行同意後才施作）。
