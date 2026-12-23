"""步驟 1(email 檢核)送出後的等待——登入與註冊唯一的共用入口。

登入(`login.py`)與註冊(`registration.py`)在這一步做的是**同一件事**:
送出 email、等步驟 2 的控制項出現。差別只有等哪一個 test id。兩邊各寫
一次的話,任何一邊補的防線另一邊都沒有——這正是交接文件記的第二種形狀
(兩份做同一件事的東西默默分岔),所以收斂成一個函式。

失敗時**先產出診斷再決定**:限流(check_email_quota)是已知且可自癒的
測試環境前提,重試一次;其他原因原樣拋出,並把 `dump_page` 的頁面文字
接在訊息後面——`auth-login-button 不出現` 本身指不出任何東西,而畫面上
通常就寫著原因。
"""

from __future__ import annotations

import time

from playwright.sync_api import Page, expect

from builders import check_email_quota
from builders.page_diagnostics import dump_page
from pages.auth_page import AuthPage

# 步驟 1 → 步驟 2 只等一次 API round-trip,5 秒足夠;真的慢到超過 5 秒
# 時我們要的是診斷,不是更長的等待——把逾時拉長只會讓紅燈晚 30 秒到,
# 死因一樣讀不出來。
_STEP2_TIMEOUT_MS = 5_000


class CheckEmailProbe:
    """記下送出後 `POST /auth/check-email` 的狀態碼與耗時。

    頁面事件紀錄只留 4xx／5xx 與「已完成」的慢請求:逾時當下還沒回的請求看不到,
    於是分不出是後端慢還是根本沒送出(#576 就卡在這裡,判讀不出原因)。
    """

    def __init__(self, page: Page, clock=time.monotonic):
        self._page = page
        self._clock = clock
        self._sent: float | None = None
        self._result: str | None = None
        self._handlers = {
            "request": self._on_request,
            "response": self._on_response,
            "requestfailed": self._on_failed,
        }

    def __enter__(self) -> "CheckEmailProbe":
        for event, handler in self._handlers.items():
            self._page.on(event, handler)
        return self

    def __exit__(self, *_exc) -> None:
        for event, handler in self._handlers.items():
            self._page.remove_listener(event, handler)

    @staticmethod
    def _matches(request) -> bool:
        # 只認 POST:跨來源時瀏覽器會先送 OPTIONS 預檢,它回得快不代表本體有回。
        return request.method == "POST" and "/auth/check-email" in request.url

    def _elapsed(self) -> str:
        return f"{self._clock() - self._sent:.1f} 秒" if self._sent is not None else "不明"

    def _on_request(self, request) -> None:
        if self._matches(request):
            self._sent, self._result = self._clock(), None

    def _on_response(self, response) -> None:
        if self._matches(response.request):
            self._result = f"狀態碼 {response.status},耗時 {self._elapsed()}"

    def _on_failed(self, request) -> None:
        if self._matches(request):
            self._result = f"請求失敗({request.failure}),耗時 {self._elapsed()}"

    def summary(self) -> str:
        if self._result is not None:
            return f"check-email 請求:{self._result}"
        if self._sent is None:
            return "check-email 請求:沒有送出"
        return f"check-email 請求:已送出 {self._elapsed()}仍未回應"


def submit_email_and_expect(page: Page, auth: AuthPage, test_id: str) -> None:
    """送出 email 並等步驟 2 的控制項;撞限流時重置配額後重試一次。"""
    target = page.get_by_test_id(test_id)

    with CheckEmailProbe(page) as probe:
        _submit_and_wait(page, auth, target, test_id, probe)


def _submit_and_wait(page: Page, auth: AuthPage, target, test_id: str, probe) -> None:
    auth.submit_email()
    try:
        expect(target).to_be_visible(timeout=_STEP2_TIMEOUT_MS)
        return
    except AssertionError as first:
        # 先取摘要再做診斷:dump_page 可能花上數秒,會把「等了多久」灌水。
        request = probe.summary()
        diagnostics = dump_page(page, f"check-email-{test_id}")
        if not check_email_quota.looks_rate_limited(diagnostics):
            raise AssertionError(
                f"{first}\n\n送出 email 後步驟 2 沒出現,且畫面上沒有限流訊息"
                f"——不是 check-email 配額用完。\n{request}\n{diagnostics}"
            ) from first

        # 撞到已知的測試環境前提:配額是全 session 共用的,清掉再送一次。
        check_email_quota.reset()
        auth.submit_email()
        try:
            expect(target).to_be_visible(timeout=_STEP2_TIMEOUT_MS)
        except AssertionError as second:
            raise AssertionError(
                f"{second}\n\n重置 check-email 配額後重送,步驟 2 仍沒出現。\n{probe.summary()}"
            ) from second
