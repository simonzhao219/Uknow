"""步驟 1 失敗訊息的 check-email 狀態碼與耗時——離線測試,用替身 page。

## 在防什麼

#576(2026-12-19 排程 journey 紅)的失敗訊息只有「按鈕沒出現」,判讀不出是後端
慢還是請求沒送出。三種情況要在訊息裡分得開:有回應、送了還沒回、根本沒送。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from builders import auth_gate

URL = "https://x.supabase.co/functions/v1/api/auth/check-email"


class StubPage:
    def __init__(self):
        self.handlers: dict[str, list] = {}

    def on(self, event, handler):
        self.handlers.setdefault(event, []).append(handler)

    def remove_listener(self, event, handler):
        self.handlers[event].remove(handler)

    def fire(self, event, payload):
        for handler in list(self.handlers.get(event, [])):
            handler(payload)

    def get_by_test_id(self, _test_id):
        return object()


def _request(method="POST", url=URL, failure=None):
    return SimpleNamespace(method=method, url=url, failure=failure)


@pytest.fixture
def clocked():
    now = [100.0]
    page = StubPage()
    with auth_gate.CheckEmailProbe(page, clock=lambda: now[0]) as probe:
        yield page, probe, now


def test_a_response_reports_status_and_elapsed(clocked):
    page, probe, now = clocked
    req = _request()
    page.fire("request", req)
    now[0] += 6.2
    page.fire("response", SimpleNamespace(status=503, request=req))
    now[0] += 9
    assert "狀態碼 503" in probe.summary() and "6.2 秒" in probe.summary()


def test_a_request_still_in_flight_says_how_long_it_has_waited(clocked):
    page, probe, now = clocked
    page.fire("request", _request())
    now[0] += 5
    assert "已送出 5.0 秒仍未回應" in probe.summary()


def test_no_request_at_all_is_said_plainly(clocked):
    page, probe, _ = clocked
    page.fire("request", _request(method="OPTIONS"))  # 預檢不算送出
    page.fire("request", _request(url="https://x.supabase.co/auth/v1/token"))
    assert "沒有送出" in probe.summary()


def test_a_network_failure_is_not_reported_as_in_flight(clocked):
    page, probe, _ = clocked
    page.fire("request", _request())
    page.fire("requestfailed", _request(failure="net::ERR_FAILED"))
    assert "net::ERR_FAILED" in probe.summary()


def test_the_step1_failure_message_carries_the_probe_summary(monkeypatch):
    page = StubPage()

    class Never:
        def to_be_visible(self, timeout):
            raise AssertionError("not visible")

    monkeypatch.setattr(auth_gate, "expect", lambda _target: Never())
    monkeypatch.setattr(auth_gate, "dump_page", lambda _page, _label: "頁面文字：檢查中...")
    auth = SimpleNamespace(submit_email=lambda: page.fire("request", _request()))
    with pytest.raises(AssertionError, match="仍未回應"):
        auth_gate.submit_email_and_expect(page, auth, "auth-login-button")
    assert not any(page.handlers.values()), "監聽要拆掉,不然每次登入都多掛一組"
