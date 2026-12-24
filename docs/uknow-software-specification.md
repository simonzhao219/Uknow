# Uknow 軟體規格書

> **文件定位**：本文件是**需求與業務規則的單一事實來源**。`/plan-feature` 的規劃書、
> `plan-reviewer-requirements` 的審查都以此為溯源對象——規劃書對不到本文件章節、
> 又沒列入「開放問題」的功能斷言，一律視為腦補需求。
>
> **與程式碼的分工**：本文件描述「規則是什麼」；程式碼與測試描述「怎麼做到」。
> 兩者衝突時**以程式碼為準並回頭修本文件**——文件失真比沒有文件更糟。
> 各節標註 `〔實作〕` 的行給出對應檔案，供查證與回填。
>
> **會變的數字不寫死在文件**：獎金額度與推薦王門檻的執行期真相是資料表
> `reward_config`（見 §8.1）。本文件寫出的是**現值**，調參時以資料表為準。
>
> **本文件有機械把關**：`scripts/check-spec-drift.py`（接在 framework-check 軌）
> 會把可驗證的事實與程式碼逐條對上——業務常數、§3 路由表、狀態機與分類列舉、
> 以及本文件引用的檔案路徑。改了程式碼沒同步這裡，CI 會紅；**改這裡的措辭
> 導致檢查器抽不到值，CI 也會紅**（抽不到就當通過，等於閘門靜默失效）。
> 調整相關段落的寫法時，請一併更新該腳本的抽取式。

---

## 1. 專案概述

### 1.1 產品定位

Uknow 是**專業服務媒合平台**：訪客可公開瀏覽、搜尋服務提供者；使用者註冊、
完善個資、支付年費成為會員後，可刊登自己的服務、參與三代推薦獎勵、完成任務
累積點數並申請提領。含管理後台與金流串接。

### 1.2 技術棧

| 層 | 技術 |
|---|---|
| 前端 | React 18 + Vite + TypeScript、Tailwind v4、shadcn/ui（Radix）、React Router |
| 狀態管理 | React Context（`App.tsx` 的 `UserContext`），無 Redux/Zustand |
| 後端 API | 單一 Supabase Edge Function（Deno + Hono）`supabase/functions/api/index.ts` |
| 資料庫 / 認證 / 儲存 | Supabase（PostgreSQL + Auth + Storage） |
| 金流 | **PayUni（統一金流）** |
| 前端部署 | Cloudflare Pages |

### 1.3 設計原則

- **行動優先**：使用者幾乎都在手機上（LINE 內建瀏覽器佔比高），手機瀏覽器
  是主要優化目標；桌面為次要但完整支援。
- **單一真相來源（SSOT）**：每個事實只存一次，能算出來的即時算，不另存快取
  欄位（詳見 `supabase/README.md`）。
- **響應式 + 觸控友善**：設計準則見 `docs/ui-ux-guidelines.md`。

---

## 2. 系統架構

### 2.1 使用者角色

| 角色 | 能做什麼 |
|---|---|
| **訪客** | 瀏覽/搜尋服務提供者、查看詳情、註冊登入、閱讀條款與規則頁 |
| **會員（會籍有效）** | 刊登管理、推薦系統、任務、獎勵與提領、掃碼驗證其他會員的身分（§13.1） |
| **會員（會籍失效）** | 可登入，但會籍限定功能被導向續約；刊登隱藏、不可提領。**獎勵頁例外**：可讀（見 §5 的「保留不歸零」），頁首常駐續約提示，提領動作仍擋 |
| **註冊中（尚未成為會員）** | 有帳號，且資料未齊（不論是否訂閱過、是否為管理員，一律算註冊中，會被導去完善資料頁），或從未訂閱過且首購未完成（含已付款待開通）。不可用會員區；頁首只有「登出」，離開註冊頁面時多一顆「繼續完成註冊」（已付款待開通為「查看開通進度」）。頁首登出與完善資料頁的「稍後註冊」是同一個動作：不刪帳號，已送出的資料保留、下次登入接回原步驟；未送出的完善資料草稿隨登出清除。註冊中要刪除帳號請聯繫客服 |
| **管理員** | 會員管理、提領審核、系統公告 |

頁首從第一個畫面起就依本機記住的登入狀態畫對應版本，不先閃「登入／立即刊登」。仍會看到一次訪客版頁首的情形：
本機沒有記住登入狀態（在這個瀏覽器第一次登入——LINE 內建瀏覽器與一般瀏覽器各自記，各算一次；清過瀏覽資料；Email 連結第一次開在首頁），又不在註冊頁面上。記住之後同一個瀏覽器再開就不會閃。

讀取會員資料暫時失敗（伺服器錯誤、斷線、逾時）時不會被登出（§5.3）：會員頁面停在原處顯示「網路不穩，正在重新連線」與「重試」「登出」，頁首依本機記住的登入狀態畫；
本機沒有記住登入狀態時頁首右側保持空白，直到重新連上（首頁等公開頁面也是如此，不另外提示）。

〔實作〕`src/utils/authView.ts`（頁首版本決策）、`src/hooks/useAuthBootstrap.ts`（本機提示的讀寫）、`src/utils/registrationFlow.ts` 的 `isFirstTimeFunnel`。

### 2.2 前後端分工（混合模式）

- **瀏覽、讀取與刊登的簡單寫入** → 前端 supabase-js 直連，RLS 保護。
- **個人資料、餘額與複雜寫入**（付款、發獎勵、對帳補償）→ Edge Function 以 service_role
  執行。`authenticated` 對 `profiles` 沒有任何 UPDATE 權限，個人資料只能經 Edge Function 寫入。
- **認證 / Session** → 交給 supabase-js 內建（自動 refresh token）。
- 前端所有 API 呼叫一律走 `src/utils/apiClient.ts`（自動附 token、處理 session 過期）。

---

## 3. 路由與存取控制

〔實作〕`src/App.tsx`、`src/components/{ProtectedRoute,RequireMembershipRoute,AdminRoute}.tsx`

| 路由 | 頁面 | 存取層級 |
|---|---|---|
| `/` | 首頁 / 服務提供者目錄 | 公開 |
| `/service-providers/:id` | 服務提供者詳情 | 公開 |
| `/login`、`/register` | 登入 / 註冊 | 公開 |
| `/auth/verify-otp` | OTP 驗證碼 | 公開（流程中） |
| `/forgot-password`、`/auth/reset-password` | 忘記 / 重設密碼 | 公開 |
| `/terms-of-service`、`/listing-plans`、`/business-manual`、`/participation-contract`、`/referral-reward-rules`、`/referral-reward-contract` | 條款 / 方案 / 事業手冊 / 參加契約書 / 推廣獎勵規章內容頁（`/referral-reward-contract` 是舊 slug，轉址到 `/participation-contract`） | 公開 |
| `/auth/complete-profile` | 完善個資 | 登入 |
| `/payment/checkout`、`/payment/result` | 結帳 / 付款結果 | 登入 |
| `/dashboard` | 會員儀表板 | 登入 + 會籍 |
| `/dashboard/qr` | 我的 QR（邀請好友／會員驗證碼／掃描驗證三分頁） | 登入 + 會籍 |
| `/service-providers` | 刊登管理 | 登入 + 會籍 + featureFlag |
| `/service-providers/create` | 新增刊登 | 登入 + 會籍 + featureFlag |
| `/service-providers/edit/:id` | 編輯刊登 | 登入 + 會籍 + featureFlag |
| `/referrals` | 推薦網絡 | 登入 + 會籍 + featureFlag |
| `/tasks` | 任務中心 | 登入 + 會籍 + featureFlag |
| `/rewards` | 獎勵回饋 / 提領 | 登入 + 會籍 + featureFlag |
| `/admin` | 管理後台 | 管理員 |
| `/admin/verify` | 舊路徑，轉址至 `/dashboard/qr?tab=scan` | 公開（純轉址，不再單獨守門；守門在目的地） |
| `*` | 未匹配路由導回首頁 | — |

> 本表的第一欄由 `scripts/check-spec-drift.py` 與 `src/App.tsx` 的
> `<Route path>` 做**集合對照**——多一條、少一條、拼錯都會讓 framework-check
> 變紅。因此路由請逐條列出，不要用「（+ /create、/edit/:id）」這類簡寫。

**首頁的返回與重新進入**：只有瀏覽器「返回」回到首頁時還原先前的搜尋、篩選與捲動位置；點 logo、導覽列「首頁」或其他方式進入都是乾淨首頁。
人已在首頁時再點 logo／「首頁」＝清空搜尋與全部篩選並捲回頂端。〔實作〕`src/components/HomePage.tsx`、`src/utils/homeListingsCache.ts`

**首頁排序規則**：未取得定位時依刊登時間由新到舊。取得定位後依「區級距離」排序：以使用者座標反查最近的區中心作為所在區（近似，非行政區判定）；服務區含所在區的刊登排最前，其餘依各刊登「最近的服務區中心」距離由近到遠，同分維持由新到舊；刊登寫「全區」或服務區為空＝該縣市每一區都服務。已授權定位者冷載入首頁時最多等約 1.5 秒取得座標再顯示；拿不到、太慢或尚未授權時先顯示最新，座標回來後以動畫重排（尊重減少動態偏好）。返回首頁時有快取座標就不重排。使用者座標只留記憶體，不上傳、不存 storage。〔實作〕`src/components/HomePage.tsx`、`src/utils/listingDistanceOrder.ts`（`nearestDistrict`、`sortByDistance`）、`src/utils/homeListingOrder.ts`、`src/utils/flipReorder.ts`、`src/utils/homeReorder.ts`

**區中心座標的資料來源**：`src/utils/districtCentroids.ts`（368 區，動態載入的獨立 chunk）由 `scripts/gen-district-centroids.py` 自內政部地政司「鄉鎮市區界線(TWD97經緯度)」版本 1140318 產生（政府資料開放平臺資料集 7441，政府資料開放授權條款－第 1 版，可商用、可製作衍生物，須顯名）。顯名聲明：內政部地政司 2025 鄉鎮市區界線(TWD97經緯度) 1140318，依政府資料開放授權條款（https://data.gov.tw/license）釋出。每區取多邊形質心，座標取小數 3 位。區名與界線資料一致（屏東縣「南州鄉」），無別名對應。

**刊登詳情頁的換篇**：從首頁點進詳情頁時，凍結點擊當下首頁畫面上的順序（含搜尋、篩選、排序結果），詳情頁可左右滑、點「‹ ›」或在桌機按 ←／→ 切換上一篇／下一篇，標題列顯示「n/N」；照片輪播滑到頭尾再滑會接著換篇。手指在照片以外的區域水平拖動時內容跟著手指位移（半阻尼，上限約視窗寬的三分之一；去向沒有鄰居時阻尼加重），放開達到滑動門檻才換篇，否則彈回；換篇後新內容從去向的對側淡入滑入，按鈕與鍵盤換篇同樣有這段進場（沒有跟手）；偏好減少動態時不位移、不淡入，換篇結果與播報不變。邊緣保護區、按鈕與連結、橫向可捲動區域、多指與選字時不啟動跟手。換篇手勢的程式載入失敗時，頁面與「‹ ›」按鈕照常，只少了滑動與鍵盤。換篇用取代式導覽，歷史只留一筆，按一次返回就回首頁；有換過篇時，返回首頁會把最後看的那張卡捲到中央，沒換過維持離開前的捲動位置。直接輸入網址、重新整理、從其他入口進詳情頁時沒有換篇脈絡，不顯示任何換篇介面。〔實作〕`src/utils/browseContext.ts`、`src/utils/homeListingsCache.ts`、`src/components/ServiceProviderDetail.tsx`、`src/components/listing/BrowseNav.tsx`、`src/utils/swipeIntent.ts`、`src/utils/browseDrag.ts`、`src/hooks/useBrowseNav.ts`、`src/components/listing/BrowseGestures.tsx`

**守衛語意**

- `ProtectedRoute`：未登入導向 `/login`；可帶 `featureRequired` 檢查功能旗標。
- `RequireMembershipRoute`：只放行 `active`；`expired` 導向 `/payment/checkout` 續約，
  付款開通中導向 `/payment/result`——「付款開通中」＝非 active 且有一張已收到 PayUni 成功
  回應的待開通訂單，首購與續費者一視同仁（續費者付了款卻卡單，也不會被送回結帳頁重付）。
- `AdminRoute`：非管理員擋下。
- `FeatureContext`：功能旗標，**目前為前端全開啟 stub**，尚無後端來源。

> 路由命名為 kebab-case（`/service-providers`）。

---

## 4. 會員與註冊系統

### 4.1 註冊流程（四步）

進度由後端即時算出的 `registrationStep`（0→3）驅動，不存在前端記憶體。
〔實作〕`effective_registration_step`、`src/utils/registrationFlow.ts`

| Step | 名稱 | 內容 |
|---|---|---|
| **0** | Email 檢核 | 輸入 Email，`/auth/check-email` 只回 `{ exists }`。已存在導向登入；不存在進 Step 1。無驗證端點，per-IP 限流：同一 IP 在 5 分鐘內最多 60 次（固定窗口；`bump_rate_limit`，fail-open），超過回 429（上限為現場活動共用 Wi-Fi 而放寬） |
| **1** | 帳號建立 | 設定密碼 → 寄送 **6 位數 Email 驗證碼（OTP）**，驗證通過才算建立 |
| **2** | 資料完善 | 填寫身分資料與（選填）推薦碼 |
| **3** | 支付年費 | 跳轉 **PayUni** 支付 **$1,200**；付款成功**不允許退款**；電子發票由 PayUni 代開（買方在支付頁填寫載具/統編，本系統不保存發票資料）；付款結果頁只顯示遮罩卡號與到期日、不顯示銀行（PayUni 的 `AuthBankName` 是收單行，`CardBank` 只是發卡行代碼且無名稱） |

完成註冊當下即時更新：推薦關係、組織圖、任務計數、獎勵入帳、訂閱效期。

**邀請信入口**：從 Email 邀請信的連結（`/register?invite=<token>`，§7.1）進來的人跳過 Step 0，
直接到 Step 1 的設定密碼畫面（Email 帶入、唯讀；畫面不顯示推薦人或推薦碼）；設好密碼即完成
Step 1（同一次呼叫完成 email 驗證，不寄驗證碼），登入後到 Step 2，推薦碼已帶入並驗證、仍可修改。
已登入者點連結只提示「你已登入」、不帶入推薦碼。

**邀請連結（`?ref=`）／QR 的推薦碼帶入**：碼暫存在瀏覽器，撐過 Step 0 → OTP → Step 2，於完善資料頁自動帶入並驗證。
待帶入推薦碼（localStorage）有效 **7 天**，逾期或舊格式一律作廢；註冊完成、使用者主動登出、
已完成註冊者登入確認時清除（不掛 SIGNED_OUT，避免誤刪訪客剛存的碼）。
〔實作〕`src/utils/referralInvite.ts` 的 `PENDING_REFERRAL_TTL_DAYS`

邀請建立的帳號在設定密碼前是空殼（§7.1）：
這段期間以同一 Email 走 Step 0 會被導向登入，要用信中連結或「忘記密碼」設定密碼。
〔實作〕`src/components/AuthPage.tsx` 的邀請模式、`src/hooks/useInviteAccept.ts`、`src/utils/registrationFlow.ts` 的
`resolveInviteEntry`／`classifyInviteAcceptError`

**註冊完成後的資料鎖定**：`effective_registration_step` = 3（存在已完成付款的訂單）後，
Step 2 的身分資料（姓名、身分證字號、生日、手機）與推薦人不可自助修改——
`POST /auth/register` 回 403「註冊已完成，資料變更請聯繫客服」，資料不變。變更由客服辦理：
姓名依事業手冊 2-3-1／2-3-2 書面申請、提供證明並經書面同意；身分證字號的變更等同轉讓
經營權，依 2-3-3 書面申請並經書面同意；手機、生日與推薦人經客服辦理。尚無已完成付款
訂單者（含付款失敗重試）可由結帳頁「編輯」回到 Step 2 重填；付款已被 PayUni 接受但尚未
開通（訂單 pending）視同付款前，開通後才鎖定。檢查與寫入和付款完成共用同一把 `profiles`
列鎖，付款進行中送出的重填會等付款完成後被拒。推薦人在註冊完成後唯一的自助變更路徑是
續費選新約（§6.2、§7.4），且在該張新約單付款成功時才生效。收款銀行資訊不在此限（每次提領申請時提供，§10.4）。
〔實作〕`register_profile`（`20261017000004_register_profile_payment_lock.sql`）、
`resolveProfilePageRedirect`

### 4.2 Step 2 的欄位規則

| 欄位 | 規則 |
|---|---|
| 推薦碼（選填） | 驗證存在且推薦人未停權；前端即時查詢並顯示推薦人**真實姓名**。查詢端點 `GET /referrals/validate/:code` **需登入**（無 token 回 401）；同一使用者在 5 分鐘內最多查 10 次、24 小時內最多查 50 次（固定窗口，自該窗口第一次請求起算；依序計數，被 5 分鐘窗口擋下的請求不計入 24 小時額度；`bump_rate_limit`，fail-open），超過回 429 `rate_limited`；查詢本身失敗回 503，不偽裝成查無此碼；回應只有推薦人姓名與刊登名、不含任何 id；停權推薦人與查無此碼回應同形；底層 RPC `validate_referral_code` 只給 service_role，不經 PostgREST 對外。推薦碼是流水號，這道防線把枚舉面從匿名降到需登入＋限流：單一帳號受上述額度限制，多開帳號則線性放大，總量受註冊速率（Email OTP 寄信配額）限制。送出資料時（`POST /auth/register`）後端以同一支 `validate_referral_code` 再驗一次：查無、推薦人停權、碼已失效一律 400「推薦碼不存在或已失效」（同形），填自己的碼 400，查詢本身失敗 503 `REFERRAL_CHECK_UNAVAILABLE` 且不寫入——不把查不到當成沒填碼（付款時會被預設推薦人覆寫）；前端遇 400 把錯誤標在推薦碼欄位並撤銷已驗證狀態。付款前可重填，註冊完成後鎖定（§4.1） |
| 真實姓名 | 用於提領時**人工**核對身分（`request_withdrawal` 只驗身分證字號，不比對姓名）；付款前重填時，推薦網絡等以 User ID 關聯的介面即時反映；獎勵明細的被推薦人姓名為發獎當下快照，不連動（`20260719000001`）。**格式驗證**分兩模式，預設中文：中文模式限中文字元＋恰好 0 或 1 個半形空格（兩邊各至少 2 字）、上限 10 字；外文模式限英文字母＋單字間單一半形空格、每字首字母大寫、上限 50 字。兩模式皆不接受標點與數字——身分證上的間隔號（原住民漢字音譯、新住民歸化漢名）在輸入當下自動轉為半形空格。前端依切換鈕嚴格把關、後端採兩模式聯集（模式旗標無安全價值，見〔實作〕）。寫入路徑收斂到 Edge Function（authenticated 對 `profiles` 沒有任何 UPDATE 權限，`handle_new_user` 不從 metadata 帶入姓名） |
| 身分證字號 | `profiles.national_id`。註冊完成後變更等同轉讓經營權，須書面申請並經書面同意（事業手冊 2-3-3）。⚠️ **唯一性檢核尚未實作**（見 §14 已知落差） |
| 生日 | 限 18 歲以上 |
| 手機號碼 | 格式驗證 |

### 4.3 可恢復性要求

註冊、付款、重設密碼、提領皆屬「連續多步流程」，必須滿足
`docs/multi-step-flow-recovery.md` 的**四條可恢復性契約**（狀態可查詢、
每步可重入、錯誤分可復原與否、有副作用的復原需身分證明）。新增多步流程
的 PR 逐條對照確認。

---

## 5. 帳號狀態與權限

會籍狀態為**兩態**，由訂閱日期即時算出（`user_account_status`），
不存狀態欄位。**無寬限期**——到期即失效。
〔實作〕`supabase/migrations/20260721000001_remove_grace_status.sql`

| 狀態 | 觸發條件 | 刊登顯示 | 推薦功能 | 獎勵收益 | 提領 | 任務 |
|---|---|:---:|:---:|:---:|:---:|:---:|
| **訂閱中 (active)** | 付款成功且 `now() <= end_date` | ✅ 顯示 | ✅ 可推廣 | ✅ 正常領取 | ✅ 可提領 | ✅ 持續進行 |
| **完全失效 (expired)** | `now() > end_date` | ❌ 隱藏 | ✅ 碼仍有效 | ✅ 保留不歸零 | ❌ 不可 | 保留不歸零 |

一次性年費、無自動續扣，因此沒有「續扣」可停——不續約即到期失效。

### 5.1 失效狀態的詳細語意

- **允許登入**，僅會籍限定功能被導向續約。
- **點數與任務進度保留、不歸零**——僅「不可提領」。續訂恢復 active 後即可再提領。
  刻意的溫和設計：不銷毀已賺點數，利於稽核與信任。
- **失效期間仍持續入帳**：推薦獎勵綁「下線付款事件」、不檢查上線狀態，
  故失效上線在下線付款時仍照常獲得獎勵。累積點數在恢復 active 前不可提領
  ——這也構成續訂誘因。
- **推薦碼不作廢、仍可被使用**：失效不改變 `referral_codes.status`，該碼仍可被
  新用戶驗證、推薦關係照常建立。組織圖節點保留（標記 Inactive），下線不斷開。
- 續費雙模式（§6.2）**不因過期多久而改變**：續約（extend）永遠可選——
  一筆一年從原到期日隔天接續，過期越久需補繳的筆數越多；新約（fresh）
  從付款日起算、可換推薦人，但會**清空帳本**（沖銷列見 §8.4、任務歸零
  見 §9.2）——「保留不歸零」說的是失效狀態本身，選新約是使用者主動
  放棄原帳本的例外。

### 5.2 停權（suspended）是正交的第二軸

`suspended` 是 admin 手動設定的 `profiles.suspended_at`，與會籍狀態
（由訂閱日期算）是**正交兩軸**——會籍本體仍只有 active/expired 兩態。

- **效果**：凍結金錢／福利相關動作——刊登可見、提領、領取免費續約 credit、付款皆擋。
- **付款**：結帳頁對停權者顯示與會員區相同的「帳號已停權」說明、不給付款鈕；`POST /payuni/prepare`
  在任何寫入之前回 403 `ACCOUNT_SUSPENDED`、不建單（建單函式在 `profiles` 列鎖內再查一次）。
  建單後、付款途中才被停權的，付款成功照常開通（錢已收），並寫 error 告警
  `payment_while_suspended` 交客服處理。
  〔實作〕`SuspendedNotice`、`prepare_payment_order`（`20261111000002`）、`20261111000003`
- **會員區硬鎖**：`RequireMembershipRoute` 的 `suspendedBlocked` 對非管理員的停權
  會員直接顯示「帳號已停權」，不放行任何會員區頁面（含 `allowExpired` 的獎勵頁）。
  本節原本寫的是「不硬鎖、只凍結價值出口」，與守衛實際行為不符——依「程式碼為準」
  更正。後端 `POST /members/verify` 同樣把停權者擋在掃描之外（`deriveNodeStatus`
  把停權放在最前面，所以停權與會籍過期一次涵蓋）。
- 停權會員的**推薦碼不得通過驗證**（`validate_referral_code` 排除停權推薦人）。

### 5.3 守衛順序（三處逐字對齊）

提領（`request_withdrawal`）、領取免費續約 credit（`claim_referral_king_reward`）、
刊登可見（`has_active_subscription`）用**同一把尺**，且守衛順序一致：

1. **停權優先擋** → `error_code 'suspended'`（API 403）
2. **到期再擋** → `error_code 'subscription_invalid'`（API 403）

免費續約 credit 在兩種情形皆維持 `unclaimed`，待解除停權／續訂恢復 active 後
仍可領取；已在 active 狀態領取過的 credit 冪等成功，不因日後停權或到期而翻案。

**一般原則：閘門擋的是「已知不合格」，不是「尚未確認」。** 提領的證件審核守衛
（§10.1 #5a）只擋 `rejected` 而不擋 `pending`，同一條理由——把「還沒輪到審核」
當成不合格，會讓等待本身變成懲罰，而真正的關卡在後面那道人工動作上。

**讀取失敗不是「尚未確認」**：守衛與狀態端點讀不到資料時一律 fail-closed
回 5xx，不放行，也不退化成預設值（「非 active」「沒有提領」「0 點」）。

**登入狀態讀不到不是登出**：帳號資料（`GET /profile`，以及 `/auth/register`、
`/auth/complete-registration` 回傳的同一份資料）的任一讀取失敗——會員資料、會籍、
推薦碼、待付款訂單、註冊進度——回 503 `PROFILE_UNAVAILABLE`，不退化成「不存在」
「已過期」「未付款」；Auth 服務暫時回不來也回 503，只有 Auth 明確判定 token 無效才回 401。
`/auth/register` 的 503 看錯誤碼：`PROFILE_UNAVAILABLE` 代表資料已寫入、只是讀不回，前端接續而不重送；
`REFERRAL_CHECK_UNAVAILABLE` 代表推薦碼暫時查不到、**未寫入**，前端停在原頁、保留草稿，可重送（§4.2）。前端遇 503、逾時
或斷線時停在原頁讓人重試，不導登入頁、不登出；會員資料零列（404，body 帶 `PROFILE_MISSING` 碼）視為帳號資料異常，不帶碼的 404（閘道層、部署壞掉）歸暫時性，
在登入頁說明並提供客服聯絡，不自動登出。系統判定 session 無效時只清除本機登入狀態，
不撤銷其他裝置；其他端點回 401 時先換發 token、再以 `/profile` 確認，確認無效才登出。
例外：換發 token 遇 429 時，Supabase 用戶端會自行移除本機 session 並廣播登出，前端無法視為暫時性，
這種情形會回到登入頁。

---

## 6. 訂閱系統

### 6.1 方案

- **年繳 $1,200**（唯一方案，`YEARLY_PRICE`），**一次性付款、不自動續扣**。
- **續約提醒**：會員中心於**到期前 30 天起**顯示倒數 banner；到期前續訂暫未開放
  （banner 不放「續訂」CTA，見 §14 第 7 列）。
  〔實作〕`src/utils/subscriptionNotice.ts`
  到期前 Email 提醒**尚未實作**（見 §14）。

### 6.2 續約雙模式

〔實作〕`20260716000008_renewal_modes.sql`、`/payuni/prepare`、
`20260802000002_fresh_ledger_forfeit.sql`（fresh 清空）、
`backfillPlan()`（`api/tw-dates.ts` / `src/utils/twDate.ts`，
案例表 `_shared/backfill-cases.ts`）

| 模式 | 適用 | 效期錨點 | 推薦人 | 帳本 |
|---|---|---|---|---|
| **續約（extend）** | 曾訂閱者**永遠可選**，不因過期多久而消失 | 接續**前一筆訂閱到期日的隔天**，一筆一年 | 不變 | 全數保留 |
| **新約（fresh）** | 首購或續費 | 從**付款日**起算 | **付款成功時**換線（註冊完成後唯一的自助換線入口，§4.1；建單只記意圖）；**未填碼＝綁平台預設推薦人**（§7.4） | **清空**（§8.4 `ledger_reset` 沖銷、§9.2 任務歸零） |

**補繳**：extend 的效期算術是字面接續、不做「至少從今天起算」的補救——
算出的效期仍在過去也照給，使用者連續補繳（一筆 NT$1,200 = 一年）直到
迄日回到未來才恢復 active，原週年日因此保留。每一筆補繳各自成一列
`subscriptions`（不做合併訂單），且**每一筆都照常發放三代獎勵**（§8.2）；
任務計數不因老下線補繳 +1（§9.2 pair-history）。結帳頁事前揭露需補繳的
筆數、總額、補完到期日與已過期時長；付款中途離開後從任何入口回來，
都以 `/subscriptions/status` 的 `renewal` 契約（`RenewalInfoSchema`）
接續顯示進度，前端不留自己的進度副本。

**建單的護欄**（續約與新約共通）：曾訂閱者必須選續約或新約，不帶模式建單回 400
`RENEWAL_MODE_REQUIRED`；已有「已付款、待開通」的訂單時不再建單，回 409
`PAYMENT_PENDING_ACTIVATION` 並帶該筆交易編號，前端導去開通中畫面（首購者同樣適用；
一直開通不了的單由客服人工開通）；新推薦碼屬於自己的推薦樹（任何深度）回 400
`REFERRAL_CYCLE`（§7.2）。停權仍優先（403）。

**fresh 的護欄**：存在審核中（`pending`）提領時不可選 fresh（§10.1，
建單 400）；查不到提領狀態或會籍時建單回 500、不建單（§5.3）；選 fresh 前結帳頁揭露將清空的具體數字（點數、累積推薦
人數），送出付款前**一律**二次確認（沒有資產也要確認，因為推薦關係一定會變）——
補繳中途改選 fresh 時另列「已付款項不退還、效期不保留」警語。確認框依資產列出後果，
並說明推薦人會怎麼變：填了別人的碼＝「將改為 {姓名}」、填回現任推薦人的碼＝「維持
{姓名}」、留空且預設推薦人可用＝「將改變」（不揭露預設推薦人，§7.4）、留空且預設推薦人
就是現任推薦人＝「維持不變」（確認框不出現姓名與碼）、留空且預設推薦人
不可用＝同樣「維持不變」（付款時維持原推薦人；與前一態文案、placeholder「目前：{碼}」
完全相同，使用者無從由畫面推論預設推薦人是誰；自動綁定者兩態皆顯示「輸入推薦碼」）；新推薦碼欄的說明與 placeholder 說同一件事
（`/subscriptions/status` 的 `freshDefaultReferrerAvailable` 與 `freshDefaultReferrerIsCurrent`；
預設推薦人在本人推薦樹內時判為不可用，與付款時的環判定一致；「即現任」讀不到時省略該欄，
文案退回前兩種）。句子依讀取 status 當下的狀態寫：之後才成環、或建單前後台換了預設推薦碼，
付款結果可能與句子不同（付款端仍會重驗並告警）。自動綁定預設推薦人的會員手動填回同一個碼時，
句子照填碼規則寫「將改為 {姓名}」——改寫成「維持」會讓人逐碼試出預設推薦人。有可清空的資產時確認鈕為
紅實心，沒有時為流程鈕。

模式由建單時寫入 `payment_orders.renewal_mode`，付款成功當下才據以決定效期
——**不信任前端傳入的日期**。新約的換線意圖（新推薦人、碼、來源：填碼／預設推薦人／
預設不可用而維持原推薦人）同樣只寫在**該張訂單**上，建單不動會員的推薦人；只有
續費者的那張新約單**付款成功**時才換線，棄單後改付續約不會換線。付款當下會重驗
**單上記的**推薦碼（停權或失效；未填碼的單驗的是建單時的預設推薦碼，§7.4）並檢查成環，
任一不過或換線失敗 → 維持原推薦人、帳本照清，
寫 error 告警（`fresh_referrer_invalid`／`fresh_referrer_cycle`／`fresh_referrer_missing`／
`fresh_rewire_failed`；`fresh_referrer_invalid` 對未填碼的單另分「預設推薦碼已更換」與
「預設推薦人機制已停用」）。曾訂閱者的付款若沒有續費模式（prepare 以外的路徑漏網），
照常開通並寫 error 告警 `renewal_without_mode`。
新約清帳本以**開通當下**的餘額為準：付款通知遺失、由自癒延遲開通的新約單，付款到開通之間因被推薦人付款新得的點數也一併清空（窗口多在一小時內；業主 2026-11-20 接受）。
〔實作〕`20261113000002_renewal_referrer_intent.sql`、`20261117000001_fresh_rewire_order_code.sql`

**重複付款**：建單只擋「此刻已 active」，舊的待付款單不作廢——PayUni 付款頁在付款期限前
仍可付，作廢擋不住付款，反而讓對帳不再追它。兩個分頁各建一張單、兩邊都付成功時，付款成功
當下若此人已在效期內（某筆訂閱的到期時點晚於這筆的付款時點），這筆一律**接續**最後一筆
訂閱的隔天（錢已收、給足效期），不從付款日重新起算、也不再執行一次新約清帳本、也不換線
（告警 context 帶該單的換線意圖）；三代獎勵照發。
新約與首購的重複寫 error 告警 `duplicate_payment`、續約的寫 warning，context 帶兩筆交易
編號與該筆發出的獎勵列，由客服判斷是否退款並人工沖銷。
〔實作〕`20261111000003_duplicate_payment_guard.sql`

**付款頁打不開**：有未完成的付款嘗試（同一會員、同一瀏覽器 24 小時內送出過，之後沒有回到付款結果頁）時，付款鈕正下方
出現一個提示框，內含兩組問答：付款頁沒有打開 → 換另一個網路再付；付款沒有成功 → 先不要再付、聯絡 LINE 官方帳號。其他時候結帳頁
沒有這個提示；畫面上已有其他付款提示時也不顯示。提示不停用付款鈕、不影響訂單。
同一會員 30 分鐘內第 3 次建單、都沒有付款結果（銀行拒絕不算）→ 寫一則 **error** 告警（推 LINE），一人一個台灣日一則，
付款完成後自動標處理。記錄或告警失敗都不影響付款。付款頁事件的內容與保存見 §15，處理步驟見
`supabase/README.md`〈會員說付款頁打不開〉。
〔實作〕`src/hooks/useCheckoutAttempt.ts`、`src/utils/checkoutTrace.ts`、`api/checkout-events.ts`、
`20261224000001_payment_checkout_events.sql`

---

## 7. 推薦與組織系統

> **術語對照**：本規格書與 API 契約沿用「上線／下線」作業務術語；產品 UI 一律說
> 「推薦人」（上線）與「一代／二代／三代」（下線，依相對自己的世代）——見
> `docs/ui-ux-guidelines.md` §12.13。

### 7.1 推薦碼

- **綁定對象**：會員（User），而非刊登。
- **編碼格式**：數字流水號，由 `referral_code_seq` 單調發出，**8048876 起**
  （8048876、8048877、8048878……）。起始值是結構事實、非可調參數，開始發碼
  後不得 restart；交易 rollback 會消耗掉一個號，序號因此可能有極少數空洞。
- **發碼時機**：首次付款成功時產生。同時僅一個 `active` 碼；續約／補償沿用
  既有碼，完全沒有時才產生新碼——序號只消耗在真正付費的會員身上。
- **出示與分享**：碼雖在首購時發出，會員需完成「加入推薦計畫」（簽參加契約書）
  後才可出示、複製、分享或寄送邀請信。
- **Email 邀請**：會員填寫對方 email 並勾選同意聲明後，由 Uknow 代寄邀請信
  （`POST /referrals/invites`，需登入；除上一條的閘門外，停權或沒有 active 推薦碼者
  也不能寄；推薦人姓名含招募禁用字樣時也不寄，因為姓名會出現在信裡）。同意的時間與
  聲明版號由伺服器記在對方帳號上，作為代寄的同意證據。同一推薦人 1 小時內最多寄 5 封、24 小時內最多寄 20 封（固定窗口，依序
  計數：被 1 小時窗口擋下的不計入 24 小時額度）；同一信箱 24 小時內最多收到 1 封（先到者
  生效）；全站 1 小時內最多寄 100 封、24 小時內最多寄 1,000 封（超過回 503）。受理的回應
  一律相同：對方已是會員、自助註冊進行中、或 24 小時內已收過邀請時都不寄，也不透露是哪一種
  ——這些「受理但不寄」的請求照樣計入推薦人的每人額度（它是枚舉與濫用的上限）。
  確定沒寄出時（寄件額度超限、對方剛好在這時完成註冊、寄送結果對帳後確認未寄）退回推薦人
  的同一信箱與每人兩窗；對方信箱被郵件服務判為無效時只退同一信箱、每人額度照扣（否則重送
  無效信箱可以繞過每人上限、把全站額度吃滿）；寄件設定錯誤（授權、金鑰）不退；全站額度一律不退。
  信中「接受邀請」連結帶後端簽章的 token（HMAC-SHA256，專用 secret
  `REFERRAL_INVITE_SECRET`，內容只有對方 email、推薦碼與到期時間，不含推薦人 id）。
  邀請連結 7 天內有效，過期與否只由伺服器判斷。
  對方點連結回到註冊頁設定密碼（`POST /auth/invite/accept`，公開、per-IP 限流）：後端驗簽後
  以同一次呼叫設密碼並完成 email 驗證——從邀請連結設好密碼就是已驗證，不需要再收驗證碼；
  前端接著以剛設的密碼登入。密碼規則與註冊、重設密碼共用同一份，後端照擋。完成後再點同一連結回「已完成設定」，
  引導改用密碼登入。寄信的總開關 `REFERRAL_EMAIL_INVITE_ENABLED` 只管寄信，關掉不影響已寄出
  的連結（accept 只看 secret 在不在）。
  邀請建立的帳號在完成 email 驗證前是「空殼」（`auth.users` 一列＋`profiles` 空列，
  `app_metadata.referral_invite` 蓋章）：7 天內未透過連結設定密碼即刪除該次邀請建立的帳號
  （每日排程 `purge-stale-referral-invites`；計齡以寄出時的 `issued_at` 為準，點過連結不延長；
  GoTrue 稽核列同交易刪除）。客服收到個資刪除請求時，以 service role 帶 `p_email` 立即刪除。
  前端入口是三處「邀請好友」共用的邀請卡（建置旗標 `VITE_REFERRAL_EMAIL_INVITE` 開啟時才出現；
  關閉時三處維持直接分享）。推薦碼仍由本人在 Step 2 送出（§4.1），邀請只負責預填。
- 第一個發出的碼 `8048876` 同時是 §7.4 預設推薦人的指定碼。
- **比對規則**：碼不分全形半形、不分大小寫——`８０４８８７６` 與 `8048876` 是
  同一個碼（舊格式碼的全形英文同理）。所有輸入點一律先正規化
  （NFKC → 小寫 → 去頭尾空白）再比對。全形是中文輸入法的標準模式，而數字碼
  短、可口述，手動輸入是主要路徑；少了這步，全形碼在系統中與「使用者真的
  打錯碼」完全同形（都只是查無此碼），任何閘門都分不出來。

〔實作〕`20260914000001_referral_code_numeric_sequence.sql`、`generate_referral_code()`、
`src/utils/referralCode.ts` 的 `normalizeReferralCode()`、`src/utils/myQrTabPreference.ts` 的
`myQrTabsForUser()`（出示與分享的閘門）；Email 邀請：`supabase/functions/api/referral-invite.ts`（兩支端點）、
`supabase/functions/api/referral-invite-token.ts`（簽／驗）、`supabase/functions/api/rate-limit-strict.ts`
（出錯不寄的限流與退額度）、`supabase/functions/_shared/referral-invite-payload.ts`（payload 形狀、前端解碼、
效期常數）、`supabase/functions/_shared/password-policy.ts`（與註冊共用的密碼規則）、
`20261025000011_purge_stale_referral_invites.sql`（空殼清除與稽核列清理）、`20261025000012_refund_rate_limit.sql`、
`src/components/referral/InviteCard.tsx`（邀請卡）、`supabase/email-templates/referral-invite.html`（信件模板）

### 7.2 組織圖

- 只記錄**直接上線一層**（`referral_edges`），三代樹由 `referral_tree()` 即時爬出。
  查詢**只往下爬 3 層**。
- 上線失效時節點仍存在（標記 Inactive），下線不斷開，組織結構完整。
- **換線（rewire）**：新約模式驗證新推薦碼後更新上線，推薦邊即時改指；
  舊上線的歷史獎勵與任務計數保留（獎勵本就 per-payment-event），未來付款
  的獎勵歸新上線。
- **不得成環**：新上線若是自己、或在自己的推薦樹內（任何深度），一律不得
  換過去；發三代獎金時收獎者若是付款人本人（資料已成環），該代與其後各代
  不發並寫 error 告警 `referral_cycle_detected`。〔實作〕`referral_would_cycle`、
  `pay_referral_generations`
- **姓名同步**：組織圖姓名一律透過 User ID 關聯查詢，確保顯示最新真實姓名。
  第二、三代顯示名已**遮罩**（`陳○華`）。

**節點狀態（四態）**：由會籍兩態（§5）、停權（§5.2）與距到期天數即時推導，
不另存欄位。

| 狀態 | 條件（依序判斷） |
|---|---|
| `suspended` 已停權 | `profiles.suspended_at` 有值——正交於會籍，優先 |
| `expired` 已失效 | 會籍不在效期內 |
| `expiring` 即將到期 | 會籍有效，且距到期 **≤30 天**（剩餘天數＝距 `end_date` 的天數無條件進位；與會員端續訂提醒同一個窗，常數 `RENEWAL_NOTICE_DAYS` 在前後端共享契約） |
| `active` 訂閱中 | 會籍有效，距到期 >30 天 |

邊界例：`end_date` 一律是到期日 D 的台灣日終，所以從 D−29 日 00:00 起剩餘天數
≤30、進入即將到期；最後一天顯示「剩 1 天」。

**需要關注＝一代且即將到期**（2026-10-04 業主定案）：只收自己的直接下線
（一代）中 `expiring` 者。這是產品決策——需要關注只做到期前的事前提醒，
已失效、停權與二、三代不列入；窗內被停權者依上表「停權優先」，同樣不列入
（2026-10-05 業主裁決）。排序依剩餘天數升冪（最急的在前），同天數再依到期
時間、userId 決勝。推薦網絡入口回**精確總數**與前 6 位；完整清單另有分頁端點，
慣例同 §7.3 的搜尋——每頁預設 50、上限 200，總數不受分頁影響、越界只是空頁，
不得靜默截斷。

後台的推薦樹查帳（全站推薦線、逐筆三代獎金）見 §13.2。

〔實作〕`supabase/functions/api/node-status.ts` 的 `deriveNodeStatus`、`supabase/functions/api/index.ts` 的 `attentionIds`；
`/referrals/network/overview`（`attention`）與 `/referrals/network/attention`

### 7.3 推薦網絡的排序與搜尋

`/referrals` 推薦網絡樹（`ReferralTreeView`）的行為規格。

**排序鍵：節點自身的加入時間**

- 四種排序：`updated_asc`（最早加入）、`updated_desc`（最新加入）、
  `name_asc`（姓名 A→Z）、`name_desc`（姓名 Z→A）。
- `updated_*` 的排序鍵是**節點自身的 `joinedAt`**，每一代各自排序。
  子樹中有新下線加入**不會**改變上層節點的位置。
- 排序一律在伺服器端計算。`name_*` 必須留在伺服器——二、三代顯示名已遮罩，
  前端沒有可正確排序的真名；`updated_*` 的鍵雖然前端也拿得到，仍不下放，
  避免兩套排序邏輯產生兩份真相。
- 同鍵時以畫面上的名字（一代真名、二三代遮罩名；`Intl.Collator('zh-Hant')`）再以 userId 決勝，確保順序穩定。

> **歷史沿革（勿改回）**：排序鍵曾是「自身與可見子樹中最新的加入時間」
> （欄位 `subtreeLatestJoinedAt`）。該設計下**任何一位下線加入，都會把其所有
> 上線一起推到列表頂端**，使用者看到的是「整條鏈重新洗牌」而非「新人加入」。
> 該欄位已一併移除。

**預設排序：`updated_asc`（最早加入）**

- **理由（需求方裁決，勿逕自改回）**：組織圖以加入先後呈現穩定的歷史順序，
  使用者每次開啟看到的排列一致，不因近期是否有新人加入而變動。
- 單一事實來源為 `supabase/functions/_shared/api-contract.ts` 的
  `DEFAULT_NETWORK_SORT`，前後端皆從此處讀取，不得各自寫死字面量。
- 前端以 localStorage 記憶使用者上次選擇；**未曾選過**才套用預設。
- 排序下拉選單的排列順序與預設一致（預設項置頂）。

**搜尋：符合條件者必須全部可及**

- 搜尋於伺服器端比對**畫面上看得到的字串**：一代比對真名，二、三代只比對遮罩後的名字（比對真名會讓人用單字試探還原被遮字元）；每人每分鐘 30 次限流，超過回 429。輸入後 debounce 300ms 送出。
- 回應含 `total`（全部命中數，不受分頁影響）與該頁 `matches`；UI 顯示
  「已顯示 X / Y 筆記錄」，命中多於一頁時提供「加載更多」。
- **不得靜默截斷**：只回傳前 N 筆而不揭露總數，會讓使用者以為
  「找不到」等於「不存在」。

**載入回饋**：切換排序時伺服器需重算，此期間清單仍是舊順序；樹以降透明度 +
`aria-busy` 標示重新驗證中，避免看似無回應的空窗。

### 7.4 預設推薦人（未填推薦碼時的自動綁定）

- 兩條路徑未填推薦碼都綁定至 `reward_config.default_referrer_code` 指定的
  推薦人（`null` = 停用，是可調參數；啟用/停用一律人工 `UPDATE`，部署
  步驟見 `docs/supabase-setup-checklist.md`）：
  - **首次付款**（`subscriptions.is_renewal = false`）：付款成功時由
    `resolve_default_referrer` 套用。
  - **續費選新約（fresh）且未填碼**：建單時由 `/payuni/prepare` 解析並記在訂單上，
    該張新約單**付款成功時**才套用（§6.2）——選新約 = 離開原本的樹，不填碼不等於
    維持原狀；要留在原上代必須主動填回原推薦碼（例外：預設推薦人就是現任推薦人時，
    推薦人不變）。付款時以**建單時記在單上的**預設推薦碼為準：建單後後台換了預設碼或停用
    （`null`），在途的單仍綁建單時的預設推薦人；原碼在付款當下已失效才維持原推薦人。
- 碼合法性重用 `validate_referral_code()`（`active` 且推薦人未停權），另有
  自我推薦護欄；解析失敗時**不阻斷金流**（建單/付款照常成功），僅寫
  `system_alerts`（首購路徑 `default_referrer_code_invalid` /
  `default_referrer_suspended`；fresh 路徑
  `default_referrer_unavailable_on_fresh`；預設推薦人在本人推薦樹內也算不可用），此時
  fresh 者維持原上代不變。
- **可用性可見**（不能只靠事後告警）：`/health` 回報 `defaultReferrer`
  三態 `ok`／`unset`／`invalid`——部署 SOP 打 `/health` 比對 `sha` 時
  一併看見。
- 此推薦人**正常參與** §9 推薦王；獎勵發放與換線規則（§7.2、§8.2）完全比照
  一般推薦人，不特殊處理。
- 自動綁定以 `profiles.referred_by_is_default` 標記（fresh 未填碼路徑也設
  `true`——包括預設推薦人恰好就是現任推薦人、當初是自己填碼綁的情況，之後結帳頁不再
  顯示「目前：碼」）；換線到使用者親自填的推薦碼時於該張新約單付款成功時重置為
  `false`，付款前在 Step 2 重填推薦碼（或清空）時由 `/auth/register`
  重置為 `false`。機制對使用者不揭露：不顯示預設推薦人的姓名與推薦碼（前端據
  `isAutoReferral` 契約欄位抑制顯示與資料擷取）；新約確認框可以說推薦人「將改變」或
  「維持不變」（§6.2），但不說換成誰。

〔實作〕`20260726000101`～`20260726000102`、`resolve_default_referrer`、
`/payuni/prepare` 的 fresh 未填碼分支

---

## 8. 獎勵系統

### 8.1 點數規則

- **單位**：1 Point = 1 TWD。
- **層級**：三代制（直推 / 代推 / 深推）。
- **發放金額**：每代 **100 P**，**付款當下一次發清**，直接入流水帳。

> **金額是可調參數**：現值 100 P 存於 `reward_config.referral_reward_amount`，
> SQL 函數、Edge Function、前端皆從此處讀取，不得各自硬編。
> 未填推薦碼時的預設推薦人同樣是可調參數，見 §7.4。
> 〔實作〕`20260719000002_reward_config.sql`

### 8.2 發放時機：拉新與續約都發

三代 100 P 綁「下線的付款/續約事件」，**不**檢查上線狀態：

| 下線事件 | 上線任務 +1 | 上線 100 P（三代） |
|---|:---:|:---:|
| 新下線**首次付款** | ✅ | ✅ |
| **付款續約**（同一上線） | ❌ | ✅ |
| **新約 fresh 換到全新上線** | ✅ | ✅ |
| **新約 fresh 換回曾經的上線** | ❌ | ✅ |
| **任務成功續約**（領免費 credit） | ❌ | ✅ |

語意：**「招募新人」推進任務；「留存續約」給佣金。** 一個管拉新、一個管續命。

〔實作〕三代發獎收斂為單一函數 `pay_referral_generations`，付款路徑
（`apply_referral_side_effects`）與任務續約路徑（`claim_referral_king_reward`）
共用，杜絕兩份複製漂移。`20260724000003`～`20260724000005`

### 8.3 冪等鍵

| 觸發來源 | `subscription_id` | `source_claim_id` | 冪等鍵 |
|---|---|---|---|
| 付款 | 有值 | null | `(referee, generation, subscription_id)` |
| 任務免費續約 | null | 有值 | `(referee, generation, source_claim_id)` |

每一代各自包一層例外隔離：gen2/gen3 失敗不拖累 gen1。撞冪等索引（`unique_violation`）視同已發、
不告警；其他任何錯誤（含死鎖、序列化衝突）都寫 **error** 告警（推 LINE；推播只取前 60 字，開頭固定
「【獎金未發・請開 Claude 補發】單號 第N代X點」，W6-24），訊息接著寫明單號（或任務續約）、
第幾代、點數、推薦人的推薦碼與下一步「開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉核對並補發」，不承諾自動補發（W6-10、W6-12）。
〔實作〕`20261115000001_batch_heal_lock_split.sql` 的 `log_referral_reward_failure`。兩條路徑各有自癒補償
（`repair_orphaned_payments` / `repair_orphaned_claim_rewards`，只逐人呼叫——一次跨多位會員的全量路徑會與線上付款互鎖、已關閉）；自癒先鎖該會員的
`profiles` 列再重查，並行的補發不會各插一份。自癒只補「能依現況推薦鏈判定」的
事件，閘門與 §13.2 查帳同一規則（`referral_event_gate`）：付款人、第 1 代、第 2 代任一人的推薦人在事件（付款或領取）之後才變動
或才實際寫入（`referred_by_changed_at`／`referred_by_written_at`），或第 1、2 代的會員資料推薦人與推薦邊不一致，就**整筆三代都不補**、
交人工（W9-13）。付款交易內寫推薦人時（首購套用預設推薦人、新約換線），`referred_by_changed_at` 記的是付款時點而非處理當下，
付款人本人那筆照補。缺推薦碼的修復與獎金同一次自癒，一併被擋（補建見 `supabase/README`〈補建推薦碼〉）。
【獎金未發】告警的處理先走〈補發漏發獎金〉第 2 步判定：後台判「無法判定」的事件，資料維持原狀時自癒也不補；資料修好後自癒依現況可判定就會補發（已裁不補的除外）。兩種情形告警都不會自行消失，要人工核銷（W9-12、W10-6）。
〔實作〕`20261207000001_self_heal_upstream_gate.sql`

**首次發獎同一閘門**（第 9 波 S9）：付款開通當下那次發獎（含晚到開通、自癒補綁預設推薦人之後）在發三代前也過同一閘門，
事件時點＝付款時點。被擋時**三代不發**，寫 **error** 告警「【獎金未發・請開 Claude 判定】單號 … 三代獎金未發」交人工（業主裁補或不補）；
推薦碼、預設推薦人、推薦連結、新推薦人數 +1 與推薦王對帳**照做**（記給現況第 1 代）。閘門自己出錯也視同被擋。
該事件已有任一代獎金（當初發過、之後才換線）不告警。告警結尾與任務續約同句「目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷」（第 10 波 S3）。推薦人在裁決前看不到這筆獎金，客服口徑「審核中」（補救手冊〈補發漏發獎金〉）。

**裁「不補」是最終決定**（第 11 波 S4；W10-15）：業主對被擋下的事件裁不補後，系統以該事件（付款的訂閱，或任務續約）為鍵記下裁決。
之後推薦資料修好，自癒會重判，通過才自動補發；仍被時間條件擋住的不補；已裁不補的不補發。裁決**只擋該事件的三代獎金**：
推薦碼、推薦連結、任務計數與推薦王照常補，同一會員的其他事件不受影響。告警「標記已處理」不等於裁不補。
可撤回（留紀錄），撤回後依現況重判。該事件已有任一代獎金入帳時不能裁不補；「發獎逾時」只有閘門目前仍不放行時才能裁。
操作見 `supabase/README`〈裁「不補」〉。
〔實作〕`20261225000001_reward_no_pay_ruling.sql`

自癒跑完仍「已付款卻無推薦碼」時寫 error「【推薦碼未建立・請開 Claude 補建】」，同一會員其後沒有新開通就不重推。
PayUni 只回授權日（AuthDay）沒回時刻時，事件時點取「當日 00:00」與建單時點較晚者（效期仍依授權日），當天註冊當天付款不會被誤擋（W9-24）。
〔實作〕`20261209000001_referral_first_award_gate.sql`、`20261212000001_payment_gated_alert_fallback.sql`（告警寫入與措辭）

**任務續約同一閘門**（第 10 波 S1）：領取推薦王 credit 時（§9.3）發三代前也過同一閘門，事件時點＝本次領取時點（`claimed_at`），
與自癒、§13.2 查帳對同一筆任務續約的判定一致。被擋時**三代不發**，續約延展與 credit 已領**照做**（只擋錢）；
寫 **error** 告警（`source=claim_referral_king_reward`、`kind=reward_gated`），前 60 字為「【獎金未發・請開 Claude 判定】任務續約
<credit id 前 8 碼（即告警 context 的 `claim_id`＝`referral_king_rewards.id`）> 三代獎金未發」，原因寫「領取時推薦人資料不一致」等（不用付款口徑）。領取者沒有推薦人時不判不告警；閘門自己出錯視同被擋。
推薦人裁決前看不到這筆獎金，客服口徑「這筆任務獎勵還在確認，確認後會通知您」（與提領「審核中」區隔）。之後推薦資料修好
（例如補回推薦連結），自癒依現況重判可判定時會自動補發（已裁不補的除外），告警要人工核銷。
〔實作〕`20261211000001_referral_king_claim_gate.sql`

付款周邊的三個寫入——首購套用預設推薦人、寫推薦連結（第 2、3 代靠它往上找人）、新推薦人數 +1 與推薦王對帳——
失敗時**付款開通與三代發獎照常完成**，各寫一則 **error** 告警（推 LINE；前 60 字依序為「【預設推薦人未套用・請開 Claude 補綁】」
「【推薦連結未寫入・請開 Claude 補寫】」「【任務進度未計・請開 Claude 核對】」＋單號＋後果，原始錯誤只放 context），同一筆未處理前不重推
（W7-9、W7-10）。推薦連結與預設推薦人不會自癒，交 `supabase/README` 的補救手冊；新推薦人數會在該會員下一次付款時補計（月份可能晚到）。
〔實作〕`20261125000001_payment_closeout.sql` 的 `log_referral_side_effect_failure`

付款周邊整段逾時（資料庫 statement_timeout，57014）時，**付款開通照完成**，三代獎金、任務進度、首購推薦碼與推薦連結整段回滾、不留半寫，
交自癒補（付款成功後立刻一次、會員載入個人頁時）。寫 **error** 告警（`source=process_successful_payment`，前 60 字為
「【獎金可能未發・請開 Claude 核對】單號 … 發獎逾時，請先查是否已補」）；自癒補好後告警不自動標處理，由人工核對後核銷。這筆若會被首次發獎閘門擋下，
自癒不補，交業主裁（W11-5、W11-9）。
〔實作〕`20261222000001_payment_timeout_alert_lastline.sql`

冪等的最後一道在資料庫：`reward_transactions` 對上表兩組鍵、`ledger_reset` 的
`subscription_id`、提領退件退款的 `withdrawal_id` 各有唯一索引，同一事件的第二列存不進去。
三代推薦獎勵撞索引視同已發、不告警；`ledger_reset` 撞索引走新約清帳本的 warning 告警；
提領退件退款撞索引則整筆失敗（fail-closed）。
〔實作〕`20261111000001_reward_idempotency_index.sql`

### 8.4 獎勵明細的來源分類

分類軸是**「拉新／續約」加「帳本事件」**（使用者想分辨的事），不是冪等鍵
（實作細節）。
〔實作〕`REWARD_SOURCE_CATEGORIES`（`_shared/api-contract.ts`）、
`20260725000002_reward_source_lifecycle.sql`、
`20260802000002_fresh_ledger_forfeit.sql`

| 分類 | 語意 |
|---|---|
| `referral_signup` | 這位被推薦人**第一次**替我帶來獎勵（**配對視角**，非全域首購） |
| `referral_renewal` | 同一位被推薦人的後續獎勵——付款續約與任務免費續約皆是 |
| `withdrawal` | 點數提領扣款 |
| `withdrawal_refund` | 提領退件退還 |
| `adjustment_manual` | 人工調整（目前無端點產生） |
| `ledger_reset` | 新約重置——選 fresh 續約時清空帳本的負額沖銷列（明細封存，帳本只增不刪） |

付款續約 vs 任務免費續約的差別由 `viaFreeRenewal` 旗標承載（明細第二行註記
「・任務免費續約」），不另佔一個分類。

**新約重置的機制**：續費選 fresh 的付款**成功當下**（絕不在建單時——
建單後可能棄單）插入一筆負額沖銷列，金額 = 當下可提領餘額；帳本只增
不刪，原明細全數封存可稽核。冪等鍵綁本次訂閱 id（webhook 重放不重複
沖銷）；首購 fresh 無沖銷列。沖銷走周邊隔離：失敗不回滾付款，告警
（source＝fresh_ledger_forfeit）帶失敗當下的**金額快照**；自癒函數
repair_orphaned_forfeitures 補沖時以快照為準——不用補沖當下餘額，
失敗後下線新繳的合法點數不被追溯沒收；快照遺失則沖 0 並升級告警交人工。
〔實作〕migration 20260802000002_fresh_ledger_forfeit.sql

### 8.5 餘額

`reward_balances` View 由流水帳即時加總，不存快取欄位：
`total_earned`（歷史總入帳）、`available`（可提領淨額）、`withdrawn`（已提領）。

---

## 9. 任務系統

目前只有一個任務：推薦王。

### 9.1 推薦王

- **條件**：當月**新下線**累積滿 **8 位**（`reward_config.referral_king_monthly_threshold`）。
- **獎勵**：一張可領取的**「免費續約 1 年」credit**（`unclaimed` 狀態），
  非點數。需使用者主動領取才延展會籍。
- **可多張**：當月每滿 8 位發一張，張數 = `floor(當月新人數 / 門檻)`，
  以 `round_ordinal` 區分。〔實作〕`20260724000002_referral_king_multi_credit.sql`
- **新約後**：已發的 credit（含未領）保留；當月從 0 計門檻——當月張數 = 新約當下該月
  已應發的張數 + `floor(新約後當月新人數 / 門檻)`，`round_ordinal` 接續（新約當下已達門檻
  但對帳尚未補發的那張也算已應發，之後照補）。記這個張數失敗時付款照常完成、帳本與當月計數照清，
  只寫 error 告警（帶月份與應記的張數，人工補記）。〔實作〕`task_progress.king_round_base`、
  `20261113000003_referral_pair_history.sql`
- **月份 key** 錨定**付款時間**（非執行時間），時區 `Asia/Taipei`。
- **計數自癒**：credit 發放獨立於計數 append，每次付款都重新對帳補足差額
  （`reconcile_king_credits`），漏發會被下一筆付款補上。計數 append 與對帳整段失敗時（§8.3 的任務進度告警），
  該位被推薦人會在他下一次付款時被當成第一次而補計。

### 9.2 「新下線」的判準：pair-history

> **`task +1 ⟺ 被推薦人 R 從未出現在上線 U 的配對名單 `referral_pair_history` 中`**
> （＝對 U 而言第一次）。名單獨立於月份計數（`task_progress.monthly_referrals`），
> 新約清空計數不會刪到它。

一條規則涵蓋全部情形，並天生具備重放冪等：

- 首購（U 首次得到 R）→ R 不在 U 歷史 → **+1**
- 同上線續約 → R 已在 U 歷史 → **不 +1**
- 換到全新上線 C → R 不在 C 歷史 → **C +1**
- 換回曾經的上線 B → R 已在 B 歷史 → **B 不 +1**

**去重身分 = 下線帳號 UUID**（弱去重，不綁身分證字號）。安全性論證：
每個 task +1 都對應一筆 1,200 元真實付款，多帳號刷 8 位＝花 9,600 換一張
價值 1,200 的免費續約，經濟上不划算。

**fresh 清空與 pair-history 的關係**：選 fresh 清空帳本時，
`total_referrals` 歸 0、**當月計數歸零**（月份 key 沿用付款時點的同一運算
式），其餘月份桶保留；**配對名單不清**——名單跨清空保留才能擋「換新約重刷
推薦王」：清空後老下線（含當月才加入的）再付款，上線照領 100 P（§8.2），
任務**不 +1**。

### 9.3 領取（claim）

- 守衛與提領逐字對齊（§5.3）：停權擋 → 到期擋，兩者皆維持 `unclaimed`。
- 領取後：訂閱效期**接續延展一年**，credit 標記 `claimed`。
- 領取同時**對領取者的上線鏈發三代 100 P**（§8.2 最後一列）——
  任務續約也算「下線續約」。發獎失敗不回滾「訂閱已延展」的事實。
- 發三代前過首次發獎閘門（§8.3「任務續約同一閘門」）：推薦資料不一致等被擋時只擋三代獎金，續約與 credit 已領照舊。

### 9.4 進度徽章（僅前端呈現）

任務中心以四顆徽章呈現**本輪**進度，取代進度條：見習推薦、推薦新星、推薦達人、推薦王。

- 每顆涵蓋門檻的四分之一；進度連續換算，每顆是未亮、亮一半、全亮三種，門檻不是 4 的倍數時
  照比例（不取整）。本輪達門檻時四顆全亮。
- 輪次滾動：本輪達門檻後，下一位新下線讓本輪歸零重點；當月累計人數與已完成次數另以小字呈現，
  不歸零（§9.1 的「每滿一輪發一張」不變）。
- 等級只是前端對進度的分段，後端不記錄、不發獎；門檻取自 `reward_config`，前端不寫死。
  〔實作〕`src/utils/kingProgress.ts`（`medalFills`）、`src/components/task/TaskMedals.tsx`。

---

## 10. 提領系統

〔實作〕`request_withdrawal`（`20260720000001_wave4_guards.sql`）

### 10.1 檢核（依實際守衛順序）

| # | 檢核 | `error_code` |
|---|---|---|
| 1 | 帳號未被停權 | `suspended` |
| 2 | 已加入推薦計畫（手寫簽名） | `not_joined` |
| 3 | 金額 ≥ **1,000**、為 **1,000 的倍數**、≤ **單日上限 8,000** | `invalid_amount` |
| 4 | 會籍在效期內 | `subscription_invalid` |
| 5a | 證件審核**未被退回**（`id_verification_status <> 'rejected'`） | `id_rejected` |
| 5b | 已上傳身分證正反面照片 | `missing_id_photos` |
| 6 | 當日（台灣日曆日）尚未申請過——**含被退件的申請** | `already_withdrawn_today` |
| 7 | 餘額 ≥ 提領金額 + 手續費 | `insufficient_balance` |

**5a 只擋 `rejected`，不擋 `pending`。** 真正的關卡是**匯款**不是申請——admin
本來就不會在沒核對證件的情況下轉帳。在申請端擋「還沒輪到審核」的人不增加實質
保護，只讓每個新會員的首次提領多等三個工作天。被退回的人則必須先重新上傳，
否則他會一直重送同一份資料。`none`／`pending`／`approved` 一律落到 5b。

### 10.2 手續費：外加制

每筆固定 **15 P**，檢核公式 **餘額 ≥ (提領金額 + 手續費)**。

**扣款範例**

1. 帳戶餘額 3,000 P
2. 申請提領 1,000 P
3. 判斷：3,000 ≥ (1,000 + 15) → 允許
4. 系統扣除 **1,015 P**（原子寫入：提領單 + 帳本同時落地）
5. 銀行實收 **$1,000 NTD**
6. 餘額 **1,985 P**

### 10.3 狀態機

`pending` → `awaiting_collection` → `completed`／`rejected`

| 狀態 | 語意 |
|---|---|
| **處理中 (pending)** | 申請已送出，等待 admin 處理 |
| **待查收 (awaiting_collection)** | Admin 已匯款，等待用戶確認查收 |
| **已完成 (completed)** | 用戶已確認查收 |
| **已拒絕 (rejected)** | 申請被 admin 拒絕，點數與手續費退還（`withdrawal_refund`） |

**每次轉換寫一筆 `withdrawal_events`**（狀態前後、操作者、說明、交易序號、
匯款日期）。理由是主表只有一個 `note` 欄位，第二次轉換會把第一次的理由覆寫掉
——退件理由與匯款備註是兩件事，不能共用一格。`withdrawals.note` 自此不再寫入
（vestigial，語意記在該欄位的 column comment）。

`awaiting_collection` **不回頭轉 `rejected`**：錢已經匯出去了，退件會把點數退還
而錢收不回來。逾期未查收由 admin **代為結案**（轉 `completed`），會員端明示
「管理員代為結案」而非讓他以為自己按過查收。

存在 **`pending`** 提領時，續費不可選新約（fresh 建單 400，§6.2）——
fresh 會清空帳本，而 pending 之後可能被退件、退款會落進已清空的帳本。
只擋 `pending`：`awaiting_collection` 依上表不可再轉 `rejected`（錢已
核准匯出），無此風險（比照 §9.3 對 §5.3 的守衛對齊寫法，前後端共用
同一個 `hasPendingWithdrawal` 判準）。查不到提領狀態時建單回 500、不建單——
不能當成「沒有 pending」放行（§5.3）。

### 10.4 隱私取捨

銀行資訊每次提領申請時提供，申請成功後留存於 `profiles`；提領頁的預填取自瀏覽器本機
暫存。**身分證字號刻意不儲存於提領流程草稿**。多步 dialog 關閉會遺失當次草稿（金額/步驟），但不構成死巷
——餘額即時重算、證件照可由 `/rewards/id-photos` 復原、送出後狀態在後端。

---

## 11. 刊登系統

- **一個付款帳號對應一個刊登內容**（1:1）。
- **可見性**由 `has_active_subscription` 即時決定——會籍失效即隱藏，
  不存 `isActive` 欄位。訪客走 `public_listings` View。
- **照片上傳流程**〔實作〕`src/hooks/useListingPhotos.ts`、`src/utils/imagePipeline.ts`：選取後每一張都先進入 1:1 取景
  （拖曳定位、縮放）由使用者確認，確認後在瀏覽器內重新編碼成 JPEG（剝除 EXIF）再逐張上傳，單張上傳逾時 60 秒視同失敗；
  一張失敗不影響其他張，可單張重試。裁切工具載入失敗時顯示「請重新整理頁面」，失敗期間不能送出。前端一律把照片重編為 JPEG。恰好 3 張都完成才能送出刊登。
- **照片檔清理**〔實作〕`supabase/functions/api/listing-photos.ts`、pg_cron 排程 `purge-orphan-listing-photos`（`supabase/README.md`〈排程〉）、`.github/workflows/purge-listing-photos.yml`（看門狗兼後備觸發）：
  服務條款十之一要求撤除內容或本服務終止後三十日內完成下架。刊登照片的 bucket 是公開的，「下架」＝刪除
  Storage 物件；CDN 快取殘留屬條款但書。
  - **即時清理**：編輯存檔成功後，被移除的照片由前端呼叫 `DELETE /listings/photos` 清掉；刪除刊登一律走
    `DELETE /listings/:id`，由後端刪列並清掉該刊登的照片（`listings` 的 RLS 不開放直刪）。兩者都只刪刊登者
    自己的檔，**本人刊登仍引用的檔不刪**，他人刊登引用你的 URL 不擋清理；引用檢查失敗時一檔不刪（fail-closed）。
    清理失敗不影響存檔或刪除本身，殘檔由排程清理兜底。
  - **排程清理**：每日一次由 pg_cron 在 UTC 19:17（台北 03:17）呼叫 `POST /internal/purge-orphan-listing-photos`（`RECONCILE_SECRET` 驗證）；26 小時沒有完成時，GitHub 看門狗補跑並推 LINE。孤兒＝上傳
    超過寬限期 168 小時（7 日，`ORPHAN_GRACE_HOURS`）、且檔案前綴本人的刊登沒有引用的檔，涵蓋帳號
    刪除（`profiles` cascade 刪 `listings`）、離頁、逾時重試、並發等所有來源。最長下架延遲＝
    寬限期＋1 輪；單輪最多處理 500 個（`ORPHAN_SWEEP_LIMIT`），回應的 `orphanTotal` 是截斷前的總數。終止的範圍是帳號
    刪除與業主處理的終止請求；會籍到期是否算終止，待律師確認。
    - 引用以 URL 裡 `/listings-photos/<uid>/<檔名>` 取出的物件名判斷，與網域、query、`/render/image/` 等前段無關；
      本人刊登裡有任何一條取不出物件名的 URL，就保留該刊登者全部的檔。
    - 寬限期以上傳時間起算：上傳後超過 7 日才存檔的照片，存檔前可能已被清掉，刊登會破圖（不做存檔前檢查的代價）。
    - 檔案前綴是上傳者的 uid；日後若做「管理者代他人上傳或改刊登」，代傳的檔前綴是管理者 uid，寬限期後會被清掉，
      屆時要改成以刊登者 uid 上傳。
  - **安全閘**：預設 dry-run。pg_cron 觸發的排程只看正式站 Edge secret `PHOTO_PURGE_LIVE`，為 `true` 才實刪（develop 不設，只列候選）；GitHub 補跑與 `workflow_dispatch` 看 repo variable `PHOTO_PURGE_LIVE`，正式站要為 `true` 才實刪；dispatch 帶 `dry_run=false` 而開關未開時，會強制改為 dry-run 並在 step summary 警告。develop 的 dispatch
    照輸入。開關未開時只列候選、不刪任何檔，三十日下架也就不成立。開啟前由業主以下方「查看候選清單」核對（抽查幾個 path，確認對應帳號已刪或刊登已改）。
    斷路器中止時一檔不刪，回應的 `reason` 標明是哪一道：錨點失效（`anchor`，有照片 URL 的刊登者中，對得到物件的
    不到一半）不可放行；比例閘（`ratio`，孤兒超過 bucket 物件數一半，不分 bucket 大小，develop 因此常需放行）可用
    `workflow_dispatch` 帶 `force_ratio=true` 放行單輪。孤兒超過單輪上限時，依 `orphanTotal` 分多輪 dispatch，每輪先 dry-run 看清單。刪除前再以 RPC 複查一次引用。失敗時開 issue
    「[環境] 刊登照片孤兒清理失敗」，同標題已開則改留言。
  - **查看候選清單**（業主本機；清單含會員 uid，不可貼到 issue 或 Actions）：`<project-ref>` 正式站見
    `src/utils/supabase/info.tsx`、develop 見 `config/supabaseTarget.ts`；先 `export RECONCILE_SECRET=…`。

    ```bash
    curl -sS -X POST "https://<project-ref>.supabase.co/functions/v1/api/internal/purge-orphan-listing-photos" \
      -H "x-internal-secret: $RECONCILE_SECRET" -H 'Content-Type: application/json' \
      -d '{"dry_run": true, "include_names": true}'
    ```

    被比例閘擋下時，body 加 `"force_ratio": true` 才看得到清單；一次最多列最早的 500 個。
  - **終止／刪除請求 SOP**（條款六「隨時通知終止」、條款十二「請求刪除視同終止」）：期限自**業主收件日**起算。
    人工期限＝三十日－寬限期（7 日）－1 輪（1 日）－2 日緩衝＝**20 日**；寬限期改了，這個期限要跟著重算。
    - 收件時先確認正式站 Edge secret 與 repo variable 的 `PHOTO_PURGE_LIVE` 都為 `true`；沒開的話刪了刊登照片也不會消失，先處理開關。
    - 已付款會員：收件後 20 日內在 Supabase Dashboard SQL Editor 執行
      `delete from public.listings where user_id = '<uid>' returning id;`（回傳列可對照留痕），照片由排程清除。不停權：會員仍可登入、領取與提領
      獎勵，停權只用於違規處置；金流與推薦紀錄依條款十二保存。會員日後自行重新刊登，視為新的同意。
    - 未付款會員：可直接在 Dashboard 刪除帳號。
    - 收件時在行事曆設第 15 日提醒；第 15 日仍未完成就當天處理。
    - 收件後第 28 日前，在 Dashboard → Storage → `listings-photos` 確認 `<uid>/` 已空；不空就用上方 dry-run 查原因。
    - 留痕：回覆使用者的完成信寫明收件日、完成日、處置類型（刪刊登或刪帳號），信件串留在業主信箱。
    - 條款六的按比例退費另循退費流程處理，刪完刊登不代表結案。
- 欄位限制〔實作〕`src/utils/constants.ts`：

| 項目 | 限制 |
|---|---|
| 名稱長度 | 最多 10 字（手機首頁顯示截至 8 字，桌面 10 字） |
| 服務介紹 | 最多 200 字 |
| 照片 | 最多 3 張，單張 ≤ 5 MB（壓縮後實際上傳的檔），格式 jpeg / png / webp |
| 照片原檔 | 選取時原檔 ≤ 20 MB；超過會被擋下並提示換一張 |
| 自訂類別長度 | 最多 6 字〔實作〕`src/utils/serviceCategories.ts` 的 `CUSTOM_CATEGORY_MAX_LENGTH`。判準是**對齊內建類別的最長值**（§12.1 的「各項運動教練」「各類音樂老師」）——自訂與內建在每個顯示點都並排，長度預期分兩套時長的先撞牆。**只約束新輸入**：調降前建立的 7–10 字類別仍在資料裡、仍會顯示（顯示端有 truncate + title）。資料庫 trigger 另有 20 字硬上限，那是防繞過 UI 的濫用上界，不是產品規則，刻意不跟著調降 |

---

## 12. 服務類別與地區

〔實作〕`src/utils/constants.ts` 的 `SERVICE_CATEGORIES` / `TAIWAN_CITIES` /
`TAIWAN_REGIONS`——**該檔為唯一真相**，本節為分組說明。

### 12.1 內建服務類別（30 項）

| 群組 | 類別 |
|---|---|
| 美容美髮類 | 美髮、美容、按摩、熱蠟、睫毛、美甲、紋繡、刺青、採耳 |
| 專業服務類 | 保險、傳銷、房仲、汽車、財務顧問、法律顧問、平面設計師、室內設計師、攝影師、工程師、會計師、水電、居家服務 |
| 教育運動類 | 健身教練、各項運動教練、各類音樂老師、身心靈老師 |
| 其他類別 | 上班族、學生、退休、其他 |

### 12.2 自訂服務類別

刊登者可在下拉選單選「自訂類別…」自行輸入(上限見 §11)。
自訂類別是**全站共享的詞彙**：建立後其他刊登者可在下拉選單直接選用，
首頁篩選器也篩得到。

**呈現：與內建類別分區，不平鋪。** 刊登表單的下拉選單與首頁篩選器都是
內建在前、一條分隔線與小標「自訂創意類別」之後才是自訂類別。
分區的理由不是標示出身（對搜尋方而言「這個類別是誰定義的」不是有用的資訊），
而是這是全站唯一沒有上限的清單、其順序按使用數浮動、且內容品質不齊——
把它混進順序固定的內建 30 類裡，會讓整條清單都失去位置記憶。
首頁篩選器的自訂類別超過 8 個時預設只露出使用數前 8 名，
其餘收在「顯示全部 (N)」之後；**目前套用中的類別即使落在收合段也一定看得到**。
〔實作〕`src/components/home/CategoryFilterChips.tsx`（含檔頭的完整取捨）、
`src/components/listing/CategorySelectField.tsx`。

首頁搜尋框的比對範圍是**名稱／服務介紹／服務類別**三者
〔實作〕`src/utils/listingSearch.ts`——類別必須在內，
否則被收合的冷門自訂類別在 UI 上就完全找不到（chip 收起來、搜尋又打不到）。

**生命週期：沒有任何可見刊登在使用的類別會自動消失。**
〔實作〕`public_listing_categories` view（migration
`20260807000003_custom_service_categories.sql`）＝
`select category, count(*) from public_listings group by category`。

這條規則**沒有對應的刪除程式碼**——類別集合是推導出來的，
引用計數就是 `group by` 本身。另存一張類別表才需要 trigger 或排程回收，
而那會產生第二份真相（孤兒類別、漏刪、競態）。

推論一：判準是「目前**可見**的刊登在用」，不是「資料列存在」。
`public_listings` 以 `has_active_subscription()` 排除會籍過期與停權者，
所以他們的刊登若是某類別的最後一筆，該類別會暫時消失、續約或解除停權後
自動回來。與 §5.3「刊登可見性用同一把尺」一致。

推論二：類別名稱在寫入時正規化（去頭尾空白、內部連續空白收成一個），
由 `listings` 的 `listings_normalize_category` trigger 強制——
`group by` 是逐字元比對，不正規化就會長出兩個看起來一樣的類別。

### 12.3 地區

支援全台 22 縣市，每個縣市細分至**區/鄉鎮**層級。

---

## 13. 管理後台

`/admin`，`AdminRoute` 守衛。

| 模組 | 元件 | 功能 |
|---|---|---|
| **會員管理** | `MemberManagement` | 會員列表（全站統計／搜尋；列上顯示**推薦碼**〔目前 active 碼，無則「—」〕與**推薦計畫**〔`referral_program_joined`：已加入／未加入〕；**列上唯一動作是「查看」**）、會員詳情（`MemberDetailSheet`：固定身分卡＝姓名＋狀態徽章＋會籍到期，下接帳號／點數／近期提領／推薦關係（推薦人、推薦碼、推薦計畫、直接推薦）／敏感資料分區，身分證與銀行帳號遮罩）＋面板底部的「管理」區：**停權/解除停權**（§5.2）與**管理員授予／撤銷**都只在這裡，共用同一條路徑，除「恢復」外一律走確認框；次分頁「證件審核」＝身分證照片的通過／退回流程；次分頁「推薦樹」＝推薦樹查帳（§13.2） |
| **提領管理** | `WithdrawalManagement` | 同屏匯款作業面板（帳號一鍵複製）、標記已匯款／退件／代為結案、批次標記已匯款、事件歷史、CSV 匯出（上限 2,000 筆，超過明示拒絕） |
| **系統公告** | `SystemNotifications` | 系統公告發布與管理（`announcements`） |
| **系統告警** | `SystemAlerts` | 檢視/處理背景失敗告警（`system_alerts`）；error 級另由 GitHub 看門狗（`reconcile-payments.yml`，每小時）推 LINE，severity 準則見 `supabase/README.md` |

所有 `/admin/**` 路由統一守門：`requireAuth` + `profiles.is_admin`。

第一位管理員由 `/admin-setup/*` 產生（不在 `/admin/**` 命名空間、只在全新資料庫
使用，`admin_setup_claim` 在已有管理員時拒絕）；程序見
`docs/supabase-setup-checklist.md` 步驟 7。

**但 middleware 不是唯一防線**：PostgREST 的 `rpc/` 端點繞過它，所以每個
`security definer` 的 admin 函數都必須 `revoke execute from anon, authenticated,
public`。少了那一行，一般會員直呼 `admin_set_member_admin` 就能把自己變成管理員。

管理員授予／撤銷有兩道守衛：`cannot_demote_self`（不能撤銷自己）與 `last_admin`
（撤銷後不得歸零）。**兩者可達性不對稱**——經由端點時 `last_admin` 到不了（只有
管理員能呼叫，系統只剩一位時他唯一能撤的就是自己，先撞 `cannot_demote_self`）；
它守的是呼叫者與目標不同人的路徑。

**授予在資料層面是不可逆的**，方向和直覺相反：管理員當下就讀得到全站會員的
身分證字號與收款帳號（提領作業台維持全碼），撤回權限撤不回已經被看過的資料。
「授錯了撤回即可」只在權限層成立。這是 UI 兩個方向都要確認框的理由。

授予／撤銷與停權／恢復都**只在詳情面板裡**：兩者同屬「對一個人的狀態做判斷」，
做之前該先看清楚他是誰。分類與位置的判準見 `ui-ux-guidelines.md` §11。

管理後台入口在導覽列本身（不藏在頭像下拉），帶待處理提領筆數的 badge。

**後台資料快取**：提領（依狀態篩選）、會員（未輸入搜尋時）與公告三個列表，切回分頁時先顯示上次讀到的
列表，並在背景重讀；提領的狀態篩選與會員區停在哪個子分頁也一併沿用。下列資料每次現讀、不從快取顯示：
會員詳情、會員搜尋結果、證件審核佇列、系統告警、推薦樹與其節點詳情，以及提領的件數與待匯款總額（讀到前顯示骨架）；導覽列的
待處理數是載入當下的快照。快取只存在記憶體，離開 `/admin`、登出、換帳號或後台分頁內的讀取或寫入回 403 即
清空，從不寫入 `sessionStorage`／`localStorage`（提領資料含未遮罩的身分證字號與收款帳號，見 §10.4）。

提領列表的最新一次讀取確認前，列上與工具列的匯款類操作暫停：標記已匯款、勾選與批次標記已匯款、CSV 匯出
與查看證件停用，匯款作業面板與手機卡片展開後的匯款資訊不顯示、沒有複製鈕（更新中是骨架，失敗或等候過久寫
「資料未確認，暫停顯示」）；已打開的單筆確認框照常可送出（框內寫開框當下的資料時間），批次確認框則隨暫停
關閉、請重新勾選。退件、代為結案、查看歷史、證件審核、公告與告警的操作不受影響（後端狀態機擋
不合法的轉換）。讀取失敗或等候過久時保留舊列並標示資料時間（讀取回 403 時不保留），收款銀行、帳號與匯款
金額改為遮蔽，直到下一次讀取確認。任何後台寫入送出到回應之間、以及 CSV 匯出收集期間，不能切換分頁。
寫入沒收到伺服器確認（斷線、5xx）一律當「結果不明」、不說失敗：重讀列表，並以固定文案請 admin 確認狀態
後再決定（標記已匯款與批次另提醒「若款項已匯出請勿重匯」，公告建立提醒先確認列表再決定是否重發）；後端
明確拒絕（4xx）才照原文說失敗。
快取保證的是「不讓匯款依據比沒有快取時更舊」——同一頁停留過久的資料仍會過期，介面以資料時間提示，停留
過久時建議先重新整理（門檻見 `src/components/admin/useAdminList.ts` 的具名常數）。

### 13.1 會員驗證（會員身分）

**為什麼**：業主需要在線下（門市/活動）當場確認「來的人是不是會員、會籍還有沒有效」；
會員之間在活動或合作場合也需要當面確認對方是不是有效會員。推薦碼是公開可分享的，
拿它當身分等於誰都能冒充，因此身分驗證自成一套。

**流程**：會員在「我的 QR」（`/dashboard/qr`）的**會員驗證碼**分頁出示**動態短效碼**
（90 秒，到期前自動換發）→ **會籍有效的會員或管理員**在同一頁的**掃描驗證**分頁用
相機掃描 → 後端驗簽後回**姓名 + 會籍四態**（`active`/`expiring`/`expired`/`suspended`，
與推薦網絡節點同一套 `deriveNodeStatus`）。**一般會員看到的姓名是遮罩的**（王○明，
與推薦網絡二代以上同一支 `maskNameByGen`），管理員看全名；回應以 `nameMasked` 明示，
前端據此加上隱私說明。舊路徑 `/admin/verify` 轉址到掃描分頁。

**安全**：QR 內容是 HMAC 簽章的不透明 token（payload 僅隨機 UUID + 到期，無姓名/電話/
身分證），一律後端解析；解析端點 `POST /members/verify` **不在 `/admin/*` 命名空間下**，
授權寫在 handler 內：管理員放行，其餘人以 `deriveNodeStatus` 判定必須是
`active`/`expiring`（停權與會籍過期一次涵蓋），否則 403 `verifier_not_eligible`。
同一掃描者每分鐘上限 30 次（`bump_rate_limit`，fail-open），超過回 429 `rate_limited`
——猜 token 本來就不可行，這道防的是「側錄一批他人正在顯示的 QR 再批次驗證」。
缺 `MEMBER_TOKEN_SECRET` 一律 fail-closed（不以空金鑰簽發或驗證）。「驗證碼過期」與
「會籍過期」是不同語意，前端分別呈現。

**稽核**：每次成功驗證寫一筆 `member_verify_logs`（`verifier_id`＝掃描者、會員、時間），
寫入失敗即擋下驗證（fail-closed）。查閱走 Supabase Studio，目前無前端介面。

> **相機頁放哪的判準**：需要全螢幕或裝置權限的即時互動（如相機掃碼）走**獨立路由**；
> 資料管理類走後台分頁區（`AdminConsole`）的 **Tabs**（手機與桌面都是釘死的 4 欄一列，硬加會壞版面）。
> 掃描開放給一般會員之後，那條獨立路由從 admin 區搬到會員區的 `/dashboard/qr`，
> 判準本身不變。

### 13.2 推薦樹查帳

**為什麼**：會員來問「為什麼沒拿到獎金」、提領前要核對點數、懷疑某筆付款三代獎金發錯時，
admin 要能「先找到一個人」看他的推薦線與逐筆發獎，不必到資料庫手查（第 6 波 W5-70、W6-5～7、
W6-15～21）。

**入口與瀏覽**：會員管理的第三個次分頁「推薦樹」。預設是搜尋框（姓名部分比對、推薦碼精確比對，
姓名與碼都先做 NFKC，碼另依 §7.1 正規化）加頂層樹；每層逐層展開、分頁，顯示「已顯示 X / Y 位」，不靜默截斷。會員詳情的
「在推薦樹中查看」切到這裡並自動展開到該人。admin 看真名；不顯示身分證、電話、生日、銀行帳號、
email。

- 樹的父子關係只看推薦邊（`referral_edges`）。樹與搜尋收「曾有過訂閱，或在推薦邊上」的人；頂層＝
  其中沒有推薦人者。節點顯示「第 N 層」（從頂層算）；會籍只顯示到期日，已到期／停權用徽章，「剩 N 天」只在詳情（W6-26）。
- 往上的推薦關係在 50 步內重複（在環上或往上接進環）的人，不會出現在頂層，集中在頂層最後的
  「無法接上推薦樹的會員（N）」群組，N=0 時不顯示。往上超過 50 層的人只能開詳情，不在樹上定位。
- 樹與詳情每次現讀，不進後台快取，也不記成回後台時的預設次分頁。

**「該拿」與發獎同一套規則**：第 1～3 代該拿的人由 `referral_award_chain` 算出，讀法與停發條件和
`pay_referral_generations` 相同（§7.2、§8.2；第 1 代讀會員資料的推薦人、第 2～3 代讀推薦邊；收獎者是
付款人本人即成環停發）。停權、到期、未加入推薦計畫**照發**，畫面寫「獎金照常入帳，但目前不可提領
（原因）」，原因依 §10.1 提領守衛順序取第一個。兩者口徑由等價測試釘住。

**付款與三代獎金**：事件＝已完成的付款單（冪等鍵取對應訂閱）與已領取的推薦王 credit（§8.3）。
每一代的結果：已發、缺漏、收獎人不符、不適用（沒有這一代）、成環停發、無法判定、已裁不補。付款人、第 1 代、
第 2 代任一人的推薦人在付款之後才變動或才實際寫入（含晚到開通：推薦人變動時點記的是較早的付款時點，
實際寫入卻在被審的付款之後；付款人本人的推薦人若正是這筆付款寫入的則不算）、第 1 或第 2 代那位目前的會員資料推薦人與推薦邊不一致
（推薦邊改線沒有時間戳，只能看現況），或付款單找不到對應訂閱，一律「無法判定」——與 §8.3 自癒、首次發獎同一閘門（付款單找不到訂閱是後台獨有的原因：
自癒的候選本來就只看有訂閱的付款），這種情形不算缺漏。無法判定的付款卡寫「請停下回報業主，勿依現況補發」；換線紀錄的時間是付款時點，
晚到開通時資料實際寫入較晚。只顯示實拿金額。

業主已裁不補（§8.3）的事件，沒發的各代顯示「已裁不補」，不算缺漏、不列入異常；只看該事件的有效裁決，撤回後恢復原判定，
同一會員其他事件的缺漏照常標示。〔實作〕`20261225000002_admin_reward_ruled_no_pay.sql`

**自動標異常**（只標在節點與詳情上）：獎金缺漏、收獎人不符、推薦關係成環、自己推薦自己、
點數跨表核對不符。節點只
檢查最近 50 筆付款事件，超過時標「只檢查最近 50 筆」；詳情掃全部。會員資料的推薦人與推薦邊不一致時
只寫資訊提示，不算異常。

**換線紀錄**：列出曾有過的推薦人（無順序）與新約付款單指定的推薦人（有時間）；只有最新一筆在推薦人
變動時點與付款時點相同時寫「已生效」，其餘寫「現有資料無法確認是否生效」。

**點數來源**（W6-18）：詳情最後一區逐列列出這位會員的帳本（分類、金額、異動後餘額；推薦獎勵帶
第幾代、付款人與付款時點，新約清空帶觸發它的付款時點，提領帶提領單狀態），並做四條跨表核對，任一條不成立即標「點數跨表核對
不符」：(1) 每張提領單（含退件）恰有一筆金額 −(金額＋手續費) 的扣款；(2) 退件的提領恰有一筆
+(金額＋手續費) 的退款，未退件的不得有退款；(3) 沒有對不上本人提領單的扣款，也沒有指向別人提領單的退款；(4) 新約清空的金額＝
−max(清空前的餘額, 0)，「清空前」只算時間早於清空那一筆的帳。延遲補沖的清空（§8.4 新約重置）以告警
快照為準，只寫資訊。清空當下若有別筆交易同時寫入，(4) 可能差一筆，畫面會寫出這點。

〔實作〕`supabase/migrations/20261116000001_referral_award_chain.sql`～`20261116000005_admin_referral_ledger_audit.sql`、
`supabase/functions/api/admin-referral-tree.ts`、`supabase/functions/_shared/admin-referral-contract.ts`、
`src/components/admin/referral-tree/`

---

## 14. 已知落差與未實作項目

本節是規格與實作**刻意記錄的差距**，避免被反覆「重新發現」。
落差消除時請一併刪除該列；不必另外解釋「為什麼沒有」——規則見
`.claude/rules/document-writing.md`。

| # | 項目 | 現況 |
|---|---|---|
| 1 | 身分證字號唯一性檢核（§4.2） | `profiles.national_id` 無唯一約束、`/auth/register` 未檢查 |
| 2 | 到期前 Email 提醒（§6.1） | 未實作；目前只有站內倒數 banner |
| 3 | 推薦王 credit 的過期機制 | 無過期設計，credit 永久有效 |
| 4 | `FeatureContext` 功能旗標（§3） | **兩側都是 stub 且未接線**：`src/contexts/FeatureContext.tsx` 回傳硬編全 true、`refreshFeatures` 是 no-op；後端 `/admin/features` 也回硬編全 true，且無人呼叫。因此 `ProtectedRoute` 的「功能停用」UI 路徑目前不可達、無 e2e 情境 |
| 5 | 姓名格式規則的兩項未結清查證（§4.2） | ①`HAN_RANGE`（`㐀-鿿`＋`豈-﫿`）不含擴充 B 區以上與造字區，即戶政「缺字」問題——該正則原本只決定遮罩樣式，改當註冊關卡後同一落差的後果變成「完全無法註冊」。目前僅以「罕用字請聯繫客服」的錯誤訊息當逃生口，**未以既有 `profiles.name` 樣本查證實際族群規模**。②純羅馬拼音登記姓名（依《姓名條例》部分原住民族可單獨以羅馬拼音登記法定姓名）的分隔慣例未查證；外文模式目前只允許英文字母與單一半形空格，若官方轉寫慣例另有分隔符號則會誤擋 |
| 6 | 端點命名 `/tasks/current-month-top`（§9.1） | 語意是個人當月推薦進度，命名待改為 `/tasks/current-month-progress`；牽動前端呼叫點與 `supabase/functions/_shared/api-contract.ts` 常數，尚未執行 |
| 7 | 到期前提前續訂（§6.1 續約提醒） | 會籍有效的會員進不了結帳頁：`resolveCheckoutPageRedirect`（`src/utils/registrationFlow.ts`）對 `accountStatus === 'active'` 一律回 `/dashboard`，只能等失效後再續。因此我的訂閱卡在 30 天內只倒數、不放續訂鈕（`showsRenewalCta`）；修好時把鈕放回 |
| 8 | 讀取失敗被當成「已失效／不存在」的其餘端點（§5.3） | `supabase/functions/api/index.ts`：①`/members/verify`：掃描者自身會籍讀取失敗誤擋、被掃者 `profiles.suspended_at` 讀取失敗當未停權（停權者通過掃描）②`/referrals/debug/:userId`（admin、無前端呼叫者）。`/subscriptions/status` 與 `/payuni/prepare` 已改 fail-closed（#360） |
| 9 | 會員列表的狀態篩選／排序（§13） | 後端 `GET /admin/members` 已收 `status`／`sort` 參數，`MemberManagement` 只接了搜尋（`search`），畫面上沒有篩選與排序 |
| 10 | 提領狀態更新與批次不透傳冪等旗標（§10、§13） | `supabase/functions/api/index.ts`：`admin_update_withdrawal_status` 對「已是該狀態」回成功並帶 `idempotent`，但 `/admin/withdrawals/:id/status` 與 `/admin/withdrawals/batch-mark-paid` 不透傳，前端分辨不出重複標記已匯款 |
| 11 | 提領管理讀取失敗被讀成 200（§13） | `supabase/functions/api/index.ts` 的 `/admin/withdrawals`：統計查詢的錯誤被忽略（件數與待匯款總額回 0）；附屬查詢（姓名、證件簽名網址、事件歷史）也不檢查錯誤，回空姓名、「未設定」身分證、空歷史，證件顯示未上傳 |
| 12 | 公告與證件審核讀取失敗被讀成 200（§13） | `supabase/functions/api/index.ts`：`/admin/announcements` 不檢查查詢錯誤（回空清單）；`/admin/id-reviews` 的證件簽名網址不檢查錯誤（證件顯示未上傳，審核者可能因此誤退件） |
| 13 | 提領 CSV 匯出的補償式變動（§13） | 匯出以 offset 逐頁收集，前端核對每頁的總數、收完的筆數與重複 id；收集途中一筆新進最前、另一筆同時離開篩選時，核對全數通過但檔案錯一筆。根治要 `/admin/withdrawals` 支援 keyset 分頁或快照讀取 |

---

## 15. 監控與隱私（PostHog EU）

前端以 PostHog（歐盟區）記錄頁面瀏覽與操作錄影，用於找出使用者卡關的位置（業主裁決 W4-35～37）。

**只在正式站開啟**：key 在 `config/posthogTarget.ts`（`phc_` 寫入 key 為公開值，commit 在 git）。只有正式站一個 project（免費方案限 1 個，W5-68）：main 建置注入正式 key；develop 與其他分支的 key 為佔位值，不注入。key 為佔位值、沒有 `CF_PAGES_BRANCH` 的本機建置、journey（外部指定 Supabase project）一律不注入，執行期不載入 SDK、不送任何請求。`VITE_ANALYTICS=off`（Pages 環境變數，重新部署即生效）可緊急關閉；`VITE_ANALYTICS_SAMPLE`（0～1，預設 1＝全錄）可降低錄影比例。

**載入**：`window load` 後等瀏覽器 idle 才動態載入 SDK，不進 entry；SDK 用 `posthog-js/dist/module.slim` 只掛錄影擴充（`SessionReplayExtensions`）——預設入口的 logs、conversations 等擴充會依 PostHog 專案端的遠端設定自行啟動（攔截 console 外送、身分表單收姓名與 Email），前端沒有選項能關，所以不載入；`posthog-js` 釘精確版本，升版時由 `analyticsPrivacyWorstCase.test.ts`（最壞遠端設定）把關；錄影元件由 PostHog 資產網域 `eu-assets.i.posthog.com` 外部載入（第三方腳本不受 lockfile 控制、可讀 DOM，業主已接受，W5-37），且只載入釘版本的路徑（`strict_script_versioning: true`，載不到就不錄、不退回未釘版的最新檔）；PostHog 專案設定檔 `/array/<token>/config.js` 一定會被執行，這是對廠商信任的剩餘風險，日後補完整 CSP 時處理。

**不錄的範圍**：`/payment/*` 與 `/admin*` 不啟動錄影（`recordingAllowed`），且路由層以 `PrivateRegion` 整塊 block；身分證、手機、生日、銀行代號與帳號、證件照欄位群組帶 `ph-no-capture` block class。其餘頁面全文字與輸入遮罩，DOM 屬性採白名單（僅保留 class、style、type、role、id 等非內容屬性，W5-38）。新增敏感欄位時，把 `privateClass()` 併進欄位群組根容器，或設對 `type`／`autocomplete`（`src/utils/analytics/sensitiveFields.ts` 與其測試掃描漏網）。

**匿名**：不送 email、姓名，永不 identify，只有 PostHog 匿名 id（存於 localStorage 的 `ph_<key>_posthog`，與 §10.4 的提領資料是不同的鍵）；登出、換帳號、無效 session 時 `reset(true)` 連裝置 id 一併重置。事件網址一律去掉 query 與 hash（邀請 token、付款單號不外送）。不收 IP／地理位置的真正保證是 PostHog 專案設定「Discard client IP data」，前端只附 `$geoip_disable` 輔助。

**前端明確寫死的選項**：`capture_exceptions`、`capture_heatmaps`、`capture_dead_clicks`、`enable_recording_console_log`、`recordHeaders`／`recordBody`、`captureCanvas` 皆為 false（PostHog 對未設定的選項會採專案端遠端設定，所以不依賴專案設定）。

〔實作〕`src/utils/analytics/`（`analyticsGate.ts`、`analytics.ts`、`analyticsRuntime.ts` 在 entry；`analyticsConfig.ts`、`posthogClient.ts` 與 SDK 在動態 chunk）、`src/hooks/usePageview.ts`、`src/components/common/PrivateRegion.tsx`、`config/posthogTarget.ts`。

**付款頁事件（自有資料庫，不經 PostHog）**：會員按付款後記三個步驟——`submit`（送往統一金流前）、`leave`（離開結帳頁）、`back`（又回到結帳頁），用來判斷付款卡在哪一段。存在 `payment_checkout_events`：訂單、步驟、瀏覽器字串（最多 300 字）、時間；不存 IP、姓名、Email、電話，90 天後刪除，只有後端讀得到。端點 `POST /payuni/checkout-event` 不需登入（換頁當下的 `sendBeacon` 帶不了登入憑證），憑單號寫入、只收 24 小時內的單、每 IP 每 10 分鐘 1500 次，一律回 204，不透露單號是否存在。限流計數會短暫存 IP（既有機制，最多 2 天）。

〔實作〕`supabase/functions/api/checkout-events.ts`、`src/utils/checkoutTrace.ts`、`20261224000001_payment_checkout_events.sql`

---

## 附錄：關鍵實作索引

| 主題 | 檔案 |
|---|---|
| 業務常數（金額/門檻） | `supabase/migrations/20260719000002_reward_config.sql` |
| 三代發獎 | `20260724000003_pay_referral_generations.sql` |
| 新下線判準（pair-history） | `20260724000004_apply_referral_side_effects_pair_history.sql` |
| 推薦王多張 credit | `20260724000002_referral_king_multi_credit.sql` |
| 任務續約連動發獎 | `20260724000005_claim_cascade_reward.sql` |
| 獎勵來源分類 | `20260725000002_reward_source_lifecycle.sql` |
| 提領守衛 | `20260720000001_wave4_guards.sql` |
| 會籍兩態 | `20260721000001_remove_grace_status.sql` |
| 續約雙模式 | `20260716000008_renewal_modes.sql` |
| 付款完成 user 層級鎖 | `20260802000001_payment_user_lock.sql` |
| fresh 清空帳本（ledger_reset + 補沖自癒） | `20260802000002_fresh_ledger_forfeit.sql` |
| 補繳計畫（backfillPlan 雙副本＋共用案例表） | `supabase/functions/api/tw-dates.ts`、`src/utils/twDate.ts`、`_shared/backfill-cases.ts` |
| 預設推薦人 | `20260726000101`～`20260726000102`、`/payuni/prepare` fresh 未填碼分支 |
| 前端業務常數 | `src/utils/constants.ts` |
| 監控與隱私（PostHog） | `config/posthogTarget.ts`、`src/utils/analytics/` |
| 前後端共享契約 | `supabase/functions/_shared/api-contract.ts` |
