# 後台推薦樹：換線實際寫入時點 實作審查報告

<!-- plans-keep: S5 鷹架；退場條件＝/tdd-implement 收尾刪除 -->

審查對象：`feature/referral-rewire-written-at` 相對 origin/develop（至 14959745）。四個 fresh-context reviewer 平行審；本檔只彙整、不改判。

## 審查結論

| 視角 | P0 | P1 | P2 | 無缺口面向 |
|---|---|---|---|---|
| 系統 | 0 | 0 | 2 | 觸發器、回填、disable/enable、evaluate_event 唯一差異、正式站 migration 安全、新舊 Edge×DB、README SQL |
| 架構 | 0 | 1 | 4 | migration 慣例、測試命名分層、回填驗證、前端位置、授權改測試的紀錄 |
| UI/UX | 0 | 0 | 2 | 文案逐字對 plan、顯示條件、色彩語意、用語、360px 換行、三態、a11y |
| 需求 | 0 | 3 | 3 | 規格書溯源、範圍未蔓延、已記錄偏離 |

## 發現清單（去重後）與處置

### P1
1. **〔plan §1 情境 3、§5 階段 3〕3a／3b／3c 三條首購預設推薦人路徑沒有各自測試，未記偏離**（架構、需求）
   → **已修**：補三案走真函式——付款內套用（`process_successful_payment`）、repair 事後補套（`repair_orphaned_payments`）、照 README 手動補綁後自癒。
   另以「拿掉本人豁免的天真述詞」暫套一次：本人相關 5 案全紅、正確述詞全綠，證明測試守得住。
2. **〔plan §2.2〕「recipients 含 p_user 一案」未做，未記偏離**（架構、需求）
   → **記偏離**：`referral_award_chain` 遇到收獎者＝付款人即 `stop_reason='cycle'`、`recipient_id=null`（`20261116000001:44-55`），
   p_recipients 不可能含付款人，案例不可造；既有「沒有推薦人與成環 → cycle_stopped」案已釘住成環停發。
3. **〔§1 情境 2、4〕情境 2 斷言不到位、情境 4 無測試**（需求）
   → **已修**：本人晚到案加斷言第 1 代 expected＝actual；新增「晚到換線之後的付款 → 第 2 代照常判定給新推薦人」。

### P2
4. progress.md「目前位置」過時、Blockers 段錯位（系統、架構、需求）→ 收尾刪檔前已更新。
5. Badge 改用 `whitespace-normal`、換線說明併成 `<span>`（架構、UI/UX）→ progress 已記，PR「偏離規劃說明」另寫。
6. migration 檔頭寫 W8-12～17、plan 本文只到 W8-16（架構）→ PR 內文補 W8-17 內容。
7. 行動指引 `flex items-center` 多行時圖示不貼第一行（UI/UX）→ **不修**：總 JS raw 餘裕約 10 B，`mt-0.5` 就會超標；記殘留。
8. 測試以自寫的 disable→select→enable 序列驗回填，沒驗 migration 那三行本身（需求）→ plan §2.3 已接受；以 `supabase db reset` 從頭套用成功＋主 session 在 develop 抽查 updated_at 為實證。
9. §7 殘留（自癒閘門不看 written_at、推薦邊無時間戳、回填偏不保守、migration 窗口、換線紀錄既有行為）須寫進 PR（系統、需求）→ PR 內文殘留清單。
10. 360px 截圖附 PR（需求）→ 截圖在雲端容器內，PR 寫明自查結果與 harness 作法。

## 需人工裁決

無。第 7 項不修是因 bundle 預算（W7-12），若要修需主 session／業主授權總 JS raw。
