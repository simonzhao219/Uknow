<!-- plans-keep: 第 10 波 S1 施工鷹架的 rehydrate 起點；退場條件＝/tdd-implement 收尾、PR 合併前與 plan.md 一併刪除 -->

# 推薦王任務續約領獎閘門 實作進度

分支：`feature/referral-king-claim-gate`
規劃書：`./plan.md`｜審查：`./review.md`（P0 須全數處置才可開工）

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 任務續約過閘門（被擋：不發＋告警；正常：照發） | ✅ 綠 | 6d551db4 | 292eff57 |
| 2 | 事後一致性與付款口徑回歸（回歸，非紅綠） | ✅ 綠（本機相關 10 檔 115 passed） | — | 292eff57 |
| 3 | 規格書與 README 同步 | ✅ 綠（spec-drift OK） | — | 見 docs commit |

## 目前位置與下一步

三階段完成；下一步 check:full → /review-implementation → 清理規劃檔 → 開 PR。
本機全套 test:db 681 passed／50 failed，失敗全在 Storage／邀請信／GRANT 類（手工拼的本機 stack 缺 storage、mailpit，CLI 版本預設權限不同），與本改動無關，以 CI api-tests 為準。

## 授權紀錄

業主 2026-12-19 12:35（台北）於本 session 親打 `/tdd-implement referral-king-claim-gate` 並以互動選項答：人審「通過，Q1 要修」、Q2「續約照完成，只擋獎金」、Q4「維持自動補發」、Q5「推薦王另用『確認中』」。tdd-lock 解鎖走 `scripts/tdd-unlock.sh`（check 綠才刪鎖）。

## 偏離規劃說明

- §2.4 被擋條件：規劃偽碼為 `v_gate_reason is not null and v_recipients[1] is not null`；實作改為
  `v_gate_reason = 'gate_error' or (v_gate_reason is not null and v_recipients[1] is not null)`。理由：收獎人查詢本身擲錯時
  `v_recipients` 為 null，照原偽碼會誤判「沒有第 1 代」而走發獎路徑（fail-open）。代價：沒有推薦人的領取者若閘門擲錯，會多一則告警（fail-closed）。
- 情境 9b（改會員資料推薦人後轉 changed_after、自癒不補）未寫專屬測試；changed_after 以「第 1 代 written_at 設未來」覆蓋告警路徑。
- 付款口徑全文斷言放在階段 1 新檔（規劃寫階段 2「併入新檔」，一致）。

- 情境 8「裁補後後台判已發」：測試只斷言手冊第 3 步補發可寫入、同鍵重補撞 23505，未斷言後台判定——推薦資料仍不一致時後台依同一閘門
  必為「無法判定」，plan 這句的前提不成立（只有資料修好後才會判已發，該路徑由 Q4 測試覆蓋）。實作審查 R-P1 指出，於此補記。
- 實作審查補測（非紅綠，行為已實作）：無推薦人＋收獎人查詢擲錯 → gate_error 告警（鎖住上述 fail-closed 偏離）；claim 口徑告警去重且不被同 source 發獎失敗告警吞掉。
- 未補測（記錄供審）：精簡版（degraded）告警路徑；付款口徑 changed_after 原因句全文（人工比對與基準逐字等價，三位審查員各自確認）。

## 既有測試改動清單

- `referral-reward-failure-alert.test.ts`：任務續約發獎失敗案撈告警加 `context->>'kind' is distinct from 'reward_gated'`（排除式；該案閘門放行、不會產生 reward_gated，與正面指定等價）。斷言未動。
- 其餘 `referral-first-award-gate`、`claim-cascade-reward`、`claim-cascade-repair`、`referral-king-reward`、`default-referrer`：**無改動**；fixture 上游鏈皆經真實付款建邊，會員資料推薦人＝推薦邊，本機 115 passed。

## Blockers（逃生口紀錄）

## 框架摩擦
