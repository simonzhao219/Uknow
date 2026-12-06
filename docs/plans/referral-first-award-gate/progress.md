# 推薦獎勵剩餘缺口：首次發獎閘門 實作進度

<!-- plans-keep: 第 9 波 S9 三段式鷹架；退場條件＝實作 PR 收尾時與 plan.md 一起刪除 -->

分支:`feature/referral-first-award-gate`
規劃書:`./plan.md`|審查:`./review.md`(P0 須全數處置才可開工)

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 首次發獎閘門 | 🟡 綠燈待 CI（循環 A） | b04afabf、4befde1d | 見 git log |
| 2 | 被擋告警與去重 | 🟡 綠燈待 CI（併循環 A） | b04afabf、4befde1d | 見 git log |
| 3 | repair 後仍缺推薦碼 → error 告警（Q4＝維持擋） | ⬜ 未開始 | | |
| 4 | U4 防線 | ➖ 取消（業主 15:16 UTC：不做） | | |
| 5 | 規格書／手冊同步 | ⬜ 未開始 | | |

## 目前位置與下一步

循環 A 紅燈（rebase 後 hash）：b04afabf（CI 710 passed／5 failed）、4befde1d（CI 712 passed／5 failed，5 案皆 AssertionError；B2／B3 與既有
「changed_at 記付款時點」各案在現行碼綠）。綠燈 migration `20261209000001` 已提交，等 CI；綠了進循環 B（驗收 H＋repair 缺碼告警＋文件）。

## Blockers(逃生口紀錄)

- 2026-12-06 循環 A 綠燈 12ed7135 CI `716 passed | 1 failed`：既有 `heal-lock-split.test.ts`（互鎖）先設推薦人、再把已付款待開通單的 created_at 回溯 1 分鐘（無時點欄位 → 付款時點＝建單時點），閘門正確判「付款後才寫入」。屬 plan §5 同類 fixture、盤點漏列。業主 2026-12-06 16:03 UTC 互動選項「校正 fixture，預期不動」：只把 X、U2 推薦人時點校到建單前，斷言不變。

- 2026-12-06 循環 A 紅燈 b2aaace2：測試 G（閘門擲錯 fail-closed）是測試自身錯——注入的 `create or replace function public.referral_event_gate(uuid, timestamptz, uuid[])` 沒帶參數名，PG 拒絕改參數名（`cannot change name of input parameter "p_user"`）。屬逃生口 2 的測試錯，業主已改為先重審規劃；15:38 UTC 解鎖修正、另起紅燈 4befde1d（CI 斷言紅）。

## 框架摩擦
