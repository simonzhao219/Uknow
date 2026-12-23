"""`scripts/probe-checkout.py`（正式站付款頁探測）對本機 dev server＋全 mock 網路的測試。

PayUni 用**真實網域**攔截（`context.route` 後註冊者勝，蓋過 conftest 的擋網守衛），
因為判定邏輯看的就是 host；沒有任何請求離開瀏覽器。
"""

import importlib.util
import sys
from pathlib import Path

import pytest

from config import API_BASE, BASE_URL
from conftest import REAL_NETWORK_GUARD_PATTERNS
from mocks.backend_api_mock import BackendApiMock
from mocks.supabase_auth_mock import SupabaseAuthMock

_spec = importlib.util.spec_from_file_location(
    "probe_checkout", Path(__file__).resolve().parent.parent / "scripts" / "probe-checkout.py"
)
probe = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = probe
_spec.loader.exec_module(probe)

EMAIL = "probe-account@example.com"
PASSWORD = "Probe-secret-Passw0rd"
UPP_URL = "https://api.payuni.com.tw/api/upp"
PAY_PAGE = '<meta charset="utf-8"><h1>Uknow 年費會員</h1><p>NT$ 1,200</p><input name="CardNo">'


class Gateway:
    """假統一金流：記下收到的請求，回應由測試指定。"""

    def __init__(self, status=200, body=PAY_PAGE, location=None):
        self.status, self.body, self.location = status, body, location
        self.requests = []

    def install(self, context):
        context.route("https://api.payuni.com.tw/**", self._handle)
        context.route(
            "https://vendor.payuni.com.tw/**",
            lambda route: route.fulfill(status=200, content_type="text/html", body="error"),
        )

    def _handle(self, route):
        self.requests.append(route.request.method)
        headers = {"Location": self.location} if self.location else {}
        route.fulfill(status=self.status, headers=headers, content_type="text/html", body=self.body)


@pytest.fixture
def run(browser):
    def _run(gateway, profile_step=1, login="success", account_exists=True, prepare_status=200):
        def new_context():
            context = browser.new_context(locale="zh-TW")
            # 自己開的 context 沒有 conftest 的擋網守衛；先註冊，之後的 mock 會蓋過它。
            for pattern in REAL_NETWORK_GUARD_PATTERNS:
                context.route(pattern, lambda route: route.abort("failed"))
            api, auth = BackendApiMock(context), SupabaseAuthMock(context)
            api.set_profile(profile_step)
            api.set_check_email(account_exists)
            if login == "success":
                auth.mock_login_success(EMAIL)
            else:
                auth.mock_login_invalid_credentials()
            if prepare_status == 200:
                context.route(
                    f"{API_BASE}/payuni/prepare**",
                    lambda route: route.fulfill(
                        status=200,
                        content_type="application/json",
                        body='{"success":true,"data":{"MerID":"E2E","Version":"1.0","EncryptInfo":"e",'
                        f'"HashInfo":"h","apiUrl":"{UPP_URL}","mode":"production","tradeNo":"T1"}}}}',
                    ),
                )
            else:
                api.set_prepare_error("boom", status=prepare_status)
            gateway.install(context)
            return context

        return probe.run_probe(new_context, BASE_URL, EMAIL, PASSWORD, timeout_s=8)

    return _run


def test_payment_page_opened_passes_and_fills_nothing(run):
    gateway = Gateway()
    result = run(gateway)
    assert result.failure is None
    assert result.orders == 1
    assert result.markers == {"amount": True, "product": True, "card_field": True}
    assert gateway.requests == ["POST"]  # 只有開付款頁那一次，沒有送出任何付款表單


def test_gateway_403_retries_once_and_creates_at_most_two_orders(run):
    gateway = Gateway(status=403, body="blocked")
    result = run(gateway)
    assert result.failure == "gateway_http_error"
    assert result.first_failure == "gateway_http_error"
    assert result.orders == 2
    assert len(gateway.requests) == 2


def test_general_error_redirect_is_reported_as_error_page(run):
    gateway = Gateway(status=302, location="https://vendor.payuni.com.tw/error/general-error.html")
    assert run(gateway).failure == "gateway_error_page"


def test_unrecognised_page_is_content_missing(run):
    assert run(Gateway(body="<p>hello</p>")).failure == "gateway_content_missing"


def test_rejected_login_is_broken_probe_without_orders_or_retry(run):
    gateway = Gateway()
    result = run(gateway, login="rejected")
    assert (result.failure, result.orders) == ("login_rejected", 0)
    assert gateway.requests == []


def test_unknown_account_is_broken_probe(run):
    assert run(Gateway(), account_exists=False).failure == "account_not_found"


def test_member_account_is_broken_probe(run):
    result = run(Gateway(), profile_step=3)
    assert (result.failure, result.orders) == ("has_membership", 0)


def test_prepare_failure_is_uknow(run):
    result = run(Gateway(), prepare_status=500)
    assert result.failure == "prepare_failed"
    assert probe.REASONS[result.failure][0] == "uknow"


def test_report_never_prints_credentials(run, capsys, tmp_path, monkeypatch):
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "out"))
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary"))
    result = run(Gateway(), login="rejected")
    assert probe.report(result, manual=True) == 1
    captured = capsys.readouterr()
    everything = captured.out + captured.err + (tmp_path / "out").read_text() + (tmp_path / "summary").read_text()
    assert EMAIL not in everything and PASSWORD not in everything
    assert "level=P2" in everything


def test_spacing_waits_until_31_minutes_after_last_run():
    now = 1_800_000_000.0
    stamp = "2027-01-15T08:00:00Z"  # == 1_800_000_000
    runs = [
        {"id": 1, "conclusion": "success", "updated_at": stamp},
        {"id": 2, "conclusion": "skipped", "updated_at": "2027-01-15T08:30:00Z"},
        {"id": 3, "conclusion": "failure", "updated_at": "2027-01-15T07:00:00Z"},
    ]
    assert probe.seconds_to_wait(runs, "9", now + 60) == probe.SPACING_SECONDS - 60
    assert probe.seconds_to_wait(runs, "1", now + 60) == 0  # 自己與被跳過的不算
    assert probe.seconds_to_wait([], "9", now) == 0


def test_rerun_waits_full_spacing_even_with_no_visible_runs():
    assert probe.required_wait([], "9", 2, 0.0) == probe.SPACING_SECONDS
    assert probe.required_wait([], "9", 1, 0.0) == 0
