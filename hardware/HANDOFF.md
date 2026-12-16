# HW-2 交接單 ｜ Rev.1 C 案 G2 送審

2026-12-17。硬體開發交審核工作者 jctixtw-star，韌體與機構接續。依[交接範本](../templates/HANDOFF.md)。**未實測，尚不可轉板。**

## 分支、版本及成果

- 硬體專屬 Worktree，`role/hardware` → `main`，基準 [52a98d4](https://github.com/golfamigo/golf-tracker/commit/52a98d4b7954b7bac3092347ff9a074a7b3dde17) 已含 [HW-1c](https://github.com/golfamigo/golf-tracker/pull/4)。golfamigo 送 [PR #5](https://github.com/golfamigo/golf-tracker/pull/5)，[77dd978](https://github.com/golfamigo/golf-tracker/commit/77dd978ad6b7f7b768a742465a7c579eb32307fd) 初審，[c931018](https://github.com/golfamigo/golf-tracker/commit/c93101874d678371b29c8b7c6d8b71a3df281fc7) 為設計複核版，後續提交補複核意見與交接。審查以 PR 最新提交為準。
- PRD v1.1。先改 [hardware_pins](../shared/hardware_pins.json) 由 draft-phase-3 至 2.0.0 / rev1-g2，再更新[相容說明](CR-PINS.md)。僅此一份 shared 檔。其餘限 hardware/。enclosure_dims 仍 draft，C 案 68 × 44 mm 先作基準，尺寸由機構另案處理。沒有佈局、投板、下單、付款或改韌體。
- [EasyEDA Pro 專案](G2/GolfRev1.epro2) 為唯一電路來源。[PDF](G2/GolfRev1.pdf) · [網表](G2/GolfRev1.net) · [腳表](G2/pins.csv) · [料表](G2/BOM.csv) · [逐頁選值](G2/DESIGN.md) · [自查](G2/CHECKS.md) · [會審](G2/REVIEW.md) · [問題單](G2/ISSUES.md)。
- 原始專案 SHA-256 `6358133a352cc990a1bb716b4bdc37fa1303e20b427e7f183f96d9475bfbba58`。64 個 JLC 料號有 2026-12-17 庫存快照，另購電池、GNSS 及 NFC 天線的 JLC 庫存未核實。

## 驗證與缺口

- Windows，單一前景指令鏈。EasyEDA 官方格式檢查起初缺兩處 folder，已補齊。重跑來源、圖元檢查零錯誤及警告。PDF 十頁由同一來源生成，PDFium 轉圖檢視。Git 將 PDF 當文字的問題已用 G2 局部二進位屬性處理，提交與本機 PDF、專案逐位元組相符。
- `python -I hardware/G2/check.py` 驗 289 個位號、682 腳、133 網、21 功能 GPIO 及 4 救援 GPIO，另以記憶體副本誤接 D−、移動線端、替換 U7 型號均被拒。五份合約 JSON、相對連結、公開路徑、庫存快照、差異邊界與接線比對通過。
- `python -I hardware/G2/estimates.py` 與 `python -I hardware/energy.py` 均已跑。規格書估算 6 h 無休息再加 1 mA 預留後餘 13.21%，效率降至 80% 時不能滿足 10%。充電溫窗、復起、反灌、峰值、ESD、匹配及 T1–T9 未實測。
- 未安裝 EasyEDA Pro 桌面編輯器，未執行 GUI 開檔、原生 ERC 及製造封裝綁定。轉板前須由硬體核製造焊腳、以原生網表逐端比對，任何差異先退修。沒有板與成品殼，無法驗 1.5 mm NFC 面、T8 續航與 C 案 T9。未改其他模組，未做跨模組建置。

## 接手順序

1. 韌體代理逐腳核對，機構代理附條件同意送審，兩者複核 c931018，未代審核工作者簽核。請 jctixtw-star 裁決 G2-01…04（負載互斥、側鍵轉向、S1 待機、0 V 保護包）。送審時尚未核准或合入，無新主線提交。僅由 GitHub 自動化在核准及檢查通過後合併，無額外未提交設計成果。
2. 合入後韌體依 2.0.0 另案調整 HAL、治具及 D1。硬體完成上述編輯器驗證，機構另案核 J2 線束、NTC、測點、側鍵與板框。未完成前不轉板。
3. 後續試驗依 [BRINGUP](BRINGUP.md)。先假負載再實包，保留事件與 UART0 救援。C 案待 T9 四組逐項通過，USB 不抵銷無線失敗。仍失敗退回 A 或 B，尺寸變更另報產品負責人。
