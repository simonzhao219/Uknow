# 推薦獎勵剩餘缺口：首次發獎閘門 實作進度

<!-- plans-keep: 第 9 波 S9 三段式鷹架；退場條件＝實作 PR 收尾時與 plan.md 一起刪除 -->

分支:`feature/referral-first-award-gate`
規劃書:`./plan.md`|審查:`./review.md`(P0 須全數處置才可開工)

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 首次發獎閘門 | 🔴 紅燈（循環 A，待 r2 重審後續作） | b2aaace2 | |
| 2 | 被擋告警與去重 | 🔴 紅燈（併循環 A） | b2aaace2 | |
| 3 | repair 後仍缺推薦碼 → error 告警（Q4＝維持擋） | ⬜ 未開始 | | |
| 4 | U4 防線 | ➖ 取消（業主 15:16 UTC：不做） | | |
| 5 | 規格書／手冊同步 | ⬜ 未開始 | | |

## 目前位置與下一步

plan r3（r2 重審後全文改寫）已交主 session；等業主在本 session 親打 `/tdd-implement`。續作：`scripts/tdd-unlock.sh` 解鎖 → 修測試 G（注入函式要帶原參數名
`p_user, p_at, p_recipients`）、補驗收 B2／B3 → 新紅燈 commit 推 CI → 綠燈寫 migration（三支函式見 plan §2）。

## Blockers(逃生口紀錄)

- 2026-12-06 循環 A 紅燈 b2aaace2：測試 G（閘門擲錯 fail-closed）是測試自身錯——注入的 `create or replace function public.referral_event_gate(uuid, timestamptz, uuid[])` 沒帶參數名，PG 拒絕改參數名（`cannot change name of input parameter "p_user"`）。屬逃生口 2 的測試錯，業主已改為先重審規劃；續作時解鎖修正、另起紅燈。

## 框架摩擦
