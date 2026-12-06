# 自癒閘門看上游與實際寫入時點 實作審查報告

<!-- plans-keep: 第 9 波 S4 施工鷹架；退場條件＝PR 合併前收尾刪除（結論摘要貼進 PR 內文） -->

審查對象：實作 diff（`feature/self-heal-upstream-gate` 對 `origin/develop`，head eb6c9efd）。四個 fresh-context reviewer 平行審查，日期 2026-12-06。
彙整時只去重、排序，不改判。reviewer 都沒有 DB，紅綠以 progress.md 記載的 CI 結果為準。

## 審查結論

| 視角 | P0 | P1 | P2 | 無缺口面向 |
|---|---|---|---|---|
| 系統 | 0 | 1 | 3 | 三支函式與基準逐條同義、判定順序、權限、版號與基準鏈、冪等 |
| 架構 | 0 | 1 | 3 | 單一實作、migration 慣例、測試命名與放置、文件不重複、README「五節」計數 |
| UI/UX | 0 | 0 | 2 | 後台回傳 jsonb 形狀與 8 個鍵不變，前端不受影響 |
| 需求 | 0 | 0 | 3 | 情境 1～11 都有對應、無範圍蔓延、規格書措辭 |

必答「實作有沒有偏離 plan」：SQL 本體沒有偏離。測試與文件有兩處未記錄的偏離，見 P1-1、P2-2，已補記進 progress。

## 發現與處置

### P1

1. **〔plan §5 階段 1〕缺「anon、authenticated 回 42501」的直接測試**（系統、架構合併）
   - 處置：補一案 DB 測試，用 `has_function_privilege` 斷言兩支新函式對 anon、authenticated 都沒有執行權。
   - `security-definer-grants.test.ts` 的白名單比對另外反向守住。
   - 不走 rpc，偏離已記入 progress。

### P2

1. **〔系統〕`completed_at` 為 null 的 completed 單，在新閘門下整筆被擋**
   - 舊閘門在付款人 `changed_at` 為 null 時放行；新規則是 p_at 為 null 即 `changed_after`，與後台一致，也與 plan §2 相符。
   - schema 沒有 NOT NULL 保證，但 `process_successful_payment` 開通時一律寫 `completed_at = v_paid_at`。
   - 方向是只多擋、不多發。〔需人工裁決〕要不要請主 session 代跑一次兩站的計數。
2. **〔架構〕README 函式表把兩支新函式合成一列（plan 寫各一列）**：保留合併，偏離已記入 progress。
3. **〔架構〕README〈補寫推薦連結〉「只看第 1 代缺漏」不精確**（既有句子）
   - 處置：改為「沿推薦邊找第 2、3 代缺漏，這位會員的邊缺列就找不到」。
4. **〔UI/UX〕〈補發漏發獎金〉第 1 步 SQL 註解「見下面三節」**：新增〈補建推薦碼〉後改為列出四個段名。
5. **〔UI/UX〕〈補建推薦碼〉沒提示「通常是閘門擋下、三代獎金也不會補」**：已補一句。
6. **〔系統〕成環豁免案對判定順序的鑑別力有限**：progress 已記錄（對 stub 無鑑別力），不另造案。
7. **〔需求〕開放問題 9（同一付款人 T1 補綁後 T2 被擋）沒有另立測試**：progress 已記錄理由（謂詞與階段 2 第一案相同）。PR 偏離說明會再寫一次。
8. **〔需求〕情境 1「第 1 代也缺一併不補」只靠一案**：知悉即可，不需動作。
9. **〔系統、架構、需求〕progress.md 紀錄過期**（r2、hash 未填）：已更新。

## 需人工裁決

- P2-1：要不要代跑以下計數確認現存筆數（預期 0）：

  ```sql
  select count(*) from payment_orders where status = 'completed' and completed_at is null;
  ```

- 合併前確認 CI 全綠，特別是 `admin-referral-tree-db.test.ts`：情境 9「後台判定不變」完全靠這支測試守住。
