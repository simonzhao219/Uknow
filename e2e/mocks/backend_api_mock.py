"""Intercepts the app's own backend (`buildApiUrl()` -> `/functions/v1/api/*`)
so each scenario can drive `registrationStep` / payment state directly,
instead of walking the full signup -> profile -> payment round trip through
the UI for every test.

`mock_prepare_and_redirect()` is the key technique for payment_checkout.feature:
it makes `/payuni/prepare` return a fake gateway URL that is *itself*
intercepted to immediately answer with a redirect back into the app. This lets
a test click the real "前往統一金流付款" button — exercising the actual
hidden-form-submit code in PaymentCheckout.tsx — and land on a real
PaymentResult screen without ever resolving api.payuni.com.tw.
"""

import json
from typing import Optional
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import BrowserContext

from config import API_BASE, BASE_URL, DEFAULT_EMAIL, DEFAULT_USER_ID, MOCK_PAYUNI_GATEWAY


def build_profile(registration_step: int = 3, **overrides) -> dict:
    # A real step-0 user hasn't filled in their profile yet. Several
    # components (App.tsx, CompleteProfile.tsx, PaymentCheckout.tsx) derive
    # "is this profile complete?" from name/phone/birthDate being present —
    # leaving them populated at step 0 makes those components disagree with
    # registrationStep and redirect-loop against each other.
    has_profile = registration_step > 0
    # RequireMembershipRoute gates on accountStatus (only active passes),
    # not registrationStep — the defaults keep the intuitive mapping
    # (step 3 = active member, everything else = not a member yet) so
    # older scenarios keep working; entitlement-specific scenarios
    # override these explicitly.
    is_member = registration_step >= 3
    profile = {
        "id": DEFAULT_USER_ID,
        "email": DEFAULT_EMAIL,
        "name": "測試用戶" if has_profile else None,
        "phone": "0912345678" if has_profile else None,
        # 後端遮罩契約（profile-masking.test.ts）：GET /profile 只回遮罩值
        # （頭 3 尾 3），完整字號僅存於 DB、由伺服器端比對。表單輸入情境
        # 仍用完整值（使用者本來就輸入完整字號）。
        "nationalId": "A12****789" if has_profile else None,
        "birthDate": "1990-01-01" if has_profile else None,
        "registrationStep": registration_step,
        "referredByCode": None,
        "referrerName": None,
        "referralCode": None,
        "lastTradeNo": None,
        "isAdmin": False,
        "accountStatus": "active" if is_member else "expired",
        "subscriptionEndDate": "2027-01-01T00:00:00.000Z" if is_member else None,
        "paidAwaitingActivation": False,
    }
    profile.update(overrides)
    return profile


def build_payuni_response(status: str = "SUCCESS", **overrides) -> dict:
    response = {
        "Status": status,
        "TradeNo": "PU00000001",
        "AuthAmt": "1,200",
        "PayerName": "測試用戶",
        "PayerPhone": "0912345678",
        "PayerEmail": DEFAULT_EMAIL,
        "Card6No": "123456",
        "Card4No": "7890",
        "CardExpired": "1230",
        "AuthBankName": "測試銀行",
        "Message": None,
        "ResCode": None,
        "ResCodeMsg": None,
    }
    response.update(overrides)
    return response


def _fulfill_json(route, body: dict, status: int = 200):
    route.fulfill(status=status, content_type="application/json", body=json.dumps(body))


class BackendApiMock:
    """One instance per test (see the `api_mock` fixture in conftest.py)."""

    def __init__(self, context: BrowserContext):
        self._context = context
        # (trade_no, step) of every checkout beacon the page managed to send.
        self.checkout_events: list = []
        self._route("/payuni/checkout-event", self._record_checkout_event)

    def _record_checkout_event(self, route):
        # sendBeacon sends text/plain; the real endpoint always answers 204.
        body = json.loads(route.request.post_data or "{}")
        self.checkout_events.append((body.get("tradeNo"), body.get("step")))
        route.fulfill(status=204, body="")

    def _route(self, path: str, handler):
        self._context.route(f"{API_BASE}{path}**", handler)

    def _route_exact(self, path: str, handler):
        # Matches only this exact URL (no trailing wildcard), so a glob like
        # `/rewards` can't also swallow `/rewards/withdrawals`. Used for the
        # reward-domain reads, which the app calls at fixed, query-less paths —
        # this keeps their mocks order-independent regardless of which Given
        # registers them first.
        self._context.route(f"{API_BASE}{path}", handler)

    def set_profile(self, registration_step: int = 3, **overrides) -> dict:
        # The backend serves the same handler at both /profile (used by
        # App.tsx's global session bootstrap) and /auth/profile (used by
        # AuthPage/CompleteProfile/PaymentCheckout's own re-checks).
        profile = build_profile(registration_step, **overrides)
        self._route("/profile", lambda route: _fulfill_json(route, profile))
        self._route("/auth/profile", lambda route: _fulfill_json(route, profile))
        return profile

    def set_profile_sequence(self, profiles: list):
        """`profiles` is a list of profile dicts (see build_profile). Each
        successive profile request — regardless of whether it hits /profile
        (App bootstrap, refreshUser polling) or /auth/profile — advances to
        the next entry, staying on the last. Used to model "the backend
        activates the membership while the page is polling" (PaymentResult's
        activation self-heal)."""
        state = {"call_count": 0}

        def handler(route):
            index = min(state["call_count"], len(profiles) - 1)
            state["call_count"] += 1
            _fulfill_json(route, profiles[index])

        self._route("/profile", handler)
        self._route("/auth/profile", handler)

    def set_profile_status_sequence(self, statuses: list, profile: dict):
        """T1-B: successive profile requests answer with these HTTP statuses
        (staying on the last); a 200 answers with `profile`, anything else with
        an error body. Models a transient outage that recovers (e.g. [503, 503,
        200]: cold start fails, the automatic retry fails, the manual retry
        succeeds)."""
        state = {"call_count": 0}

        def handler(route):
            index = min(state["call_count"], len(statuses) - 1)
            state["call_count"] += 1
            status = statuses[index]
            if status == 200:
                _fulfill_json(route, profile)
            else:
                body = {"error": {"code": "PROFILE_UNAVAILABLE", "message": "unavailable"}}
                _fulfill_json(route, body, status=status)

        self._route("/profile", handler)
        self._route("/auth/profile", handler)

    def set_check_email(self, exists: bool):
        # Mirrors the real endpoint, which returns only `exists`. Verification
        # status is deliberately not exposed (recovery is password-first — see
        # AuthPage.handleLogin), so scenarios never depend on a `confirmed` flag.
        self._route("/auth/check-email", lambda route: _fulfill_json(route, {"exists": exists}))

    def set_check_email_error(self, status: int = 500):
        # A backend failure on the step-1 email check: AuthPage surfaces it as a
        # toast and stays on step 1 (never advances to the password form).
        self._route(
            "/auth/check-email",
            lambda route: _fulfill_json(route, {"error": "internal error"}, status=status),
        )

    def set_profile_error(self, status: int = 404, message: str = "not found"):
        # Both /profile (App bootstrap) and /auth/profile (AuthPage / OTP
        # re-check) fail with this status. Models a deleted account (410/404) or
        # a rejected session (401) after an otherwise-successful auth step.
        body = {"success": False, "error": {"message": message}}
        if status == 404:
            # 後端零列 404 帶 PROFILE_MISSING 碼；前端只認帶碼的 404 為帳號資料異常。
            body["error"]["code"] = "PROFILE_MISSING"
        self._route("/profile", lambda route: _fulfill_json(route, body, status=status))
        self._route("/auth/profile", lambda route: _fulfill_json(route, body, status=status))

    def set_subscription_status(
        self,
        has_subscription: bool = True,
        status: str = "active",
        active_until: Optional[str] = None,
        **extra,
    ):
        data = {"hasSubscription": has_subscription, "status": status, "activeUntil": active_until}
        data.update(extra)
        body = {"success": True, "data": data}
        self._route("/subscriptions/status", lambda route: _fulfill_json(route, body))

    def set_member_verify_token(self, token: str = "fake-member-verify-token"):
        """「我的 QR → 會員驗證碼」分頁一掛載就取碼；沒有這個 mock 只量得到錯誤態。

        expiresAt 給足夠遠的未來，避免 hook 在量測期間排出換發、讓畫面在探針
        跑到一半時抽換。
        """
        body = {
            "success": True,
            "data": {"token": token, "expiresAt": "2099-01-01T00:00:00.000Z"},
        }
        self._route("/members/verify-token", lambda route: _fulfill_json(route, body))

    def set_subscription_status_sequence(self, responses: list):
        """`responses` is a list of `data` dicts for /subscriptions/status.
        Each successive request advances (staying on the last) — used to model
        "the claim extended the membership": the claim dialog's preview reads
        the pre-claim state, the dashboard visit after claiming reads the
        post-claim state (its cache was invalidated by handleClaimReward)."""
        state = {"call_count": 0}

        def handler(route):
            index = min(state["call_count"], len(responses) - 1)
            state["call_count"] += 1
            _fulfill_json(route, {"success": True, "data": responses[index]})

        self._route("/subscriptions/status", handler)

    def set_register_success(self, registration_step: int = 1, **overrides) -> dict:
        profile = build_profile(registration_step, **overrides)
        self._route("/auth/register", lambda route: _fulfill_json(route, profile))
        return profile

    def set_register_error(self, message: str, status: int = 400):
        self._route("/auth/register", lambda route: _fulfill_json(route, {"error": message}, status=status))

    def set_register_completed_elsewhere(self) -> None:
        """Payment completed in another tab while this profile form stayed open.

        `/auth/register` refuses the write with 403 (the backend's
        registration-completed guard), and from that moment on the profile
        endpoints report the completed member (step 3) — the page's
        refreshUser() must see the new state before it leaves the form.
        Before the register call, the profile stays at step 0 so the form
        renders normally."""
        before = build_profile(0)
        after = build_profile(3)
        state = {"completed": False}

        def register(route):
            state["completed"] = True
            _fulfill_json(route, {"error": "註冊已完成，資料變更請聯繫客服"}, status=403)

        def profile(route):
            _fulfill_json(route, after if state["completed"] else before)

        self._route("/auth/register", register)
        self._route("/profile", profile)
        self._route("/auth/profile", profile)
        self.set_subscription_status(
            has_subscription=True,
            status="active",
            active_until=after["subscriptionEndDate"],
            renewal=None,
            hasPendingWithdrawal=False,
        )

    def set_reset_registration_success(self):
        self._route("/auth/reset-registration", lambda route: _fulfill_json(route, {"success": True}))

    def mock_invite_accept(self, status: int = 200, code: Optional[str] = None):
        """`POST /auth/invite/accept`（公開）。200 時密碼已設、email 已驗證，前端接著以
        剛設的密碼登入；錯誤一律 `{ success: false, error: { code, message } }`，message 是
        英文後備句——前端只依 code 出文案，看到它出現在畫面上就是 bug。"""
        if status == 200:
            body = {"accepted": True}
        else:
            body = {"success": False, "error": {"code": code, "message": "English fallback"}}
        self._route_exact("/auth/invite/accept", lambda route: _fulfill_json(route, body, status=status))

    def spy_invites(self, status: int = 202, code: Optional[str] = None) -> list:
        """`POST /referrals/invites`：記下每次請求的 body，回 202 受理或指定的錯誤 code。"""
        calls: list = []

        def handler(route):
            calls.append(route.request.post_data_json)
            if status == 202:
                _fulfill_json(route, {"accepted": True}, status=202)
            else:
                _fulfill_json(route, {"success": False, "error": {"code": code, "message": "fallback"}}, status=status)

        self._route_exact("/referrals/invites", handler)
        return calls

    # GET /referrals/validate/<code> is the only referral-code check (the anonymous
    # POST /listings/verify-referral-code alias was removed). Response shape mirrors
    # the backend exactly: no referrer id of any kind.
    def set_referral_code_valid(self, referrer_name: str = "推薦人測試"):
        body = {"valid": True, "referrer": {"userName": referrer_name, "listingName": None}}
        self._route("/referrals/validate/", lambda route: _fulfill_json(route, body))

    def set_referral_code_invalid(self, message: str = "推薦碼無效"):
        body = {"valid": False, "error": {"message": message}}
        self._route("/referrals/validate/", lambda route: _fulfill_json(route, body))

    def rate_limit_referral_validate(self):
        body = {"valid": False, "error": {"code": "rate_limited", "message": "請求過於頻繁，請稍後再試"}}
        self._route("/referrals/validate/", lambda route: _fulfill_json(route, body, status=429))

    def set_referral_validate(self, code: str, referrer_name: str):
        body = {"valid": True, "referrer": {"userName": referrer_name, "listingName": None}}
        self._route(f"/referrals/validate/{code}", lambda route: _fulfill_json(route, body))

    def set_payuni_result(
        self,
        trade_no: str,
        order_status: str,
        payuni_response: Optional[dict] = None,
        completed_at: Optional[str] = None,
        renewal: Optional[dict] = None,
    ):
        # renewal（精簡版契約，renewal-backfill）：backfillCount > 0 時
        # PaymentResult 走補繳進度分支而非開通輪詢；缺漏＝舊後端形狀，
        # 走原開通輪詢（見 PaymentResult 的分類註解）。
        body = {
            "success": True,
            "data": {
                "orderStatus": order_status,
                "completedAt": completed_at,
                "payuni": payuni_response,
                "renewal": renewal,
            },
        }
        self._route(f"/payuni/result/{trade_no}", lambda route: _fulfill_json(route, body))

    def set_payuni_result_sequence(self, trade_no: str, responses: list):
        """`responses` is a list of (order_status, payuni_response) tuples.
        Each successive request against this tradeNo advances to the next
        entry (staying on the last one) — used to exercise PaymentResult's
        pending -> terminal retry loop deterministically."""
        state = {"call_count": 0}

        def handler(route):
            index = min(state["call_count"], len(responses) - 1)
            order_status, payuni_response = responses[index]
            state["call_count"] += 1
            _fulfill_json(
                route,
                {"success": True, "data": {"orderStatus": order_status, "completedAt": None, "payuni": payuni_response}},
            )

        self._route(f"/payuni/result/{trade_no}", handler)

    def set_payuni_result_not_found(self, trade_no: str):
        body = {"success": False, "error": "訂單不存在"}
        self._route(f"/payuni/result/{trade_no}", lambda route: _fulfill_json(route, body, status=404))

    def mock_prepare_and_redirect(self, trade_no: str, status: str, activate_profile: Optional[dict] = None):
        prepare_body = {
            "success": True,
            "data": {
                "MerID": "E2ETEST",
                "Version": "UPP",
                "EncryptInfo": "e2e-encrypted-payload",
                "HashInfo": "E2EHASH",
                "apiUrl": MOCK_PAYUNI_GATEWAY,
                "tradeNo": trade_no,
            },
        }
        self._route("/payuni/prepare", lambda route: _fulfill_json(route, prepare_body))

        redirect_url = f"{BASE_URL}/payment/result?tradeNo={trade_no}&status={status}"

        def gateway_handler(route):
            # Model "the backend processed the payment during the gateway
            # round-trip": before redirecting back, swap /profile to the
            # activated member profile (later-registered routes win in
            # Playwright). Without this the new PaymentResult would sit in
            # its "activating" polling state — a paid user whose profile
            # never activates is the incident case, not the happy path.
            if activate_profile is not None:
                self.set_profile(**activate_profile)
            route.fulfill(status=302, headers={"Location": redirect_url}, body="")

        self._context.route(f"{MOCK_PAYUNI_GATEWAY}**", gateway_handler)

    def mock_prepare_with_stuck_gateway(self, trade_no: str):
        """The order is created and the browser reaches the gateway, but no
        result ever comes back — the member then returns to checkout alone."""
        self.mock_prepare_and_redirect(trade_no, "UNUSED")
        # Registered later, so it wins over the redirecting gateway handler.
        self._context.route(
            f"{MOCK_PAYUNI_GATEWAY}**",
            lambda route: route.fulfill(status=200, content_type="text/html", body="<h1>gateway stub</h1>"),
        )

    def mock_prepare_that_never_resolves(self):
        """Leaves POST /payuni/prepare permanently pending (no fulfill/abort)
        so the checkout page stays mounted with its post-click `isLoading`
        disabled state — used to test the button lock without ever reaching
        a real navigation.

        Deliberately targets /payuni/prepare (a plain fetch) rather than the
        PayUni gateway redirect: hanging the *gateway* leaves the page mid
        top-level-navigation, and Chromium stops servicing further CDP
        commands (including our own assertions) until that navigation
        settles — so nothing downstream can be observed. A pending ordinary
        fetch has no such effect. A blocking `time.sleep()` here would have
        the same problem as hanging the navigation: it freezes Playwright's
        driver thread and starves the very assertion checking the button, so
        we simply never respond instead of delaying the response."""
        self._context.route(f"{API_BASE}/payuni/prepare**", lambda route: None)
        self._context.route(f"{MOCK_PAYUNI_GATEWAY}**", lambda route: None)

    def set_prepare_error(self, message: str, code: Optional[str] = None, status: int = 400):
        body = {"success": False, "error": {"message": message, "code": code}}
        self._route("/payuni/prepare", lambda route: _fulfill_json(route, body, status=status))

    def set_referral_tree(
        self,
        first_generation: Optional[list] = None,
        second_generation: Optional[list] = None,
        third_generation: Optional[list] = None,
        user_referral_code: str = "MYCODE",
        attention: Optional[dict] = None,
        attention_all: Optional[list] = None,
    ):
        # Tier B：前端改打 /referrals/network/overview（懶載入入口）。
        # 一代以扁平 roots 呈現；children/search 預設回空，個別情境可再覆蓋。
        # attention：需要關注＝一代且即將到期（{total, items}；items 最多 6 筆、
        # total 是精確人數），會員中心與推薦頁橫幅都讀它；不給 = 沒有人。
        # attention_all：「全部 N 位 ›」的完整清單（GET /referrals/network/attention 分頁讀它）；
        # 不給 = 用 attention["items"]。
        body = {
            "success": True,
            "data": build_network_overview(
                first_generation or [],
                second_gen_count=len(second_generation or []),
                third_gen_count=len(third_generation or []),
                user_referral_code=user_referral_code,
                attention=attention,
            ),
        }
        self._route("/referrals/network/overview", lambda route: _fulfill_json(route, body))

        attention_items = attention_all if attention_all is not None else (attention or {}).get("items", [])
        attention_total = (attention or {}).get("total", len(attention_items))

        def attention_page(route):
            query = parse_qs(urlparse(route.request.url).query)
            limit = int(query.get("limit", ["50"])[0])
            offset = int(query.get("offset", ["0"])[0])
            _fulfill_json(
                route,
                {
                    "success": True,
                    "data": {
                        "total": attention_total,
                        "limit": limit,
                        "offset": offset,
                        "items": attention_items[offset : offset + limit],
                    },
                },
            )

        self._route("/referrals/network/attention", attention_page)
        self._route(
            "/referrals/network/children",
            lambda route: _fulfill_json(
                route, {"success": True, "data": {"parentId": "", "sort": "updated_asc", "nodes": []}}
            ),
        )
        self._route(
            "/referrals/network/search",
            lambda route: _fulfill_json(
                route,
                {
                    "success": True,
                    "data": {
                        "query": "",
                        "sort": "updated_asc",
                        "total": 0,
                        "limit": 50,
                        "offset": 0,
                        "matches": [],
                    },
                },
            ),
        )

    def set_route_error(
        self,
        path: str,
        status: int = 500,
        message: str = "伺服器暫時無法使用",
        times: Optional[int] = None,
        exact: bool = False,
    ):
        """Make an API path answer with an error. Playwright runs the most recently
        registered matching route first, so call this *after* the success mock.

        `times=N` fails only the first N requests and then falls through
        (`route.fallback()`) to the success mock registered earlier — the
        "fails, user presses retry, it works" case. Without `times` it always
        fails. Default 500, not 503: only the Supabase REST client retries 5xx.
        `exact=True` matches the URL with no trailing wildcard (see `_route_exact`).
        """
        remaining = {"n": times}
        body = {"success": False, "error": message}

        def handler(route):
            if remaining["n"] is None or remaining["n"] > 0:
                if remaining["n"] is not None:
                    remaining["n"] -= 1
                _fulfill_json(route, body, status=status)
            else:
                route.fallback()

        (self._route_exact if exact else self._route)(path, handler)

    def set_member_area_defaults(self):
        """會員中心（狀態總覽）同時讀推薦網絡、任務、獎勵三組資料。預設回空資料，
        讓沒有特別 mock 的情境不會撞上 safety net 而跳錯誤 toast；需要資料的情境
        之後再呼叫 set_referral_tree／set_task_center／set_reward_* 覆寫
        （Playwright 後註冊的路由優先）。"""
        self.set_referral_tree()
        self.set_task_center()
        self.set_reward_summary()
        self.set_reward_withdrawals()

    def set_task_center(self, tasks: Optional[list] = None, pending_rewards: Optional[list] = None):
        # Registration order matters: later-registered routes win in
        # Playwright, and `/tasks**` also matches `/tasks/pending-rewards` —
        # so the broad /tasks route must be registered *first*.
        tasks_body = {"success": True, "data": {"tasks": tasks or []}}
        self._route("/tasks", lambda route: _fulfill_json(route, tasks_body))
        pending_body = {"success": True, "data": pending_rewards or []}
        self._route("/tasks/pending-rewards", lambda route: _fulfill_json(route, pending_body))

    def set_claim_reward_success(self, reward_id: str):
        # Must be called after set_task_center for the same glob-precedence
        # reason documented there.
        body = {"success": True, "data": {"subscriptionId": "sub-e2e", "activeUntil": None}}
        self._route(f"/tasks/claim-reward/{reward_id}", lambda route: _fulfill_json(route, body))

    def set_upload_photo_success(self, photo_url: str = "https://example.com/uploaded.jpg"):
        # CreateServiceProvider/EditServiceProvider POST each photo to
        # /listings/upload-photo and read back { photoUrl }.
        self._route("/listings/upload-photo", lambda route: _fulfill_json(route, {"photoUrl": photo_url}))

    def set_upload_photo_deferred(self, photo_url: str = "https://example.com/uploaded.jpg"):
        """攔下照片上傳請求但先不回應，讓測試能在「上傳仍在途」的窗口內
        操作表單，再呼叫 release_deferred_uploads() 放行。用來釘住：上傳
        完成的 setFormData 回寫不得覆寫使用者在上傳期間輸入的欄位
        （stale closure 會把整份表單倒回上傳開始時的快照）。"""
        self._deferred_uploads = []
        self._deferred_upload_url = photo_url
        self._route("/listings/upload-photo", lambda route: self._deferred_uploads.append(route))

    def release_deferred_uploads(self):
        for route in self._deferred_uploads:
            _fulfill_json(route, {"photoUrl": self._deferred_upload_url})
        self._deferred_uploads = []

    def set_delete_listing(self, status: int = 200, body: dict | None = None, on_call=None):
        """DELETE /listings/<id>（刪刊登走後端，由後端刪列並清 Storage）。

        `on_call` 在回應前呼叫，讓測試把 REST mock 的「自己的刊登」同步清掉
        （元件刪除成功後會 refetch，要落在空態）。非 DELETE 的請求（例如
        POST /listings/upload-photo）交還給先前註冊的 handler。"""
        payload = body if body is not None else {"success": True}

        def handler(route):
            if route.request.method != "DELETE":
                return route.fallback()
            if on_call:
                on_call()
            return _fulfill_json(route, payload, status=status)

        self._route("/listings/*", handler)

    def set_verify_id_success(self):
        # ThreeStepDialog 第三步（IdNumberInput）在啟用確認按鈕前，會先
        # POST /rewards/verify-id 驗證身分證字號與註冊資料一致。
        self._route("/rewards/verify-id", lambda route: _fulfill_json(route, {"success": True}))

    def set_verify_id_error(self, message: str = "身分證字號不正確"):
        self._route(
            "/rewards/verify-id",
            lambda route: _fulfill_json(route, {"success": False, "message": message}, status=400),
        )

    # --- Rewards / points / withdrawals（獎勵回饋頁 RewardDashboard）-------------
    #
    # RewardDashboard 開機時（useRewardData + RewardHistory）會同時打
    # /rewards、/rewards/withdrawals、/subscriptions/status、/rewards/history。
    # 這些 glob 會互相包含（`/rewards**` 也吃得到 `/rewards/history`），而
    # Playwright 以「最後註冊的 route 先比對」，所以下面刻意「最廣的先註冊」
    # ——與 set_task_center 同一條規則。付款相關的動作端點（withdraw / confirm）
    # 用精確路徑另外註冊，避免被廣義的 `/rewards/withdrawals**` 蓋掉。

    def set_reward_summary(
        self,
        available: int = 0,
        pending: int = 0,
        withdrawn: int = 0,
        total_earned: int = 0,
        has_withdrawn_today: bool = False,
    ):
        body = {
            "success": True,
            "data": {
                "availableRewards": available,
                "pendingRewards": pending,
                "withdrawnRewards": withdrawn,
                "totalEarned": total_earned,
                "hasWithdrawnToday": has_withdrawn_today,
            },
        }
        self._route_exact("/rewards", lambda route: _fulfill_json(route, body))

    def set_reward_withdrawals(self, withdrawals: Optional[list] = None):
        body = {"success": True, "data": {"withdrawals": withdrawals or []}}
        self._route_exact("/rewards/withdrawals", lambda route: _fulfill_json(route, body))

    def set_reward_history(self, history: Optional[list] = None):
        records = history or []
        # sources = 未篩選的分類 facet（見 RewardHistoryResponseSchema）：前端的
        # 篩選 chip 照它渲染。這裡由 records 推導，讓 mock 與真後端同口徑
        # （各分類筆數加總 = total）。
        counts: dict = {}
        for record in records:
            category = record.get("sourceCategory")
            if category:
                counts[category] = counts.get(category, 0) + 1
        body = {
            "success": True,
            "data": {
                "history": records,
                "total": len(records),
                "limit": 50,
                "offset": 0,
                "sources": [
                    {"sourceCategory": category, "count": count}
                    for category, count in counts.items()
                ],
            },
        }
        self._route("/rewards/history", lambda route: _fulfill_json(route, body))

    def set_reward_id_photos(
        self,
        front_url: Optional[str] = None,
        back_url: Optional[str] = None,
        verification_status: Optional[str] = None,
        reject_reason: Optional[str] = None,
    ):
        # WithdrawalProcess 開機時讀「已上傳的身分證照片」；預先給網址就能
        # 讓提領申請走到底而不必真的上傳檔案（validateStep2 接受既有照片）。
        # 給 None/None 則模擬「尚未上傳」，強制走真正的 file-chooser 上傳路徑。
        #
        # body 必須是 IdPhotosResponseSchema 的完整形狀——mock 曾漏掉
        # verificationStatus/rejectReason（前端 `?? 'none'` 靜默吞掉），這正是
        # friction-log 記的「三層測試共享盲區」型缺口：契約長了欄位，替身
        # 沒跟上，rejected 分支在 e2e 就永遠測不到。預設鏡像後端語意：
        # 雙面齊全＝已送審（pending），否則 none。
        if verification_status is None:
            verification_status = "pending" if (front_url and back_url) else "none"
        body = {
            "success": True,
            "data": {
                "frontUrl": front_url,
                "backUrl": back_url,
                "verificationStatus": verification_status,
                "rejectReason": reject_reason,
            },
        }
        self._route_exact("/rewards/id-photos", lambda route: _fulfill_json(route, body))

    def set_upload_id_photos_success(
        self,
        front_url: str = "https://mock/id-front.jpg",
        back_url: str = "https://mock/id-back.jpg",
    ):
        # WithdrawalProcess submit 時，若使用者選了新照片，會先把兩張身分證圖片
        # 以 multipart FormData POST 到 /rewards/upload-id-photos，再送出提領。
        # 元件只檢查 response.ok 並讀回 JSON。
        body = {"success": True, "data": {"frontUrl": front_url, "backUrl": back_url}}
        self._route("/rewards/upload-id-photos", lambda route: _fulfill_json(route, body))

    def set_upload_id_photos_error(
        self, message: str = "照片上傳失敗，請稍後再試", status: int = 500
    ):
        # WithdrawalProcess submit uploads new ID photos *before* the withdraw
        # call; a non-ok response here aborts the whole submission and the
        # component surfaces `error.message` as a toast.
        body = {"success": False, "error": {"message": message}}
        self._route(
            "/rewards/upload-id-photos",
            lambda route: _fulfill_json(route, body, status=status),
        )

    def set_reward_dashboard(
        self,
        available: int = 0,
        pending: int = 0,
        withdrawn: int = 0,
        total_earned: int = 0,
        has_withdrawn_today: bool = False,
        withdrawals: Optional[list] = None,
        history: Optional[list] = None,
        front_url: Optional[str] = None,
        back_url: Optional[str] = None,
        verification_status: Optional[str] = None,
        reject_reason: Optional[str] = None,
    ):
        """One call to wire every read the 獎勵回饋 page performs. Registered
        broadest-glob-first so the nested routes below win (last-registered
        wins in Playwright)."""
        self.set_reward_summary(available, pending, withdrawn, total_earned, has_withdrawn_today)
        self.set_reward_withdrawals(withdrawals)
        self.set_reward_history(history)
        self.set_reward_id_photos(front_url, back_url, verification_status, reject_reason)
        self.set_verify_id_success()

    def set_withdraw_success(self, withdrawal_id: str = "wd-e2e-new", amount: int = 1000, fee: int = 15):
        # POST /rewards/withdraw —— 用「精確路徑」註冊（無尾綴 **），這樣才
        # 不會連 GET /rewards/withdrawals 一起吃掉（`/rewards/withdraw**` 會
        # match `/rewards/withdrawals`）。
        body = {
            "success": True,
            "data": {
                "withdrawalId": withdrawal_id,
                "status": "pending",
                "amount": amount,
                "fee": fee,
                "requestedAt": "2026-07-18T00:00:00.000Z",
            },
        }
        self._context.route(f"{API_BASE}/rewards/withdraw", lambda route: _fulfill_json(route, body))

    def set_withdraw_error(self, message: str, status: int = 400):
        body = {"success": False, "error": {"message": message}}
        self._context.route(
            f"{API_BASE}/rewards/withdraw", lambda route: _fulfill_json(route, body, status=status)
        )

    def set_confirm_collection_success(self, withdrawal_id: str):
        # POST /rewards/withdrawals/:id/confirm —— 精確 id 路徑，比廣義的
        # /rewards/withdrawals** 更具體且較晚註冊，所以查收會命中這裡，而
        # 提領清單的 GET 仍走 set_reward_withdrawals。
        body = {
            "success": True,
            "data": {"withdrawalId": withdrawal_id, "status": "completed", "completedAt": "2026-07-18T00:00:00.000Z"},
        }
        self._route(f"/rewards/withdrawals/{withdrawal_id}/confirm", lambda route: _fulfill_json(route, body))

    def set_confirm_collection_error(self, withdrawal_id: str, message: str, status: int = 400):
        body = {"success": False, "error": {"message": message}}
        self._route(
            f"/rewards/withdrawals/{withdrawal_id}/confirm",
            lambda route: _fulfill_json(route, body, status=status),
        )

    # --- Admin dashboard ---------------------------------------------------
    # Each admin tab reads `{success, data:{...}}` and writes back through the
    # same path prefix (POST .../status, .../suspend, create/delete
    # announcement), so one handler per prefix branches on HTTP method: GET
    # returns the seeded list, any write returns a bare success.

    def set_admin_withdrawals(self, withdrawals=None):
        records = withdrawals or []
        list_path = urlparse(f"{API_BASE}/admin/withdrawals").path
        # 列表讀取的開關（hold／fail，見下方）。換一份測資＝回到照常回應。
        self._withdrawal_list = {"mode": "serve", "from_offset": 0, "held": [], "error": None}
        self._withdrawal_writes = {"hold": False, "held": []}

        def list_body(url):
            # Mirror the real contract: the console reads `total` for the
            # "已顯示 X / Y 筆" counter and `stats` for the summary cards, and
            # pages with limit/offset (匯出逐頁收集靠它).
            # Returning only `withdrawals` here is what let a shape drift
            # slip past this layer once already.
            query = parse_qs(urlparse(url).query)
            limit = int(query.get("limit", ["50"])[0])
            offset = int(query.get("offset", ["0"])[0])
            pending = [r for r in records if r.get("status") == "pending"]
            return {
                "success": True,
                "data": {
                    "withdrawals": records[offset : offset + limit],
                    "total": len(records),
                    "limit": limit,
                    "offset": offset,
                    "stats": {
                        "pendingAmount": sum(r.get("amount", 0) for r in pending),
                        "byStatus": {
                            status: len([r for r in records if r.get("status") == status])
                            for status in ("pending", "awaiting_collection", "completed", "rejected")
                        },
                    },
                },
            }

        def handler(route):
            request = route.request
            url = urlparse(request.url)
            if request.method == "GET" and url.path.rstrip("/") == list_path:
                # 只有列表本身（路徑完全相符、query 不限）受開關控制；/summary 與寫入照常。
                gate = self._withdrawal_list
                offset = int(parse_qs(url.query).get("offset", ["0"])[0])
                if gate["mode"] == "hold" and offset >= gate["from_offset"]:
                    gate["held"].append(route)
                    return None
                if gate["mode"] == "fail":
                    status, message = gate["error"]
                    return _fulfill_json(route, {"error": {"message": message}}, status=status)
                return _fulfill_json(route, list_body(request.url))
            if request.method == "GET":
                return _fulfill_json(route, list_body(request.url))
            if self._withdrawal_writes["hold"]:
                self._withdrawal_writes["held"].append(route)
                return None
            return _fulfill_json(route, {"success": True})

        self._withdrawal_list_body = list_body
        self._route("/admin/withdrawals", handler)

    # 背景更新與寫入在途的畫面要「扣住回應」才看得到。比照 set_upload_photo_deferred：
    # 扣住的請求在 release 時才回，不用 sleep 賭時序。

    def hold_admin_withdrawal_list(self, from_offset: int = 0):
        """之後的 GET /admin/withdrawals（offset ≥ from_offset）都扣住，直到 release。
        from_offset 讓匯出的逐頁收集先收幾頁、再卡在某一頁。"""
        self._withdrawal_list.update(mode="hold", from_offset=from_offset)

    def release_admin_withdrawal_list(self):
        held = self._withdrawal_list["held"]
        self._withdrawal_list.update(mode="serve", from_offset=0, held=[])
        for route in held:
            _fulfill_json(route, self._withdrawal_list_body(route.request.url))

    def fail_admin_withdrawal_list(self, status: int = 500, message: str = "查詢提領申請失敗"):
        """之後的 GET /admin/withdrawals 都回錯誤（保留舊列的失敗態）。"""
        self._withdrawal_list.update(mode="fail", error=(status, message))

    def hold_admin_withdrawal_writes(self):
        """之後的提領寫入（狀態變更、批次）都扣住——寫入在途鎖分頁的說明行。"""
        self._withdrawal_writes["hold"] = True

    def release_admin_withdrawal_writes(self):
        held = self._withdrawal_writes["held"]
        self._withdrawal_writes.update(hold=False, held=[])
        for route in held:
            _fulfill_json(route, {"success": True})

    def set_admin_members(self, members=None):
        records = members or []
        list_path = urlparse(f"{API_BASE}/admin/members").path
        self._member_list = {"hold": False, "held": []}

        def list_body():
            # Mirror the real contract: `stats` is computed server-side over
            # the whole filtered set, so the console can show site-wide
            # numbers rather than a per-page tally.
            def count(pred):
                return len([r for r in records if pred(r)])

            return {
                "success": True,
                "data": {
                    "members": records,
                    "total": len(records),
                    "stats": {
                        "total": len(records),
                        "active": count(
                            lambda r: not r.get("suspended") and r.get("accountStatus") == "active"
                        ),
                        "expired": count(
                            lambda r: not r.get("suspended") and r.get("accountStatus") != "active"
                        ),
                        "suspended": count(lambda r: r.get("suspended")),
                        "admins": count(lambda r: r.get("isAdmin")),
                    },
                },
            }

        def handler(route):
            request = route.request
            if request.method == "GET":
                # 只有列表本身（路徑完全相符、query 不限）受開關控制；會員詳情照常。
                is_list = urlparse(request.url).path.rstrip("/") == list_path
                if is_list and self._member_list["hold"]:
                    self._member_list["held"].append(route)
                    return None
                return _fulfill_json(route, list_body())
            return _fulfill_json(route, {"success": True})

        self._member_list_body = list_body
        self._route("/admin/members", handler)

    def hold_admin_member_list(self):
        """之後的 GET /admin/members（列表本身）都扣住，直到 release——量首次載入的骨架。"""
        self._member_list["hold"] = True

    def release_admin_member_list(self):
        held = self._member_list["held"]
        self._member_list.update(hold=False, held=[])
        for route in held:
            _fulfill_json(route, self._member_list_body())

    def set_admin_announcements(self, announcements=None):
        records = announcements or []

        def handler(route):
            if route.request.method == "GET":
                return _fulfill_json(route, {"success": True, "data": {"announcements": records}})
            return _fulfill_json(route, {"success": True})

        self._route("/admin/announcements", handler)

    def set_system_alerts(self, alerts=None):
        """GET /admin/system-alerts 的未處理告警列表（SystemAlerts tab）。
        Stateful：POST .../{id}/resolve 會把該筆從列表移除，讓元件
        resolve 後的 refetch 拿到少一筆的結果。"""
        records = list(alerts or [])

        def handler(route):
            url = route.request.url
            if route.request.method == "POST" and url.rstrip("/").endswith("/resolve"):
                alert_id = url.split("/system-alerts/")[1].split("/")[0]
                records[:] = [a for a in records if a["id"] != alert_id]
                return _fulfill_json(route, {"success": True})
            return _fulfill_json(
                route, {"success": True, "data": {"alerts": records, "total": len(records)}}
            )

        self._route("/admin/system-alerts", handler)


def build_admin_announcement(announcement_id: str = "ann-e2e-1", **overrides) -> dict:
    """A row for `/admin/announcements` (SystemNotifications tab).

    Shape mirrors api/index.ts:1645-1654. `endsAt=None` is the "無期限" branch;
    pass both timestamps to render the full 生效區間 line.
    """
    announcement = {
        "id": announcement_id,
        "title": "系統維護預告",
        "message": "本站將於維護期間暫停服務",
        "type": "info",
        "startsAt": "2026-08-15T02:00:00.000Z",
        "endsAt": None,
        "isActive": True,
        "createdAt": "2026-08-01T00:00:00.000Z",
    }
    announcement.update(overrides)
    return announcement


def build_system_alert(alert_id: str = "alert-e2e-1", **overrides) -> dict:
    """A row for `/admin/system-alerts` (SystemAlerts tab)."""
    alert = {
        "id": alert_id,
        "source": "resolveOrderFromPayUni",
        "severity": "error",
        "message": "付款處理失敗，需人工介入",
        "context": {"merTradeNo": "20260710120000ABCDEF"},
        "created_at": "2026-07-10T12:00:00.000Z",
        "resolved_at": None,
    }
    alert.update(overrides)
    return alert


def build_admin_withdrawal(status: str = "pending", **overrides) -> dict:
    """A row for `/admin/withdrawals` (WithdrawalManagement). `pending` rows
    render the 標記已匯款 / 退件 action buttons."""
    record = {
        "id": "wd-admin-1",
        "userId": "user-admin-1",
        "userName": "王小明",
        "userPhone": "0912345678",
        "idNumber": "A123456789",
        "idCardFrontUrl": None,
        "idCardBackUrl": None,
        "amount": 1000,
        "fee": 15,
        "bankCode": "004",
        "bankAccount": "12345678901234",
        "note": None,
        "events": [],
        "requestedAt": "2026-07-16T00:00:00.000Z",
        "processedAt": None,
        "completedAt": None,
        "status": status,
    }
    record.update(overrides)
    return record


def build_admin_member(name: str = "陳大文", **overrides) -> dict:
    """A row for `/admin/members` (MemberManagement)."""
    member = {
        "id": "mem-admin-1",
        "name": name,
        "email": "member@example.com",
        "phone": "0912345678",
        "accountStatus": "active",
        "endDate": "2027-01-01T00:00:00.000Z",
        "idVerificationStatus": "none",
        "referralCode": None,
        "referralProgramJoined": False,
        "listingCount": 0,
        "isAdmin": False,
        "suspended": False,
        "suspendedAt": None,
        "createdAt": "2026-07-01T00:00:00.000Z",
    }
    member.update(overrides)
    return member


def build_referral_member(name: str, **overrides) -> dict:
    # 推薦網絡節點（Tier B 扁平形狀；children 走懶載入端點）。
    # 一代（直推）姓名不遮罩，故 name 直通。
    member = {
        "userId": f"member-{name}",
        "name": name,
        "generation": 1,
        "status": "active",
        "daysToExpiry": 180,
        "endDate": "2027-01-01T00:00:00.000Z",
        "joinedAt": "2026-07-16T00:00:00.000Z",
        "listingId": None,
        "childCount": 0,
    }
    member.update(overrides)
    return member


def build_network_overview(
    roots: list,
    second_gen_count: int = 0,
    third_gen_count: int = 0,
    user_referral_code: str = "MYCODE",
    sort: str = "updated_asc",
    attention: Optional[dict] = None,
) -> dict:
    # GET /referrals/network/overview 的 data 形狀（useReferralData 快取同形）。
    return {
        "userReferralCode": user_referral_code,
        "sort": sort,
        "roots": roots,
        "attention": attention or {"total": 0, "items": []},
        "summary": {
            "firstGenCount": len(roots),
            "secondGenCount": second_gen_count,
            "thirdGenCount": third_gen_count,
            "totalReferrals": len(roots) + second_gen_count + third_gen_count,
        },
    }


def build_monthly_king_task(current: int = 0, **overrides) -> dict:
    task = {
        "id": "task_monthly_king",
        "type": "monthly_king",
        "title": "推薦王",
        "description": "單月推薦滿 8 人，獲得免費續約 1 年",
        "target": 8,
        "current": current,
        "completed": current >= 8,
        "reward": {"type": "free_renewal_year", "label": "免費續約 1 年"},
        "progress": min(current / 8, 1),
        "hasUnclaimedReward": False,
        "unclaimedRewardCount": 0,
        "details": {
            "currentMonth": "2026-07",
            "historyCount": 0,
            "completedMonths": 0,
            "totalCredits": 0,
        },
    }
    task.update(overrides)
    return task


def build_withdrawal_record(status: str = "awaiting_collection", **overrides) -> dict:
    """A row for GET /rewards/withdrawals (WithdrawalRecordSchema). Defaults to
    `awaiting_collection` — the only status that renders the 確認收款 button."""
    record = {
        "id": "wd-e2e-1",
        "userId": DEFAULT_USER_ID,
        "amount": 1000,
        "fee": 15,
        "status": status,
        "requestedAt": "2026-07-16T00:00:00.000Z",
        "processedAt": None if status == "pending" else "2026-07-17T00:00:00.000Z",
        "completedAt": "2026-07-18T00:00:00.000Z" if status == "completed" else None,
    }
    record.update(overrides)
    return record


def build_reward_history_record(
    type: str = "referral_reward",
    amount: int = 200,
    description: str = "一代推薦 - 王小明",
    generation: int = 1,
    balance: int = 200,
    source_category: str = "referral_signup",
    **overrides,
) -> dict:
    """A row for GET /rewards/history (RewardHistoryRecordSchema). Defaults model
    a first-generation referral commission — the 推薦關係 -> 點數 link.

    sourceCategory 是明細的來源分類（view source_category 衍生欄，見 migration
    0725 0002），分類軸是拉新／續約：推薦新人 referral_signup / 子代續約
    referral_renewal / 提領 withdrawal / 退還 withdrawal_refund。
    前端用它渲染來源 badge 與篩選。"""
    record = {
        "id": "rh-e2e-1",
        "type": type,
        "sourceCategory": source_category,
        "amount": amount,
        "description": description,
        "issuedAt": "2026-07-16T00:00:00.000Z",
        "generation": generation,
        "balance": balance,
    }
    record.update(overrides)
    return record


def build_pending_free_year_reward(reward_id: str = "reward-e2e-1", **overrides) -> dict:
    reward = {
        "id": reward_id,
        "type": "monthly_king",
        "rewardType": "free_renewal_year",
        "amount": 0,
        "achievedAt": "2026-07-01T00:00:00.000Z",
        "status": "pending",
        "description": "推薦王：單月推薦滿 8 人",
        "details": {"monthKey": "2026-07"},
    }
    reward.update(overrides)
    return reward
