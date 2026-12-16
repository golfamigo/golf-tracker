# 分支、Worktree 與審核流程

## 啟動

1. 核對[任務單](../../templates/TASK.md)、[角色](../../roles/README.md)、[權責矩陣](RESPONSIBILITIES.md)、根目錄 AGENTS.md、PRD、相關合約及前次交接。確認範圍、基準版本、驗收條件與介面責任。
2. 同一 Repository 的五個角色各用獨立分支與 Worktree。核對所在路徑、分支、基準與未提交修改。不得操作他人工作樹、代為清理修改或直接寫入 main。審核者檢視送審版本，不改動成果。
3. 一般工作可在各自邊界內平行進行。同一 Windows 主機仍遵守單一終端指令鏈限制。重大設計先送設計審查，核准後才執行受影響工作。無法確定關卡類別時由審核工作者裁決。產品需求疑義交產品負責人。

## 送審、退件與合併

1. 涉及合約或文件時依[變更流程](CHANGE_CONTROL.md)。各角色在己方分支提交負責內容，PR 註明範圍、版本、相依項、驗收證據與未決風險。
2. 跨領域時，各受影響角色針對同一版本記錄意見。審核工作者按[驗收條件](ACCEPTANCE.md)判定。退件由原角色修正再送審。核准後內容改變須針對新版本複審。
3. GitHub 自動化依核准及適用檢查結果合併至 main。沒有有效核准、檢查未通過、存在衝突或自動化不可用時保留待合併狀態，任何角色均不得手動代替。衝突交原開發者處理。
4. 依[交接規範](HANDOFF.md)傳遞主線版本與未決事項。產品最終驗收由產品負責人執行。合併不自動授權部署、遷移、下單或製造。

## GitHub 合併流程

主線為 main。角色分支為 role/reviewer、role/hardware、role/software、role/firmware、role/mechanical。獨立 Worktree 不會隔離登入憑證。

1. 開發者使用 golfamigo 從本庫角色分支提出 PR，目標為 main。草稿轉為 Ready for review 後才排入自動合併。
2. golf-contracts 檢查基本檔案限制、JSON、Shell 與 Compose 設定。各領域驗收及跨領域意見另附於 PR。
3. 審核者使用 .github/CODEOWNERS 指定的 jctixtw-star 帳號，核對最新提交、驗收證據與討論。用 Request changes 退件，或在通過時用 Approve 核准。不得以一般留言代替核准。
4. 只由 GitHub 自動合併。若主線已前進，開發者先將 main 合併至自己的分支再推送，重新檢查及審核。合併後保留長期分支。
