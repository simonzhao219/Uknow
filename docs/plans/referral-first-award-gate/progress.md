# 推薦獎勵剩餘缺口：首次發獎閘門 實作進度

<!-- plans-keep: 第 9 波 S9 三段式鷹架；退場條件＝實作 PR 收尾時與 plan.md 一起刪除 -->

分支:`feature/referral-first-award-gate`
規劃書:`./plan.md`|審查:`./review.md`(P0 須全數處置才可開工)

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 首次發獎閘門 | ✅ 綠（CI 716＋heal fixture 03937090 後 717 passed，B2／B3 綠） | b04afabf、4befde1d | 12ed7135 |
| 2 | 被擋告警與去重 | ✅ 綠（併循環 A） | b04afabf、4befde1d | 12ed7135 |
| 3 | repair 後仍缺推薦碼 → error 告警（Q4＝維持擋） | 🟡 綠燈待 CI（循環 B；紅燈 CI 717 passed／2 failed 斷言紅） | f03ae089 | 見 git log |
| 4 | U4 防線 | ➖ 取消（業主 15:16 UTC：不做） | | |
| 5 | 規格書／手冊同步 | 🟡 隨循環 B 綠燈提交 | — | 見 git log |

## 目前位置與下一步

循環 A 綠（12ed7135）、heal-lock-split fixture 校正（03937090）、循環 B 紅燈 f03ae089（CI 斷言紅 2 案）→ 循環 B 綠燈＋文件已提交，等 CI。
綠了收尾：`npm run check:full` → `/review-implementation` → 清理規劃檔 → PR 內文 → 回報主 session（合併前派獨立審查，W9-6）。

## Blockers(逃生口紀錄)

- 2026-12-06 循環 A 綠燈 12ed7135 CI `716 passed | 1 failed`：既有 `heal-lock-split.test.ts`（互鎖）先設推薦人、再把已付款待開通單的 created_at 回溯 1 分鐘（無時點欄位 → 付款時點＝建單時點），閘門正確判「付款後才寫入」。屬 plan §5 同類 fixture、盤點漏列。業主 2026-12-06 16:03 UTC 互動選項「校正 fixture，預期不動」：只把 X、U2 推薦人時點校到建單前，斷言不變。

- 2026-12-06 循環 A 紅燈 b2aaace2：測試 G（閘門擲錯 fail-closed）是測試自身錯——注入的 `create or replace function public.referral_event_gate(uuid, timestamptz, uuid[])` 沒帶參數名，PG 拒絕改參數名（`cannot change name of input parameter "p_user"`）。屬逃生口 2 的測試錯，業主已改為先重審規劃；15:38 UTC 解鎖修正、另起紅燈 4befde1d（CI 斷言紅）。

## 框架摩擦
