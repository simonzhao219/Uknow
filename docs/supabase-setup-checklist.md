# Uknow — Supabase Dashboard 手動設定清單

> 本清單涵蓋**程式碼與 migration 之外、必須在 Supabase 後台手動完成**的設定。
> 完成後 `api` Edge Function（PayUni 付款、Email OTP）才能正常運作。

## 適用範圍：每個環境各做一次

本專案有**兩個 Supabase 環境，各自獨立的資料庫、金鑰與 Secrets**，
兩邊都要各自跑完這份清單（Secrets 不會跨環境共用）：

| 環境 | Supabase 形態 | ref 的真相在 | 用途 |
|---|---|---|---|
| develop | 正式專案底下的 **persistent branch**（名稱 `develop`） | `config/supabaseTarget.ts` | 可安全驗證的真後端 |
| main（正式站） | **正式專案**本身 | `src/utils/supabase/info.tsx` | 正式站，部署需人工核准 |

> **核准 production 部署時找對那一筆**：`deploy-supabase.yml` 由 `workflow_run` 觸發，Actions 列表上它的分支欄
> 顯示的是**預設分支（develop）**，不是 main。晉升合併後要核准的，是建立時間**緊跟 main 那次 CI push run 完成**
> 的那筆「Waiting」run；核准後看 `/api/health` 的 `sha` 等於 main HEAD 才算完成。

> **前端版本比對的 LINE 告警**：`deploy-smoke.yml` 每 6 小時（另在 Pages 部署完成時）比對線上 `index.html` 的
> `<meta name="build-sha">` 與分支 HEAD。剛 push 的 30 分鐘內不符只警告，超過就紅並推 LINE（正式站標 P1）。
> 收到它代表 **Cloudflare Pages 沒部署到最新 commit**（2026-10-28 事故：main 建置在 clone 階段失敗，正式站停在舊版
> 18 小時），先看 Pages 的建置紀錄、必要時重新部署；細節見該 workflow 檔頭與 `scripts/check-deployed-assets.py`。

> **develop 是「分支」不是「另一個專案」。** 它由 Supabase 的 GitHub 整合
> （Branching）從正式專案長出來，有自己的 DB／API 金鑰／Edge Function／
> Secrets，但**掛在正式專案底下**——同一個組織、同一份帳單，在儀表板上要從
> 正式專案切分支才看得到。實務上有兩個後果：
> 1. **Secrets 是逐分支獨立的，不會從母專案繼承**
>    （[Supabase 文件](https://supabase.com/docs/guides/deployment/branching/configuration)：
>    "Secrets set for one branch are not automatically available in other
>    branches"）。所以新分支一開始**一把都沒有**，這份清單的步驟 1 要在
>    develop 上**完整再做一次**——漏做的症狀是付款直接失敗
>    （`PayUni 環境變數未設定`），不是靜默打到正式站。
> 2. 對分支按 Supabase 的 **merge**，等於把它的 migration 推進正式專案。
>    本專案的晉升走 GitHub PR（develop→main），不從 Supabase 儀表板 merge。
>
> ⚠️ 真正會打到真金流的組合是**人為設錯**：develop 上把 `PAYUNI_SANDBOX`
> 設成 `false`（或刪掉），同時又存在 `PAYUNI_*` 正式憑證。這不是預設狀態，
> 但一旦發生沒有任何自動閘門會擋——develop 上這三個變數只該是 `PAYUNI_TEST_*`。

Journey 測試用的**拋棄式 preview branch** 另有自己的設定，
見 `e2e/journey/README.md`。

以下用 `<PROJECT_REF>` 代表目標環境的 ref，操作前先確認自己在哪個環境：

```
Dashboard : https://supabase.com/dashboard/project/<PROJECT_REF>
API base  : https://<PROJECT_REF>.supabase.co/functions/v1/api
```

> ⚠️ 正式站與 develop 的 PayUni 憑證**不共用，也不同變數名**：develop 用
> sandbox（`PAYUNI_SANDBOX=true` + `PAYUNI_TEST_*` 三把），正式站用正式憑證
> （`PAYUNI_SANDBOX=false` + `PAYUNI_*` 三把）。細節見下一節的表。

---

## ☑️ 步驟 1：設定 Edge Function 環境變數（Secrets）

**導覽**：Dashboard → **Project Settings**（齒輪）→ **Edge Functions** → **Secrets**
（ `https://supabase.com/dashboard/project/<PROJECT_REF>/settings/functions` ）

> Secrets 是**整個 project 共用**的，所有 Edge Function（含 `api`）都會讀到，
> 不需逐一函數設定。

**兩個環境要設的變數名不一樣**，因為 `resolvePayuniConfig()`（`api/index.ts`）
先由 `PAYUNI_SANDBOX` 決定 mode，再**只認該 mode 那一套前綴**的三把憑證：

| 環境 | `PAYUNI_SANDBOX` | 要設的三把憑證 | `FRONTEND_URL` |
|---|---|---|---|
| develop | `true` | `PAYUNI_TEST_MER_ID`／`PAYUNI_TEST_HASH_KEY`／`PAYUNI_TEST_HASH_IV` | `https://develop.uknow.pages.dev` |
| 正式站 | `false` | `PAYUNI_MER_ID`／`PAYUNI_HASH_KEY`／`PAYUNI_HASH_IV` | `https://uknow.com.tw` |

| 變數名稱 | 值 | 說明 |
|----------|-----|------|
| `PAYUNI_(TEST_)MER_ID` | （PayUni 商店代號） | PayUni 後台取得 |
| `PAYUNI_(TEST_)HASH_KEY` | （32 字元） | PayUni 後台「Hash Key」 |
| `PAYUNI_(TEST_)HASH_IV` | （16 字元） | PayUni 後台「Hash IV」 |
| `PAYUNI_SANDBOX` | `true` / `false` | develop 填 `true`；正式站填 `false` |
| `FRONTEND_URL` | 見上表 | **結尾不要加 `/`**；用於 CORS 白名單與付款完成導回頁 |
| `MEMBER_TOKEN_SECRET` | 自行產生的隨機字串 | 會員驗證碼的簽章密鑰，見下方說明 |

> **`MEMBER_TOKEN_SECRET`**（會員驗證 QR，規格書 §13.1）不是跟誰申請的憑證，
> 是**你自己產生**的隨機字串——後端用它對驗證碼做 HMAC 簽章與驗章，等同「防偽
> 印章」。產生方式：`openssl rand -base64 32`，把輸出貼進來即可。
>
> **develop 與正式站各設一把、且值要不同**：這樣 develop 的密鑰外流也偽造不了
> 正式站的碼。缺這把時驗證端點一律回 500（fail-closed）——刻意不以空字串當
> 密鑰硬跑，否則任何人都能自算出「合法」的碼，等於完全沒有防偽。
> 密鑰可隨時更換；換掉當下未被掃描的碼會失效，但驗證碼壽命只有 90 秒，
> 實務影響幾乎為零，這也是外流時最簡單的補救。

> ⚠️ **`FRONTEND_URL` 同時決定「要不要放行 Cloudflare Pages 預覽網域」**
> （`resolveCorsOrigin()`）：這個值本身是 `*.uknow.pages.dev` 時，視為預覽
> 環境，放行其他 `*.uknow.pages.dev`；是正式網域時，**只認自己**。
> 所以正式站的 `FRONTEND_URL` 必須**正好**是使用者實際造訪的網域
> （`https://uknow.com.tw`）——填錯不只是導回頁壞掉，整個前端會被 CORS 擋成
> `Failed to fetch`。改這個值前先確認線上實際用哪個網域。

> ⚠️ **三把憑證必須成套、同源，缺一角就整組失敗**（刻意的）。舊版程式對每個
> 欄位各自 `PAYUNI_TEST_X || PAYUNI_X` 逐欄回退，只要測試站憑證缺一角，正式站
> 的金鑰就會被混進 sandbox 端點，PayUni 回傳帶「(模擬)」浮水印的授權失敗。
> 現在改成缺任何一把就在建單當下明確拋錯，訊息會直接寫出缺哪個變數。
>
> 也就是說：**develop 只設 `PAYUNI_SANDBOX=true` 而沒設 `PAYUNI_TEST_*`，
> 付款會直接壞掉**（錯誤訊息：`PayUni 環境變數未設定（mode=sandbox）`）。
> 這是漏設時的預設症狀——會擋下來，不會靜默走錯環境。

> ⚠️ `SUPABASE_URL` 與 `SUPABASE_SERVICE_ROLE_KEY` 由 Supabase **自動注入**，
> **不需要**手動新增。

### 完整對照：Edge Function 到底讀哪些變數

以下是**唯一權威清單**，來源是 `api/index.ts` 裡實際的 `Deno.env.get()`
與 `read()` 呼叫。2026-07-26 盤點時，正式站的 Secrets 有一半是舊系統遺留、
從未被任何程式讀過——沒有這張表就分不出「不敢刪」與「不必留」。

| 變數 | 誰負責設 | 說明 |
|---|---|---|
| `SUPABASE_URL` | Supabase 自動注入 | 別手動新增 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase 自動注入 | 同上 |
| `SUPABASE_DB_URL` | Supabase 自動注入 | 同上 |
| `DEPLOY_SHA` | `deploy-supabase.yml` 自動寫入 | 供 `/health` 回報線上版本 |
| `FRONTEND_URL` | **你** | 導回頁 + CORS 白名單（見上方警告） |
| `PAYUNI_SANDBOX` | **你** | 決定用哪一套憑證與端點 |
| `PAYUNI_(TEST_)MER_ID` / `_HASH_KEY` / `_HASH_IV` | **你** | 依 mode 擇一套，成套或整組失敗 |
| `MEMBER_TOKEN_SECRET` | **你** | 會員驗證碼（§13.1）的簽章密鑰；缺了驗證端點一律 500 |
| `REFERRAL_INVITE_SECRET` | **你** | Email 邀請連結的簽章密鑰（`openssl rand -hex 32`，每個環境各一把、值不同）；缺了寄邀請與接受邀請都回 503 `disabled` |
| `REFERRAL_EMAIL_INVITE_ENABLED` | **你** | Email 邀請的寄信總開關，`true` 才寄（kill switch）；關掉不影響已寄出的連結 |
| `RECONCILE_SECRET` | **你** | 內部排程端點的門票（對帳、告警查詢、刊登照片孤兒清理、排程狀態）。正式站與 develop 都要設（pg_cron 經 Vault 帶同一把打進來，見步驟 8），且**須與正式站同值**（GitHub 只有一份 `secrets.RECONCILE_SECRET`） |
| `PHOTO_PURGE_LIVE` | **你**（只有正式站） | pg_cron 觸發的刊登照片清理，`true` 才實刪；沒設就 dry-run。**正式站設 `true`、develop 不設**。GitHub dispatch 仍看 repo variable 的 `PHOTO_PURGE_LIVE`，兩邊不一致時看門狗每日推 LINE |
| `RECONCILE_THRESHOLD_MINUTES` | 選用 | 未設時預設 20 |
| `DEV_CORS` | 選用 | 開發旗標，放行 localhost |

**不在這張表上的變數，程式一律讀不到。** 盤點時發現的遺留物包括
`DATABASE_URL`（程式讀的是自動注入的 `SUPABASE_DB_URL`）、`PAYUNI_API_URL`
（端點在 `resolvePayuniConfig()` 內依 mode 寫死）、`VITE_PAYUNI_PAYMENT_URL`
（`VITE_` 是前端建置期前綴，放在這裡不會被任何人讀到）、
`PASSWORD_ENCRYPTION_KEY`、`RESEND_API_KEY`（零引用，git 歷史裡也從未出現）。

> 💡 **寄信憑證不在這裡。** 掛 custom SMTP 時帳密是填進 **Authentication →
> Emails → SMTP Settings**（步驟 2-1），不是 Edge Function Secrets——
> Auth 服務不讀這裡的變數。上面那個零引用的 `RESEND_API_KEY` 就是誤填在
> 此處的遺留物，設了也不會有任何效果。

### ⚠️ 存檔後需重新部署

Secrets 變更後，正在執行的函數實例不會立即生效。
請重新部署 `api`（Dashboard → **Edge Functions** → `api` → **Deploy**），
或推一個 commit 讓 `deploy-supabase.yml` 在 CI 綠後自動部署。

---

## ☑️ 步驟 2：設定寄信（寄件信箱 ＋ OTP 模板）

信**不是** `api` Edge Function 寄的——是 Supabase Auth（GoTrue）寄的。
所以「改寄件者」改的是本步驟的 Dashboard 設定，**不是程式碼**；
步驟 1 的 Secrets 也與寄信無關（Auth 服務不讀 Edge Function 的變數）。

### 2-1 寄件信箱：掛 Custom SMTP

**沒掛 custom SMTP＝真實用戶收不到驗證碼。** 內建寄信服務有兩個限制，
第一個是硬阻斷、不是配額問題：

1. **只寄得到專案 organization 的團隊成員信箱**，其他一律失敗並回
   `Email address not authorized`（[官方文件](https://supabase.com/docs/guides/auth/auth-smtp)）。
   也就是說沒掛之前，只有你自己收得到信，外部註冊者一個都收不到。
2. 每小時個位數配額、且**明示無 SLA**，官方定位是「試玩與團隊內部測試用」。

本專案寄件身分用官方帳號 `admin@uknow.com.tw`（Google Workspace），
走 Google 自己的 SMTP。

**先決條件（Google 側，做一次即可，非逐環境）**

| 順序 | 在哪 | 做什麼 |
|---|---|---|
| 1 | Admin console → **安全性 → 驗證 → 兩步驟驗證** | 確認「**允許使用者產生應用程式密碼**」為開啟 |
| 2 | `admin@uknow.com.tw` 本人 → `myaccount.google.com` | 該帳號**開啟兩步驟驗證**（沒開就產不出應用程式密碼） |
| 3 | `myaccount.google.com/apppasswords` | 產生應用程式密碼，名稱填 `Supabase SMTP`，得到 **16 碼** |

> ⚠️ 2025 年起 Google 已不接受用帳號登入密碼對 `smtp.gmail.com` 驗證，
> 「低安全性應用程式存取」選項也已移除。**只有應用程式密碼或 OAuth 2.0 可行**，
> 填錯的症狀是 Supabase 測試寄信回 `535 Username and Password not accepted`。

**Supabase 側（⚠️ 兩個環境各做一次，分支不繼承母專案的 SMTP 設定）**

**導覽**：Dashboard → **Authentication** → **Emails** → **SMTP Settings**
（ `https://supabase.com/dashboard/project/<PROJECT_REF>/auth/smtp` ）

| 欄位 | 值 |
|---|---|
| Enable Custom SMTP | 開 |
| Sender email | `admin@uknow.com.tw` |
| Sender name | `Uknow` |
| Host | `smtp.gmail.com` |
| Port | `587`（STARTTLS；用 `465` 則是 SSL，兩者皆可） |
| Username | `admin@uknow.com.tw`（**完整位址**，不是 `admin`） |
| Password | 上面產生的 **16 碼應用程式密碼**（不是 Google 登入密碼） |

> ℹ️ Host 填 `smtp.gmail.com` 時 Supabase 會顯示黃色提示「the SMTP provider
> you entered is designed for sending personal rather than transactional email」。
> 那只是依 host 名稱判斷，**不影響功能**；它警告的 deliverability 風險正是
> 下面 DNS 那四筆在解決，補齊後風險就消掉了（提示文字會一直在）。

> ⚠️ **develop 刻意用不同的寄件者**（`ThinkSeek2026@gmail.com` / `Uknow Dev`），
> 不是漏設。理由是隔離寄件信譽：dev 的測試信若走 `admin@uknow.com.tw`，
> 會吃掉正式站每日 2,000 封的額度，退信與垃圾申訴也會累積到正式網域頭上。
>
> **代價要知道：develop 驗不出寄信驗證性的問題。** 它的 `From:` 網域是
> `gmail.com`，SPF/DKIM/DMARC 全部由 Google 自己的記錄擔保，必然通過——
> 跟 `uknow.com.tw` 的 DNS 狀態完全無關。所以「develop 收得到信」**不構成**
> 正式站收得到信的證據。這一項要靠下面的 mail-tester 直接驗網域，
> 不要用 develop 註冊流程代替。
> ⚠️ **存檔後一定要接著調限流**，否則會從「幾乎不能寄」換成「每小時只能寄 30 封」：
> Supabase 對新掛上的 custom SMTP 一律先壓到 **30 封／小時**保護寄件信譽。
> 到 **Authentication → Rate Limits**
> （ `https://supabase.com/dashboard/project/<PROJECT_REF>/auth/rate-limits` ）
> 把 *Rate limit for sending emails* 調到符合實際註冊量。漏調的症狀是註冊
> 尖峰時段部分用戶收不到信，且**只在 Auth logs 看得到**，前端只會顯示逾時。

**DNS（Cloudflare，做一次即可，非逐環境）**

**Dashboard 設對了不代表信到得了。** SMTP 那頁只決定「用誰的伺服器寄」，
收信方要不要採信是 DNS 說的。這四筆缺任何一筆，Supabase 側全綠、
Auth logs 也乾淨，信照樣進垃圾桶。

| 記錄 | 值 | 怎麼確認 |
|---|---|---|
| SPF（`uknow.com.tw` TXT） | `v=spf1 include:_spf.google.com ~all` | **全網域只能有一筆 SPF**；已有第三方就併進同一筆加 `include`，不要新增第二筆（兩筆＝SPF 直接失效） |
| DKIM（`google._domainkey` TXT） | Admin console → **應用程式 → Google Workspace → Gmail → 驗證電子郵件**，金鑰長度 2048，產生後貼上 | 產完要回 Admin console 按**開始驗證**，只加 DNS 不算完成 |

> ℹ️ **2048 位元金鑰在 zone 檔裡會呈現成兩段引號，那是正確的、不是被截斷。**
> DNS 單一 TXT 字串上限 255 字元，而 2048-bit RSA 公鑰的 base64 是 392 字元，
> Cloudflare 會自動切分（第一段是 `v=DKIM1; k=rsa; p=` 加 237 字元剛好湊滿
> 255），收信方會自己接回去。**貼上時整串貼一次就好，不要自己加引號分段。**
> 想確認沒被截斷就把兩段接起來數長度：392 字元 = 完整的 2048-bit 金鑰。
| DMARC（`_dmarc` TXT） | `v=DMARC1; p=quarantine; rua=mailto:admin@uknow.com.tw` | policy 比 `p=none` 嚴時，SPF/DKIM 不是建議而是**前提**；`rua` 要指向自己收得到的信箱 |
| MX（`uknow.com.tw`） | `smtp.google.com`，priority `1` | 與寄信無關，但**沒有 MX 就收不到退信通知**——見下方 |

四筆都要 **DNS only**（Cloudflare 的雲要灰色）。MX 與 TXT 本來就不能走 proxy。

> ⚠️ **沒有 MX 的真正代價是失去回饋管道，不是收不到信。** 寄信透過
> `smtp.gmail.com` 不查 MX，所以缺 MX 不會讓任何一封信寄不出去。但退信
> 通知（bounce）是寄回寄件者信箱的——沒有 MX，這些通知全部蒸發。於是
> 「使用者收不到驗證碼」不會產生任何可觀測訊號：前端只是停在等待輸入、
> Auth logs 顯示寄送成功、寄件信箱收不到退信。**「沒有人反映問題」在這個
> 狀態下不是證據**，因為唯一會反映問題的那條線被斷掉了。

> ⚠️ 2026-08-17 盤點：SPF / DKIM / MX 當時**一筆都不存在**（只有 `_dmarc`
> 與一筆 `google-site-verification`），而正式站的 custom SMTP 早已啟用、
> 寄件者已是 `admin@uknow.com.tw`。也就是說 DMARC 一直在 fail，而上面說的
> 三重靜默讓它完全不可見。**同日已補齊四筆並端到端驗證通過**：拿一封
> 真實的正式站 OTP 信跑 mail-tester，10/10、SpamAssassin 0.1（門檻 −5），
> `SPF_PASS` ＋ `DKIM_VALID` ＋ `DKIM_VALID_AU` ＋ `DKIM_VALID_EF` 皆命中，
> 即 DKIM 已用 `d=uknow.com.tw` 簽名並與 `From`／envelope-from 雙向對齊。
>
> 留這條紀錄是因為結論不在「缺了記錄」，而在**發現機制的缺口**：整件事是
> 靠人去讀 zone 檔才浮上來的，沒有任何一層在監看。要記得的教訓是
> **改寄件者之前先把 DNS 補齊**——順序顛倒的症狀是「改完之後所有人收不到
> 驗證碼」，而且會被誤判成 Supabase 設錯。

> ⚠️ 若該網域同時開了 **Cloudflare Email Routing**，它會自行接管 MX 並插入
> 自己的 SPF——與 Google Workspace 併用時先確認 MX 仍指向 Google，
> 且 SPF 沒有被改寫成只認 Cloudflare。

**驗證方式**（Supabase 那頁按 Save 不算驗證）：

1. `nslookup -type=MX uknow.com.tw`、`-type=TXT uknow.com.tw`、
   `-type=TXT google._domainkey.uknow.com.tw`、`-type=TXT _dmarc.uknow.com.tw`
   四個都要有值
2. [Google Admin Toolbox CheckMX](https://toolbox.googleapps.com/apps/checkmx/)
   無紅字（Google 用自己的標準檢查自己的服務）
3. 從 `admin@uknow.com.tw` 寄一封到 [mail-tester.com](https://www.mail-tester.com/)。
   **別只看總分**——DMARC 只靠 SPF 也能過，DKIM 沒對齊時總分仍可能滿分。
   展開 SpamAssassin 明細找這條：

   > `DKIM_VALID_AU` — *valid DKIM signature from author's domain*

   **有這條才代表 DKIM 對齊到 `uknow.com.tw`**（只有 `DKIM_VALID` 不夠，
   Google 用預設 `*.gappssmtp.com` 金鑰簽時也會通過那條）。這是「耐用」
   與「勉強及格」的分界：SPF 遇到使用者設自動轉寄就會失效，DKIM 不會

4. **最後拿一封真實的 OTP 信重跑一次 mail-tester**。mail-tester 只驗到
   「Google 用這個網域寄信」這一段，Supabase 產生的信件本體是另一段——
   模板的 MIME 結構與字級只有真實信件測得出來（下表最後兩條就是這樣浮現的）

明細裡的橘色負分**一條都不用處理**。判準是「可控 **且** 量級有意義」，
兩個條件要同時成立；判垃圾信的門檻是 −5，下面全部加起來還不到 −0.3：

| 規則 | 分 | 可控？ | 處置 |
|---|---|---|---|
| `DKIM_SIGNED` | −0.1 | — | 任何帶簽名的信都會觸發的基準線，已被 `DKIM_VALID*` 三條 **+0.3** 蓋過 |
| `SPF_HELO_NONE` | −0.001 | ❌ | 講的是 **Google 出口主機**的 HELO 名稱沒有 SPF，不是我們的網域 |
| `RCVD_IN_MSPIKE_H2` | −0.001 | ❌ | Google 出口 IP 的信譽評級（average，且在白名單內） |
| `HTML_MESSAGE` | −0.001 | — | 模板本來就是 HTML |
| `HTML_FONT_SIZE_HUGE` | −0.001 | ⚠️ | 來自 OTP 碼**刻意放大的字級**——那是 UX 要的，不要為了 0.001 改小 |
| `MIME_HTML_ONLY` | −0.1 | ❌ | 見下方 |

> ℹ️ **`MIME_HTML_ONLY` 在 Supabase 的模板體系下無法解。** 它建議附一份
> `text/plain` 版本，但 GoTrue 的 Dashboard 模板只吃單一 HTML 內容，
> 沒有純文字欄位、不產生 `multipart/alternative`。要控制整個 MIME 結構
> 只能改走 **Send Email Hook** 自己實作寄送——為了 −0.1（門檻 −5）
> 換掉整條寄信管道並不划算。**記錄成已知取捨，不是待辦。**

黑名單區塊也會有一條橘的：**Hostkarma `Yellow listed`**。Hostkarma 的
yellow 是「這個 IP 同時寄正常信與垃圾信」，專門用來標大型 webmail 的
**共用出口 IP**——`209.85.x.x` 是 Google 的共用 IP，被 yellow 標記是
預期狀態，Hostkarma 自己的定義也是「別封鎖、也別白名單」。要脫離
共用 IP 名單只能買專用寄件 IP，量級完全不成比例。真正的黑名單
（Spamhaus SBL/PBL 等）沒中——若中了 SpamAssassin 會觸發 `RCVD_IN_SBL`
之類的重分規則，而明細裡一條都沒有。

> ⚠️ **mail-tester 的中文界面在黑名單區塊會把「未列入」誤譯成「列入」**，
> 看起來像中了一排黑名單。判斷看**顏色與區塊標題**（綠勾＋「不在黑名單中」
> ＝乾淨），或直接把介面切成英文。

**「全部綠燈」不是目標，也做不到。** 剩下的橘燈分兩類，都不該追：

- **不可控**：Hostkarma yellow、`SPF_HELO_NONE`、`RCVD_IN_MSPIKE_H2`
  是 Google 共用基礎設施；`MIME_HTML_ONLY` 受限於 GoTrue 模板；
  `DKIM_SIGNED` 對每封簽名信都會觸發（不簽才不會，那更糟）
- **可控但改了更糟**：`List-Unsubscribe` 是給大量行銷信的退訂標頭，
  加到驗證碼信上等於暗示使用者可以退訂安全通知；`HTML_FONT_SIZE_HUGE`
  來自刻意放大的 OTP 字級，改小是拿 UX 換 0.001 分

**mail-tester 的建議是針對大量行銷信調校的**，其中幾條套到 transactional
信上是反向建議。判準回到那四項驗證機制：**SPF pass、DKIM valid 且
`DKIM_VALID_AU`（對齊自家網域）、DMARC pass、不在真黑名單** ——
這四項全綠就是完成，總分 0.1 對門檻 −5 已有近 50 倍餘裕。
4. 最後看一封**真實的**驗證碼信的 `Authentication-Results` 標頭
   （收信方用 **Outlook 或 Yahoo**，不要用 Gmail——Google 寄給 Google
   走內部路由會放寬，可能照樣進收件匣，把問題遮掉）

**寄送額度：兩道獨立的天花板，先撞到的是 Google 那道。**

| 誰的限制 | 值 | 撞到的症狀 |
|---|---|---|
| Supabase（Auth → Rate Limits） | 正式站目前 **300 封／小時** | Supabase 直接不寄，**Auth logs 有記錄** |
| Google（`smtp.gmail.com`） | Workspace **每日 2,000 封** | Google 回 `550 daily limit exceeded`，Auth logs 顯示 SMTP 錯誤 |

300 封／小時連續跑滿 7 小時就會超過 Google 的日額度，所以調高 Supabase 那道
並不會提高實際上限——**真正的瓶頸是 Google**。撞到時改走 SMTP relay：
Admin console → **應用程式 → Google Workspace → Gmail → 路由 → SMTP 中繼服務**，
開啟並選「需要 SMTP 驗證」，Supabase 的 Host 改成 `smtp-relay.gmail.com`
（同樣 587／應用程式密碼），額度提升到每日 10,000 封。
Supabase 出口 IP 非固定，**不要**用 IP 允許清單。

### 2-2 Email OTP 模板

註冊／登入使用 **6 位數驗證碼（OTP）**，而非點擊連結。
模板需改成顯示 `{{ .Token }}`。

**導覽**：Dashboard → **Authentication** → **Emails**（或 **Email Templates**）
（ `https://supabase.com/dashboard/project/<PROJECT_REF>/auth/templates` ）

現成模板已在 repo 內，直接複製貼上即可，不要在 Dashboard 手寫：
`supabase/email-templates/confirm-signup.html`、`reset-password.html`。
改動請改 repo 這兩份再貼上去，Dashboard 那份沒有版本控制。

| 模板 | 用途 | 必改內容 |
|------|------|----------|
| **Magic Link** | OTP 登入寄送 | 內文加入 `{{ .Token }}`，移除（或保留為輔助）`{{ .ConfirmationURL }}` |
| **Confirm signup** | 新用戶驗證 | 同上，改用 `{{ .Token }}` 顯示驗證碼 |
| **Reset Password** | 重設密碼 | 程式碼已走 OTP，確認模板使用 `{{ .Token }}` |

唯一不可缺的變數是 `{{ .Token }}`（6 位數驗證碼本體）。模板漏了它，
信會照常寄出但內容沒有驗證碼，前端只會停在「等待輸入」——查起來很費工。

> 💡 確認 **Authentication → Providers → Email** 已啟用、且 **Confirm email**
> 設定符合預期（OTP 流程需要 Email 為啟用狀態）。

> 💡 journey 的拋棄式分支**刻意不走這條**：它用 pg-functions send-email hook
> 把寄信導進 no-op sink，繞開內建 mailer 的保留網域檢查與限流
> （見 `.github/workflows/journey.yml`）。OTP 由 Admin `generate_link` 取得，
> 信件內容無所謂，所以拋棄式分支不需要設 SMTP。

### 2-3 Email 邀請模板（Invite user）

推薦人在站內寄的邀請信（規格書 §7.1）走 GoTrue 的「Invite user」模板。**正式站與 develop 各貼一次**
（journey 拋棄式分支不需要）。

**導覽**：Dashboard → **Authentication** → **Emails** →「**Invite user**」

| 欄位 | 填什麼 |
|---|---|
| **Subject（主旨）** | `你收到一封 Uknow 的邀請`（主旨是 Dashboard 的獨立欄位，不在 html 檔內；不含人名） |
| **Body（內文）** | `supabase/email-templates/referral-invite.html` 全文（改動請改 repo 這份再貼） |

- 本模板**不含 `{{ .Token }}`**、R2 分支也不用 `{{ .ConfirmationURL }}`：連結由後端以 `FRONTEND_URL`
  組好放進 `user_metadata.referral_invite_url`，模板以 `{{ .Data.referral_invite_url }}` 讀；推薦人姓名是
  `{{ .Data.referral_invite_name }}`。`{{ if }}`／`{{ else }}` 的另一支是一般邀請文案，給非 R2 來源的邀請。
  Dashboard 的預覽不處理 `{{ if }}`／`{{ else }}`，會同時顯示兩個分支（兩個「接受邀請」按鈕）；實際寄出只會有一個。
- **正式站不要在 Dashboard 手動 Invite 使用者**：手動邀請的帳號沒有推薦章，點連結會走一般邀請分支。
- Dashboard 的 OTP 效期、Site URL、Redirect URLs、SMTP 不因本模板而改；密碼強度設定維持現值（前端與
  後端的密碼規則是 8 字元＋大小寫＋數字，Supabase 端另擋外洩密碼）。
- 必要的 Secrets：`REFERRAL_INVITE_SECRET`、`REFERRAL_EMAIL_INVITE_ENABLED=true`、`FRONTEND_URL`（步驟 1）。
  前端另需建置旗標 `VITE_REFERRAL_EMAIL_INVITE=true`，寫在 git 的 `.env.production`（`vite build` 自動讀，
  各環境一體適用；不要設在 Cloudflare Pages 儀表板——repo 有 `wrangler.toml`，儀表板變數不會進建置）。
  **正式站順序：後端先開、收信核對通過才合進 main**。
- 兩支相關函式（service role 才能呼叫）：`purge_stale_referral_invites(p_older_than_days, p_email)` 每日排程
  `purge-stale-referral-invites` 刪除 7 天內未透過連結設定密碼的邀請空殼（回刪除筆數）；`refund_rate_limit(p_key)`
  是寄送失敗時退回限流額度。

**客服 SOP：被邀請人要求刪除個資**（未設定密碼前）——Dashboard → SQL Editor 以 service role 執行：

```sql
select public.purge_stale_referral_invites(p_email => 'someone@example.com');  -- 回刪除筆數；0 表示不是未接受的邀請空殼
```

只刪「未驗證、沒登入過、帶邀請章、沒有任何訂單」的那一個帳號，GoTrue 稽核列同交易刪除。Supabase 的
log 管線另存一份 auth 事件（含 email），purge 刪不到，依雲端服務商保存期限保存——回覆當事人時照實說明。
已設定密碼（已驗證）的帳號不在此範圍，依一般會員刪除流程辦理。

---

## ☑️ 步驟 3：確認 PayUni 後台設定

| 項目 | 應為 | 說明 |
|------|------|------|
| **NotifyURL（背景通知）** | `https://<PROJECT_REF>.supabase.co/functions/v1/api/webhooks/payuni/notify` | 付款成功的伺服器回調；程式已在加密參數帶入，後台若需白名單請填此網址 |
| **ReturnURL（前景導回）** | `https://<PROJECT_REF>.supabase.co/functions/v1/api/payuni/return` | 程式自動帶入，指向**後端**（收到交易結果後再 302 導回 `{FRONTEND_URL}/payment/result`）；後台這兩欄當白名單與備援，兩個都填後端網址 |
| 金額 | `1200` | 年費固定金額（後端會驗，不符即拒） |

⚠️ **PayUni 測試站依來源地區封鎖**（2026-10-07 已驗證）：法國住宅 IP 回 403、
台灣 VPN 與美國 GitHub runner 放行。海外手動驗證 sandbox 付款需先連台灣 VPN；
遇到 403 先查來源 IP，不要先懷疑程式。

**電子發票前提**：建單固定帶 `TradeInvoice: 1`（`supabase/functions/api/index.ts` 的 `/payuni/prepare`），
發票由 PayUni 代開。**正式與測試商店都要各自在 PayUni 後台開通電子發票**，沒開通時 PayUni 不是忽略參數，
而是整張支付頁拒收：導回 `UPP02085 商店尚未啟用電子發票`、每筆付款都失敗（2026-10-30 測試商店實證）。
開通後刷卡頁多一個必填「買方名稱」。換商店或新開環境時，先確認這一項再開放付款。

**換商店 SOP**：PayUni 在建單層回 `DEF01006 商店狀態不符合`（回應只有 5 鍵、無 `ResCode`）代表**商店本身被停用**，
不是程式錯（2026-10-28 正式站實際發生）。換到新商店時：
1. 依步驟 1 重設該環境的三把 Secret（`PAYUNI_(TEST_)MER_ID`／`HASH_KEY`／`HASH_IV`）並重新部署；
2. 新商店後台的 NotifyURL／ReturnURL 依上表填**後端**網址；
3. 確認電子發票已開通（上一段）；
4. `/health` 的 `payuniMode` 與環境相符後，從台灣網路走到刷卡頁（不必付款）確認支付頁出得來。

商店級拒絕（`DEF01006`、`UPP02085`、或非 SUCCESS 且無 `ResCode`）會寫 error 級 `payuni-merchant` 告警並推 LINE
（`supabase/functions/api/payuni-rejection.ts`），延遲最多一輪對帳排程。

---

## ☑️ 步驟 4：確認 `api` 函數的 JWT 設定

`api` 函數必須設為 **`verify_jwt = false`**。原因：

- PayUni 的付款回調（`/api/webhooks/payuni/notify`）**不會**帶 Supabase JWT，
  gateway 開啟 JWT 驗證會直接擋掉 → **付款永遠無法完成**。
- 函數內部已用 `requireAuth()` 對每個受保護路由自行驗證使用者 JWT，
  公開端點（`/health`、webhook）則刻意不驗。

> 設定來源是部署指令的 `--no-verify-jwt`（`deploy-supabase.yml`、`journey.yml`），**不是** `supabase/config.toml`——
> config 刻意不宣告 `[functions.api]`，否則 Supabase GitHub 整合會繞過 workflow 直接部署（第 8 波 S1；R7 P1-1）。
> 兩者由 `scripts/check-workflows.py` 規則 15 把關（只管 config 與 workflow）。手動部署各自表達：
> - CLI：`supabase functions deploy api --no-verify-jwt`
> - Supabase MCP `deploy_edge_function`：傳 `verify_jwt: false`
> - Dashboard：Edge Functions → `api` → Details 關掉 JWT 驗證開關
>
> 事後都到 Dashboard → Edge Functions → `api` → Details 確認 `verify_jwt` 為 `false`。

---

## ☑️ 步驟 5：驗證設定是否成功

### 5-1 健康檢查（不需登入、不需金鑰）

```bash
curl https://<PROJECT_REF>.supabase.co/functions/v1/api/health
```

| 欄位 | develop 應為 | 正式站應為 |
|---|---|---|
| `sha` | 該分支最新 commit | 同左（不相等代表部署沒跟上） |
| `payuniMode` | `sandbox` | `production`（**正式站開放後**；開放前是 `sandbox`） |
| `payuniConfigured` | `true` | `true` |
| `memberTokenConfigured` | `true` | `true` |
| `referralInviteConfigured` | `true` | `true`（Email 邀請上線前可為 `false`） |
| `referralInviteEnabled` | 依 kill switch | 依 kill switch |

`memberTokenConfigured` 是同一個道理的延伸：`MEMBER_TOKEN_SECRET` 設了沒也
**沒有外顯訊號**——Secrets 頁只看得到 digest，而缺了要等到有人真的掃一次驗證碼、
吃到 500 才會發現。它同樣只回布林值、不回傳金鑰內容。**Secrets 逐分支獨立、
不從母專案繼承**，所以 develop 與正式站要各自 curl 確認一次，別假設設了一邊
另一邊就有。

`referralInviteConfigured`／`referralInviteEnabled` 同理：缺 `REFERRAL_INVITE_SECRET` 時寄邀請
（`/referrals/invites`）與接受邀請（`/auth/invite/accept`）都回 503 `disabled`；缺 `FRONTEND_URL`
只影響寄邀請（組不出連結），接受邀請不讀它。這與 kill switch
（`REFERRAL_EMAIL_INVITE_ENABLED`）刻意關著時看起來一樣。前者回「設好了沒」，後者回
「開關開了沒」，兩者都只回布林值。

`payuniMode` 存在的理由：這個設定**沒有任何外顯訊號**。憑證與端點一致時
PayUni 不會回「(模擬)」浮水印、程式不報錯、儀表板只看得到 secrets 的
SHA256 digest。2026-07-26 發現正式站當時跑在 sandbox——帳面 20 筆完成訂單、
NT$24,000，實際入帳 0 元——是靠人工反推 digest 才看出來的，那不是可重複的
流程。現在一個 curl 就能回答。

`payuniConfigured` 是布林值、不回傳任何憑證內容；`false` 代表當下 mode
需要的三把憑證沒齊，付款會在建單當下失敗。

> **正式站開放時**：把 `PAYUNI_SANDBOX` 設為 `false`，並把
> `deploy-supabase.yml` 裡的 `EXPECT_PRODUCTION_PAYUNI` 改成 `true`。
> 之後任何 main 部署若偵測到 `payuniMode != production` 會直接紅燈，
> 不再只是警告。
>
> **開放前必做**:從**台灣網路**對正式站真付款一次(PayUni 依來源地區擋人,
> 見步驟 3 的警告;CI 的 journey 不碰正式站金流)。

### 5-2 PayUni 變數是否載入

先看上面的 `payuniConfigured`。若為 `true` 但付款仍失敗，再建立一次測試付款
（sandbox）看實際錯誤；回傳 `PayUni 環境變數未設定` 代表步驟 1 尚未生效，
請重新部署 `api`。

### 5-3 Email OTP

用新 Email 走一次註冊流程，確認收到的信顯示 **6 位數驗證碼**（而非連結）。

---

## ☑️ 步驟 6：建立預設推薦人帳號與推薦碼（啟用自動綁定機制時才需要）

規格書 §7.4：未填推薦碼的**首購**會員自動綁定平台指定的預設推薦人。
機制預設**停用**（`reward_config.default_referrer_code` 為 `null`），
要啟用需在**每個環境**各做一次以下兩步（帳號 uuid 逐環境不同，
所以是營運動作、不是 migration）：

1. **建立專用平台帳號**：走正常註冊 + 付款流程（不要用個人帳號——它會
   出現在所有自然流量會員的上線位置並累積大量點數，帳務分開較乾淨）。

   ⚠️ **這必須是該環境第一個付款成功的帳號**。推薦碼是 `referral_code_seq`
   發的流水號（規格書 §7.1），第一個發出的碼就是 `8048876`；若已經有別人
   先付款成功，`8048876` 已經被領走，這個帳號拿到的會是別的號碼。先用下面
   的「確認號源狀態」查一次再決定。
2. **啟用機制**（SQL Editor，service role）：

   ```sql
   update public.reward_config set default_referrer_code = '8048876';
   ```

**順序不可顛倒**（先有碼再啟用）。先啟用而碼不存在不會出錯——機制安全地
靜默不生效並寫 `system_alerts`（`default_referrer_code_invalid`）；
推薦人被停權則寫 `default_referrer_suspended`。漏做一個環境不會無聲失敗，
告警可在後台系統告警看到。

**確認號源狀態**（隨時可查，唯讀）：

```sql
select last_value, is_called from public.referral_code_seq;   -- 下一個要發的號
select code, user_id, status from public.referral_codes order by code;
```

`is_called = false` 表示一個碼都還沒發過，下一個就是 `last_value`
（`8048876`）；`is_called = true` 表示 `last_value` 已經發出去了。

**重設號源**（⚠️ **僅限 develop 等非正式環境**，用於清掉測試碼後讓
`8048876` 回到可發狀態）：

```sql
begin;
delete from public.referral_codes;   -- subscriptions.referral_code_id 會被設為 null
alter sequence public.referral_code_seq restart with 8048876;
commit;
```

**正式站絕不執行**——序列倒轉會讓之後發出的碼與已發出的碼重疊，撞上
`referral_codes.code` 的 unique 約束就變成「付款成功但沒拿到推薦碼」
（`apply_referral_side_effects` 的 3a 段把它攔成 warning，不擋金流）。
另外 `profiles.referred_by_code` 存的是字串快照，刪碼會讓已用該碼註冊者的
稽核欄位指向不存在的碼——所以這段只在「整批測試資料一起清掉」時才乾淨。

**停用/回滾**：`update public.reward_config set default_referrer_code = null;`
——即時生效、不必部署。已產生的推薦邊與獎勵不會自動撤銷（與換線語意一致）。

**提領注意**：發獎不檢查上線會籍（§8.2），此帳號不需有效會籍即可累積點數；
但**提領**需通過 §10.1 完整檢核（加入推薦計畫、未停權、**會籍在效期內**、
KYC 身分證照片、金額門檻、當日一次）——要能領出點數，帳號需持續續約並完成
KYC。稽核查詢（誰被自動綁定）：`select id from profiles where referred_by_is_default`，
走 SQL、不建 admin UI。

## ☑️ 步驟 7：建立第一位管理員（全新資料庫才需要）

後台 `/admin` 只讓管理員進入，而第一位管理員要靠 API 產生——之後新增的管理員
一律由既有管理員在後台「會員」分頁的會員詳情裡授予（規格書 §13）。**develop
與正式站各做一次**，資料庫已經有管理員就跳過。

`/admin-setup/set-self-admin` 對「全新資料庫的第一個呼叫者」開放：**新環境部署後
應立即由預定的管理員帳號完成這一步**，不要讓空窗留著。

1. **前置**：該帳號先在前台完成註冊並**補完個人資料**。註冊只會建出一筆空白的
   profile（`name` 為空），前端的資料完整性守衛會擋住資料沒補完的帳號進 `/admin`；
   API 本身不檢查這件事。
2. **取得 access token**：用該帳號登入前台 → DevTools → Application →
   Local Storage → `sb-<ref>-auth-token`，複製其中的 `access_token`。
   `<ref>`：develop 取 `config/supabaseTarget.ts` 的 `projectId`，正式站取
   `src/utils/supabase/info.tsx` 的 `projectId`。
3. **宣告前先確認**（名額只有一個，宣告到錯的帳號才是真正麻煩的情況）：

   ```bash
   curl "https://<ref>.supabase.co/functions/v1/api/admin-setup/check" \
     -H "Authorization: Bearer <access_token>"
   ```

   確認 `hasExistingAdmin` 是 `false`、`userName` 不是空字串、`userEmail` 就是預定
   的管理員信箱，再往下。
4. **宣告**：

   ```bash
   curl -X POST "https://<ref>.supabase.co/functions/v1/api/admin-setup/set-self-admin" \
     -H "Authorization: Bearer <access_token>"
   ```

5. **看回應**：
   - `200` `{"success":true}`：成功。
   - `403`：系統**已經有管理員**（請既有管理員在後台授予）；極少數情況是該帳號
     連 profile 列都沒有（註冊觸發器沒跑），回應訊息是「找不到使用者」。
   - `401`：token 過期或貼錯（access token 約一小時失效）——重新登入取新的。
   - `500`：「設置失敗，請稍後再試」——看 Edge Function `api` 的日誌。
6. **自驗**：再打一次第 3 步的 `check`，`isAdmin` 是 `true`；重新整理前台後
   `/admin` 進得去。資料沒補完的帳號宣告成功後進不了 `/admin`，補完資料即可。
7. **宣告到錯的帳號時**：用那個帳號登入後台，在「會員」分頁的會員詳情把正確的帳號
   設為管理員，再由正確的帳號撤銷錯的那個（規格書 §13 的授予／撤銷路徑；不能撤銷
   自己）。那個帳號登不進後台時，在 SQL Editor 執行
   `update public.profiles set is_admin = false where id = '<錯的帳號 uuid>';`
   ——系統回到沒有管理員的狀態，從第 1 步重來。

## ☑️ 步驟 8：pg_cron 排程的 Vault 憑證（每個環境各一次）

對帳（每小時）與刊登照片清理（每日）由 pg_cron 觸發（`supabase/README.md`〈排程〉）。pg_cron 打端點用的 URL 與密鑰放在 **Vault**，不寫進 migration，所以每個環境要自己建。沒建的環境，排程每輪只寫一列 `skipped/vault_missing`，不送請求；GitHub 看門狗會接手補跑並推 LINE。

**順序依晉升時序分兩段**：migration 在晉升（或合進 develop）時立即套用，Edge Function 要等部署完成。

**甲段：migration 套用後、Edge 部署前**

1. 確認 Edge Secrets 有 `RECONCILE_SECRET`。正式站另加 `PHOTO_PURGE_LIVE=true`，develop 不設。舊版 Edge 不讀這個值，先設不會有影響。
2. SQL Editor 執行（`<ref>` 正式站見 `src/utils/supabase/info.tsx`、develop 見 `config/supabaseTarget.ts`）：

   ```sql
   select vault.create_secret('https://<ref>.supabase.co/functions/v1/api', 'uknow_api_base_url');
   select vault.create_secret('<與該環境 RECONCILE_SECRET 相同的值>', 'uknow_internal_secret');
   ```

   同名 secret 已存在時會失敗。改用：

   ```sql
   select vault.update_secret(id, '<新值>') from vault.secrets where name = '<名稱>';
   ```

3. 這段期間每小時第 7 分，舊版端點照常對帳，但不寫帳本。看門狗會因為 health 404 自己補跑，不推 LINE。

**乙段：Edge 部署後**

4. 確認 health 不再回 404：`reconcile-payments.yml` 下一次看門狗 run 的 step summary 會顯示判讀結果（`R5` 正常、`R6` 停擺）。
   不想等，可以 dispatch 一次 `reconcile-payments.yml`，或直接做第 5 步。
5. 立即驗證：先執行 `select public.invoke_internal_endpoint('reconcile', 'manual');`（帶 `'manual'`：帳本記成人工觸發，
   不刷新 `scheduler_health` 的 `lastPgCronCompletedAt`），應回傳 request id。1 分鐘後查：

   ```sql
   select status, error_code, trigger, started_at from public.scheduled_job_runs
    where job = 'reconcile' and started_at > now() - interval '5 minutes' order by id desc;
   ```

   時間條件不能省：甲段期間每小時會留下 `skipped/vault_missing` 舊列，看最新一列會誤判。

   | 看到 | 代表 |
   |---|---|
   | `succeeded`（trigger 是 `pg_cron`） | 完成 |
   | `running` | 還在跑（最多 150 秒），2 分鐘後再查 |
   | `failed` | 端點有執行，結果是失敗。看 `error_code`（例如 `query_all_failed`＝PayUni 查詢全滅）與後台系統告警 |
   | `skipped/concurrent` | 剛好撞到另一輪（例如整點第 7 分的排程），過幾分鐘再執行一次第 5 步 |
   | `skipped/vault_missing` | Vault 沒設好，回第 2 步 |
   | 沒有任何列 | 查 `select status_code, content from net._http_response order by id desc limit 1;`。401 是密鑰不一致；404 是 Edge 還沒部署；連 `_http_response` 都沒有列，是 pg_net 沒裝（migration 沒套到） |

**輪替 `RECONCILE_SECRET`**：正式站與 develop **兩個環境都要改**，共五處同值——GitHub 只有一份 `secrets.RECONCILE_SECRET`，
兩個環境的 Edge Secret 與 Vault 都必須跟它一致。每個環境依序改 1、2，最後改 3，然後照第 4 步在兩個環境各驗證一次。

1. Edge Secret；
2. Vault 的 `uknow_internal_secret`；
3. GitHub 的 `secrets.RECONCILE_SECRET`（只改一次）。

三步盡量在幾分鐘內做完。空檔內會有 401：
- pg_cron 那輪會失敗；
- GitHub 看門狗若剛好在這時執行，會推「查不到 pg_cron 狀態」，或開「付款對帳排程失敗」issue。

這是輪替造成的預期假警報。做完第 5 步、確認 `succeeded` 之後，關掉 issue 即可。

## 快速檢查表（每個環境各一份）

- [ ] 步驟 1：6 個 Edge Function Secrets 已新增並 Save
- [ ] 步驟 1：**`MEMBER_TOKEN_SECRET` 已設**（develop 與正式站各一把、值不同）
- [ ] 步驟 1：**develop 用的是 `PAYUNI_TEST_*` 三把 + `PAYUNI_SANDBOX=true`**
      （develop 上不該出現 `PAYUNI_SANDBOX=false` 與 `PAYUNI_*` 正式憑證併存——
      那是唯一會讓測試付款打進真金流的組合）
- [ ] 步驟 1：**develop 的 `FRONTEND_URL` 是 `https://develop.uknow.pages.dev`**
      ——不是正式站網域，也不是 `http://localhost:3100`
      （落到 localhost 的話，付款導回會導去一個不存在的位址）
- [ ] 步驟 1：`api` 已重新部署，變數生效
- [ ] 步驟 2-1：Custom SMTP 已啟用，寄件者為 `admin@uknow.com.tw`
- [ ] 步驟 2-1：**Auth 的寄信限流已從預設 30 封／小時調高**（掛上 SMTP 後才准調）
- [ ] 步驟 2-1（全網域一次）：SPF / DKIM / DMARC / MX 四筆齊全，且
      mail-tester 上 SPF、DKIM、DMARC **三個都 pass**（不是「Supabase 存檔成功」）
- [ ] 步驟 2-2：Magic Link / Confirm signup / Reset Password 模板已含 `{{ .Token }}`
- [ ] 步驟 2-3：Invite user 模板已貼 `referral-invite.html`，**主旨欄＝你收到一封 Uknow 的邀請**；
      `REFERRAL_INVITE_SECRET`（各環境不同值）與 `REFERRAL_EMAIL_INVITE_ENABLED=true` 已設，
      health 的 `referralInviteConfigured`／`referralInviteEnabled` 皆為 `true`
- [ ] 步驟 3：PayUni 後台 NotifyURL / ReturnURL 已確認，且環境與 `PAYUNI_SANDBOX` 一致
- [ ] 步驟 4：`api` 的 `verify_jwt = false`
- [ ] 步驟 5：health 的 `sha` 相符、`defaultReferrer` 為 `ok`（已啟用機制的環境）、sandbox 付款成功、收到 OTP 驗證碼信
- [ ] 步驟 6（僅啟用預設推薦人時）：**平台帳號是該環境第一個付款成功的**，
      拿到的碼確實是 `8048876`，`reward_config.default_referrer_code` 已填同一個值
- [ ] 步驟 7（僅全新資料庫）：宣告前 `check` 確認是預定的帳號且 `userName` 非空；
      宣告後 `check` 回 `isAdmin: true`
- [ ] 步驟 8：Vault 兩筆（`uknow_api_base_url`、`uknow_internal_secret`）已建；`cron.job` 有
      `reconcile-pending-payments`、`purge-orphan-listing-photos`、`prune-scheduled-job-runs`；
      手動 invoke 後帳本出現 `pg_cron/succeeded`。正式站另確認 Edge Secrets 有 `PHOTO_PURGE_LIVE=true`

### 兩個環境都設完後，再驗一次「沒有交叉」

分開設完不等於真的分開了——最容易漏的是**前端連到了另一組後端**。
在瀏覽器打開各自站台、開 DevTools → Network，看 API 請求打到哪個網域：

| 站台 | API 請求應該打到 | 打錯代表 |
|---|---|---|
| `https://develop.uknow.pages.dev` | `ijcxnxhrziehdtkwausy.supabase.co` | 預覽站在讀寫正式站資料 |
| `https://uknow.com.tw` | `uhtwwxtazwqnlbejhprl.supabase.co` | 正式站在讀 develop 的資料 |

打錯時的症狀現在是**明確失敗**而不是靜默成功：正式站的 Edge Function 只放行
自己的 `FRONTEND_URL`，預覽網域打過去會被 CORS 擋下（`Failed to fetch`）。
這是刻意的——環境沒分乾淨時，會動作的錯誤比會報錯的錯誤難查得多。

前端該打哪一組由 `config/supabaseTarget.ts` 依分支決定（只有 `main` 打正式站），
不由 Cloudflare 儀表板的環境變數決定——所以這張表對不上時，先看該檔與
`vite.config.ts`，不要去儀表板加變數蓋過它。

---

## 附錄：正式站清空測試資料 SOP

> ⚠️ **破壞性操作。正式站 2026-10-27 開放收費後已有真付款與推薦紀錄，不得再整批全清**——金流與推薦紀錄依服務條款須保留；
> 單一帳號的終止／刪除請求不走這份 SOP（見規格書 §11「終止／刪除請求 SOP」）。本附錄只留原則；2026-10-27 實際用過的
> 乾跑、刪除與零殘留 SQL 原文用 `git show 3461f2bf:docs/supabase-setup-checklist.md` 取回（W3-14：長期文件不留可直接執行的清空 SQL）。

**何時可用**：只在「正式站開放前全清」或演練時。2026-10-27 第 1 波上線前演練一次、正式執行一次，程序已驗證。

**角色**：SQL 由**業主**在 Dashboard SQL Editor 執行；AI session 只跑乾跑（唯讀）並整理給業主確認。

**原則與順序**：
1. **前提**：Dashboard → Project Settings → Database → Backups 確認今天有可還原的備份（或 PITR 開著）。沒有備份不執行。
2. **演練不在 develop 上做**（develop 的管理員、預設推薦人與測試帳號要留給真機驗收）：從正式專案開一條拋棄式分支，
   整段（含 `begin;`／`commit;`）跑一次，驗的是語法與權限，不是計數；演練完刪分支。
3. **乾跑**：列 `auth.users`、各業務表、`storage.objects` 各 bucket 的計數，以及 `referral_code_seq`、`reward_config.default_referrer_code`。
   特別標出 `withdrawal_events.bank_ref` 非 0（曾有真匯款）與 `PAYUNI_SANDBOX=false` 期間的 completed 單（真錢），業主確認後才往下。
4. **先清 Storage、再清資料**：Storage 物件**不能用 SQL 刪**（只刪 `storage.objects` 列會留下孤兒實體，之後也無法再從 Dashboard 清），
   由業主在 Dashboard 把三個 bucket（`id-cards`、`referral-signatures`、`listings-photos`）全選刪除，乾跑看到各 bucket 為 0 才進 SQL 段。
5. **SQL 段在單一交易內**：刪 `auth.users` 讓業務表 cascade，另清沒有 cascade 的 `auth.audit_log_entries`（含 email）、`system_alerts`、
   `rate_limits`、`member_verify_logs`、`announcements`（業主要留的公告先問）；推薦碼序號只在全清時重設。執行前確認
   `reconcile-payments.yml` 沒有 in_progress 的 run。順序照 `e2e/journey/tools/cleanup.py`。
6. **不碰**：`reward_config`（單列）、`storage.buckets` 列、`cron.job`、`supabase_migrations.schema_migrations`。
7. **之後**：再跑一次乾跑確認零殘留；業主註冊 → 真付款 → `/health` 的 `defaultReferrer` 為 `ok` → `POST /admin-setup/set-self-admin`
   （預設推薦碼的設定順序見步驟 6：先付款、後設定）。

## 附錄：舊資源清理

重構前的舊系統遺留物。**程式碼側已清理完成**（舊 server 目錄
`src/supabase/functions/server/` 已不存在）。以下為**資料庫側**待辦，
屬破壞性操作，執行前請先備份並確認影響範圍：

- [ ] 清空 `auth.users` 的舊帳號
- [ ] 清空舊 KV 表 `kv_store_5c6718b9`
- [ ] 刪除舊 Edge Function `make-server-5c6718b9`

> 建議先做 dry-run 統計再執行。這幾項與新流程無耦合，不做也不影響運作，
> 只是佔用配額。
