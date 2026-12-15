# 第 10 波：交接（第 9 波主 session 寫，2026-12-07）

<!-- plans-keep: 跨 session 鷹架（第 10 波主／執行／審查 session 的共同事實來源）；退場條件＝第 10 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**全新的第 10 波主 session**：開局只有 repo 和這份檔。三種 session 分工、凍結規則見 `docs/README.md`〈慣例〉；
派工 prompt 共用開頭照抄 `docs/plans/launch-wave-9/dispatch-prompts.md`「共用開頭」（換波號、主 session id、分支；
**開 PR 一律 `-F body=@檔`**，`-f` 會把路徑字面當內文；**fetch 只列存在的分支**，已刪的分支會讓整個 fetch 失敗）。開局後擴寫成完整 plan（格式比照第 9 波）。
`launch-wave-9/` 由第 10 波審查 session 依 R9 §6.2 退場；退場後一律用退場前的 commit `git show <hash>:docs/plans/launch-wave-9/<檔>` 讀（hash 記在該審查 PR）。

## 0. 上游與現況

- 第 9 波 plan：`docs/plans/launch-wave-9/plan.md`（§0 W9-1～26 仍有效，§8 進度含 12/13 上線後現場：無異常）。
- **R9 審查**（#569，`docs/plans/launch-wave-9/review.md`）：P0 0／P1 0／P2 1。**§6.3 第 10 波候選補遺與本檔 §1 合併使用**（R8 §6.3 明細已搬到那裡，launch-wave-8/ 已退場：`git show be8cf81:docs/plans/launch-wave-8/<檔>`）；§6.2 是 launch-wave-9/ 退場依據。
- **main 上 W9-16 窗口仍開**（R9 P2-1：自癒經 3a-bis 補綁預設推薦人後，看不到該推薦人在付款後的換線，最多約 200 點；正式站目前 0 筆）——**#564 晉升才關**，所以 #564 是第 10 波第一次晉升的必帶項；晉升後確認窗口關閉。
- **晉升後待合（第 9 波留下，第 10 波主 session 開局第一件事確認是否已合）**：
  - #564 推薦獎勵首次發獎閘門（migration `20261209000001`，重定義 `process_successful_payment`、`apply_referral_side_effects`、`repair_orphaned_payments`）——獨立審查＋複核通過（W9-24、W9-25）。**合併並晉升後**：正式站跑 #564 審查留言的 P1-2 (b) 資料題（近 30 天付款照現況重判會被擋的筆數），以及觀察【獎金未發・請開 Claude 判定】、【推薦碼未建立・請開 Claude 補建】告警。
  - #563 vitest 3.2.7→5.1.2（#467 critical），覆蓋率棘輪已以新口徑重校（W9-22）。
- 前端預算：總 JS raw 約 1938／1984（餘約 46 kB）、entry raw 852／gzip 267 棘輪（W9-18）。
- develop `control_failed` 仍開（等新商店有已付款樣本，業主待辦）。

## 1. 第 10 波候選（第 9 波累積）

**推薦獎勵／金流（動錢，三段式或 /fix-bug＋獨立審查）**
- W9-24 P2-3：`claim_referral_king_reward`（任務續約）首次發獎未過 `referrer_mismatch` 閘門。
- W9-25 nit (b)：PayTime＋AuthDay 而無 AuthTime 時改用 PayTime 當事件時點（正式站 0 筆）。
- W9-13／W9-21：U4 清 GUC 防線（業主兩度裁不做；僅在新增寫入點時重提）。
- R8 §6.3 其餘：`repair_orphaned_*` 死條件、Edge 空 userId guard 測試、R6 P2-5／P2-6／P2-10、W6-16 換線事件表、journey f70 缺章（W5-60）。
- 後台刪帳號工具（W5-12）、unknown 單手動開通入口（W5-44③）。

**R9 補遺（細目見 review.md §6.3）**
- `classify_alert_sqlstate` 補 57014 行動句＋查實際 `statement_timeout`；`reconcile_exception` 在同單轉 expired／failed 時也收斂；`paging.ts` 註解用語；#562 PR 內文補寫（可選）。

**維護**
- 稽核其餘 P1（ref P1-5／6／7／8、auth P1-3／5、ops P1-2）。
- R8 nit：`docs/plans/platform-growth-and-trust/dispatch-prompts.md:26` 過時、e2e 設計書優化表措辭、S2 告警標記人工／自動不可分等。
- 前端：S4 焦點還原搬進 useBrowseNav（W6-22）、#525「載入更多」aria-live 與 `LedgerState`／`PagedState` 合併；realtime-js／phoenix 約 55 kB 無法 tree-shake（W9-18 未動）。

## 2. 業主待辦（承接）

| # | 事 | 狀態 |
|---|---|---|
| 1 | develop 用 PayUni 測試卡付一筆（讓正控換樣本、`control_failed` 自動收斂） | 可選 |
| 2 | PayUni sandbox 403：下次 journey 遇 403 時 summary 會印 runner IP／時間（#554），再寄 PayUni 查證 | 等真 403 |
| 3 | 320px 推薦樹三分頁、摺疊機實測、PostHog 專案端、`tel-national` 真機 | 待回報 |

## 3. 慣例補充（第 9 波學到的）

- 業主可能直接在執行 session 回答互動選項（W9-14、W9-21 Q2）：以業主在該 session 的親口選擇為準，主 session 更正裁決表並註明來源。
- 晉升前空檔可開「有完成才上」的工項（W9-17、W9-20）；動核心付款函式的 PR 一律晉升後才合（W9-25）。
- 前端瘦身：lazy 化只降 entry、不降總 raw；真正減總量要換套件用法（LazyMotion，W9-18）。
