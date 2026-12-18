# HW-8 交接單 ｜ Rev.1 C 案裝配間距

2026-12-18，硬體開發交審核工作者 jctixtw-star，請機構複核。硬體獨立 Worktree、`role/hardware` 由 HW-7 合併後 `main@2b12b8a` 同步。enclosure_dims 2.1.0、hardware_pins 2.0.0 均未改。

- **待審，不可投板。** Q2/Q3 最大本體估 0.405 mm。改動 22 個位置及局部扇出，重建 [專案與製造資料](G3/README.md)。G2、BOM、介面件、板框、層數未改。僅提交 hardware/，臨時匯出檔不入庫。
- [軟體證據](G3/CHECKS.md) 由 Windows、EasyEDA Pro 4.1.128、Python 3.12/3.13 產生。原生 PCB DRC 0 錯，原理圖保留 Q1/Q2 同一組警告。133 網、682 腳一致。新版 [包絡](G3/envelopes.csv) 41 列更新，高度不變。請機構以 [STEP](G3/ME2-envelope.step) 重驗。硬體唯讀檢查 55/55，未代簽。
- [供電](G3/STACKUP.md) 及 [續航](POWER.md) 均為規格書估算，未實測。場上 U5 3.023111 V，無休息 6 h 餘 12.0%。尚無實板，未做 DFM、試裝或 T1–T9。未聯絡供應商、上傳製造服務、下單或付款。
- 請裁決 [兩項問題](G3/ISSUES.md)。[49 對](G3/spacing-exceptions.csv) 均待審，含 3 對選裝。尚須核實 [暫估上限及 QFN 周圍](G3/SPACING.md)。嚴格模式會攔截。核准 PR 不代表放行製造。
- 本次提交、PR、檢查及合併狀態以 GitHub 紀錄為準。送審時尚未合併，僅由自動化於有效核准及檢查通過後合併。

---

## HW-6 歷史交接單 ｜ Rev.1 C 案電源鏈

2026-12-18，硬體開發交 jctixtw-star。硬體專屬 Worktree、`role/hardware` 從 `main@137b154` 同步。PR、提交與 CI 以 GitHub 送審紀錄為準。enclosure_dims 2.1.0、hardware_pins 2.0.0 未改。

- [G2 電路](G2/DESIGN.md) 與 [G3 交付包](G3/README.md) 同步換五件，Q2 移 0.06 mm。沿用引腳、走線、過孔與接口。重新輸出 PDF、Protel2、製造包、BOM、CPL、包絡和 STEP。PADS、腳表與探針不變。
- [自查表](G3/CHECKS.md) 記錄 Windows、EasyEDA Pro 4.1.128、Python 3.12/3.13。原生 PCB 兩次 0 錯，兩份原理圖各 0 錯、1 組 Q1/Q2 封裝警告。682 腳一致，G2/G3 與機構 55/55 通過。未代簽其他角色。
- [同一截止值](power_limits.py) 用於 [壓降](G3/STACKUP.md) 和 [續航](POWER.md)。本次僅規格書估算，未實測。PR #10 已採重審電源鏈。本次請審核工作者裁決 [3.55 V 工作截止](G3/ISSUES.md)。不得把估算當成低電停機已落實或 T8 已過。
- 尚無試板，待[實測](G3/MEASURE.md)、DFM、ADC 映射及最終放行。未做大孔、瞬態細算、產品選項或採購。僅送審，未合入主線，核准與自動合併狀態依 GitHub。無另留未提交設計。

---

# HW-5 交接單 ｜ Rev.1 C 案電源重佈

2026-12-17。硬體工作樹 `role/hardware` 從 `main@326ae36` 同步，交 jctixtw-star 審核。正式提交、PR 與 CI 依本次送審紀錄。enclosure_dims 2.1.0、hardware_pins 2.0.0 未改。**G3-01 未過，不放行投板。**

- [G3 審閱檔](G3/README.md) 更新原始板、製造 ZIP、PDF、檢查與估算。原理圖和全部 289 件位置與高度未變，未重建 STEP 或重跑機構 CAD。[自查表](G3/CHECKS.md) 記錄 Windows、EasyEDA Pro 4.1.128 原生檢查 0/0、網表一致、Python 3.12 腳本、反例及未驗項。無板，規格書估算，未實測。
- [供電表及過孔](G3/STACKUP.md) 與 [兩項裁決](G3/ISSUES.md)。U4 門檻及串聯壓降須一起處理。韌體降載提案未定案。大孔試排未接兩條，不採用。價差未取得。未下單、付款或變更承諾。機構請看 [CR-HW5](G3/CR-HW5.md)。
- 目前僅硬體自查，前次核准及會審均屬歷史版本。待審核工作者裁決、GitHub 自動合併。T8、T9 及最終製造放行另案。

---

# HW-4 交接單 ｜ Rev.1 C 案 G3

2026-12-17，硬體交審核工作者及 ME-2 機構開發，韌體接續驗證。依[交接範本](../templates/HANDOFF.md)。**只供審閱，未實測，尚不可投板。**

## 版本與成果

- 硬體專用 Worktree，`role/hardware` 已先同步 `main@001ed07`。合約 hardware_pins 2.0.0、enclosure_dims 2.0.0。差異限 hardware/。
- `16b6b7b` 先行完成側按鍵、製造封裝、ESD、治具焊盤與 G2 DRC。[前置證據](G3/PREFLIGHT.md)。`6c4c4ac` 送第一次板件會審，`dd62659` 上移 R47、調整電源路徑並重新產生完整板件。後續提交僅補送審說明。
- [可編輯專案及交付索引](G3/README.md) · [各層 PDF](G3/Layout.pdf) · [BOM](G3/BOM.csv) · [CPL](G3/CPL.csv) · [Gerber / 鑽孔](G3/Gerber-Drill.zip) · [給機構的 STEP](G3/ME2-envelope.step) · [高度](G3/envelopes.csv) · [探針](G3/probe.csv)。

## 已驗證與接手範圍

- [自查表與重現](G3/CHECKS.md)及[原生結果](G3/native.json)。EasyEDA Pro 4.1.128 重開、重鋪前後 DRC 均 0 違規、0 失敗項。289 位號、682 腳、690 焊盤、133 網，原生網表逐腳一致。Python 離線腳本與五個反例已查。OCCT 回讀 STEP 209 個有效實體。二進位輸出以 SHA-256 核對。
- 韌體和機構唯讀代理複核至 `dd62659`。韌體無新增介面阻斷，D1 另案。機構附條件同意送審。請 ME-2 用正面原點和 Y 反號匯入干涉包絡，確認電芯、尾天線、邊托、探針、側鍵、聲孔、J2 插拔、J4、同軸及 NTC 線束。STEP 未帶完整廠商外形或柔性件。無實殼，尚未作整機干涉複核。
- [問題單](G3/ISSUES.md)請審核工作者裁決低電銅損及加價鑽孔。建議允許 ME-2 先複核，投板前另處理電源壓降與 DFM。詳細假設見[疊構與估算](G3/STACKUP.md)。未報價、投板、下單或付款，無其他未提交設計成果。
- 無實板，未實測續航、NFC 面厚、熱、ESD、定位、阻抗、探測、刷桿和同步。依 [BRINGUP](BRINGUP.md) 先用模擬器，T8 驗 ≥6 h 餘 ≥10%，C 案待 T9 各組逐項通過，USB 不替代 Wi-Fi。技術由審核工作者裁決，支出或承諾變更才轉產品負責人。

## 送審狀態

golfamigo 已從 `role/hardware` 開 [PR #7](https://github.com/golfamigo/golf-tracker/pull/7) 送至 `main`，GitHub 已指定 jctixtw-star 複核。自動合併已啟用，交接時仍為 REVIEW_REQUIRED，尚未核准、合併或產生新主線提交。僅由 GitHub 自動化依核准和檢查結果處理。

---

## 前次 G2 歷史交接

### HW-2 交接單 ｜ Rev.1 C 案 G2 送審

2026-12-17。硬體開發交審核工作者 jctixtw-star，韌體與機構接續。依[交接範本](../templates/HANDOFF.md)。**未實測，尚不可轉板。**

## 分支、版本及成果

- 硬體專屬 Worktree，`role/hardware` → `main`，基準 [52a98d4](https://github.com/golfamigo/golf-tracker/commit/52a98d4b7954b7bac3092347ff9a074a7b3dde17) 已含 [HW-1c](https://github.com/golfamigo/golf-tracker/pull/4)。golfamigo 送 [PR #5](https://github.com/golfamigo/golf-tracker/pull/5)，[77dd978](https://github.com/golfamigo/golf-tracker/commit/77dd978ad6b7f7b768a742465a7c579eb32307fd) 初審，[c931018](https://github.com/golfamigo/golf-tracker/commit/c93101874d678371b29c8b7c6d8b71a3df281fc7) 為第一次設計複核版。[2c95972](https://github.com/golfamigo/golf-tracker/commit/2c959725bf07cdb96ea77d39436c5eb638a3831f) 完成原生核驗與接頭更正，後續提交補會審及交接。審查以 PR 最新提交為準。
- PRD v1.1。先改 [hardware_pins](../shared/hardware_pins.json) 由 draft-phase-3 至 2.0.0 / rev1-g2，再更新[相容說明](CR-PINS.md)。僅此一份 shared 檔。其餘限 hardware/。enclosure_dims 仍 draft，C 案 68 × 44 mm 先作基準，尺寸由機構另案處理。沒有佈局、投板、下單、付款或改韌體。
- [EasyEDA Pro 專案](G2/GolfRev1.epro2) 為唯一電路來源。[PDF](G2/GolfRev1.pdf) · [網表](G2/GolfRev1.net) · [腳表](G2/pins.csv) · [料表](G2/BOM.csv) · [逐頁選值](G2/DESIGN.md) · [自查](G2/CHECKS.md) · [會審](G2/REVIEW.md) · [問題單](G2/ISSUES.md)。
- 原始專案 SHA-256 `cd796187ba69af49d4a7fd32eea31866b756a8e0708aa3134ab955bb59d9918a`。64 個 JLC 料號有 2026-12-17 庫存快照，另購電池、GNSS 及 NFC 天線的 JLC 庫存未核實。

## 驗證與缺口

- Windows，單一前景指令鏈。EasyEDA 官方格式檢查起初缺兩處 folder，已補齊。重跑來源、圖元檢查零錯誤及警告。PDF 十頁由同一來源生成，PDFium 轉圖檢視。Git 將 PDF 當文字的問題已用 G2 局部二進位屬性處理，提交與本機 PDF、專案逐位元組相符。
- `python -I hardware/G2/check.py` 驗 289 個位號、680 腳、651 個接線端、133 網、21 功能 GPIO 及 4 救援 GPIO，另以記憶體副本誤接 D−、移動線端、替換 U7 型號均被拒。五份合約 JSON、相對連結、公開路徑、庫存快照、差異邊界與接線比對通過。
- `python -I hardware/G2/estimates.py` 與 `python -I hardware/energy.py` 均已跑。規格書估算 6 h 無休息再加 1 mA 預留後餘 13.21%，效率降至 80% 時不能滿足 10%。充電溫窗、復起、反灌、峰值、ESD、匹配及 T1–T9 未實測。
- 已用 EasyEDA Pro 4.1.128 桌面版匯入及重開，[原生驗證](G2/NATIVE.md)兩次均為 0 錯誤、0 警告，[原生網表](G2/EasyEDA-Protel2.net)逐端相符。63 種料號核對庫腳號，C2890108 未命中。製造封裝綁定及實物核對待做。沒有板與成品殼，無法驗 1.5 mm NFC 面、T8 續航與 C 案 T9。未改其他模組，未做跨模組建置。

## 接手順序

1. 韌體代理逐腳核對，機構代理附條件同意送審，兩者複核至 2c95972，未代審核工作者簽核。請 jctixtw-star 裁決 G2-01…04（負載互斥、側鍵轉向、S1 待機、0 V 保護包）。送審時尚未核准或合入，無新主線提交。僅由 GitHub 自動化在核准及檢查通過後合併，無額外未提交設計成果。
2. 合入後韌體依 2.0.0 另案調整 HAL、治具及 D1。硬體補齊製造封裝綁定及核對，機構另案核 J2 線束、NTC、測點、側鍵與板框。未完成前不轉板。
3. 後續試驗依 [BRINGUP](BRINGUP.md)。先假負載再實包，保留事件與 UART0 救援。C 案待 T9 四組逐項通過，USB 不抵銷無線失敗。仍失敗退回 A 或 B，尺寸變更另報產品負責人。
