<!-- plans-keep: 第 9 波晉升 PR 內文草稿（主 session 12/06 預寫）；退場條件＝晉升 PR 開出後刪除 -->

## 摘要

第 9 波晉升（develop → main）。帶上第 8 波延後的 S5（#548，推薦樹換線實際寫入時點），以及第 9 波已合進 develop 的 10 支 PR。
裁決與進度見 `docs/plans/launch-wave-9/plan.md`（§0 W9-1～25、§8）。**晉升後才合的不在本 PR**：#563（vitest 5）、#564（推薦獎勵首次發獎閘門）。

| PR | 內容 | migration | 合併前審查 |
|---|---|---|---|
| #548 | 推薦樹換線實際寫入時點（第 8 波 S5，W8-11 延至本波） | `20261201000001` | 第 8 波獨立審查（P0 0／P1 0） |
| #555 | S1：SQL 自癒寫 open_failed 後再收斂（R8 P2-1） | `20261206000001` | 獨立審查 P0 0／P1 0，P2 已修 |
| #553 | S2 後端：推薦網絡分頁去重、提領姓名搜尋改內連 | — | 主 session |
| #554 | S3：Radix Esc helper、deploy 記三個 edgeVersion、PayUni 403 印 runner IP | — | 主 session |
| #557 | S4：自癒閘門比照後台（`referral_event_gate` 單一實作） | `20261207000001` | 獨立審查＋複核，P0 0／P1 0 |
| #558 | S7：刪兩個死 422 測試 | — | 主 session |
| #559 | S5：對帳例外告警可收斂、`complete_paid_pending_order` 接 57014 | `20261208000001` | 獨立審查 P0 0／P1 0，P2 已修 |
| #560 | S6：LegalDialog lazy、entry 棘輪下調 | — | 主 session |
| #561 | S6：motion → LazyMotion，總 JS raw 1983.6→1937.9 | — | 主 session |
| #562 | S8：首頁分頁 id 去重、count 對帳 | — | 主 session |
| #565 | dompurify 3.4.17→3.5.1（posthog-js 帶入，audit high） | — | 主 session |

## 流程證據

- 規劃：□ 不適用：晉升 PR，各工項證據在各自 PR
- 規劃審查：各 PR 內文
- 實作審查：金流相鄰（#555、#557、#559）皆獨立 Opus 審查員（W9-6）
- 紅燈 commit(s)：各 PR 內文
- CI：本 PR 的 journey-full（sandbox 模式）＋ ci-ok

## 晉升前核對（主 session 填）

- [ ] 第 8 波 12/07 06:00 UTC 上線後現場已記錄、無擋晉升異常
- [ ] W8-17 正式站資料題 (a)(c)（12/06 15:40：(a) late 0／付款交易內寫入 1——該筆經評估不影響、(c) 0）——開 PR 前重跑：＿＿
- [ ] 4a：正式站 `schema_migrations` 缺 `20261201000001`、`20261206000001`、`20261207000001`、`20261208000001`（預期由整合在 merge 後套用）
- [ ] develop 部署實證：最新 deploy-supabase 「已套用全部 108 支」、Edge v945→v946→v947（12/06 22:23）
- [ ] 核准前正式站 Edge 版本不變（S1 第 8 波機制）；核准後 `/health` sha＋edgeVersion

## 未驗項（彙整）

- #554：PayUni 403 診斷 step 的 grep 條件未對真實 403 報告驗證（等下一次真 403）
- #557：R1／R2 判定與發獎之間毫秒級 TOCTOU（已知限制）；W9-16 殘留列第 10 波
- #559：Supabase 上 service_role 實際 statement_timeout 值未量（不影響修法）
- #548：上線後比對後台推薦樹「無法判定」筆數前後差（W8-17）
- #562：重複列／max_rows 為結構推論，以 vitest 驗證，未在真後端重現

## 偏離規劃說明

W9-17、W9-20 在晉升前空檔加開第二、三批（業主裁），有完成的併入本次；#563、#564 依 W9-22／W9-25 晉升後才合。

## 檢查清單

- [x] 各 PR CI 綠
- [x] 晉升 PR：進行中規劃標「擋晉升」的修正都已合併（無）

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01MQovbEejexCc9yjZAnq9GU
