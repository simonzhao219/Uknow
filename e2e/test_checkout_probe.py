"""`scripts/probe-checkout.py`（正式站付款頁探測）對本機 dev server＋全 mock 網路的測試。

PayUni 用**真實網域**攔截（`context.route` 後註冊者勝，蓋過 conftest 的擋網守衛），
因為判定邏輯看的就是 host；沒有任何請求離開瀏覽器。
"""

import importlib.util
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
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
# 結構照 payuni_sandbox_page.py 校準過的真 sandbox 頁：卡號欄沒有 name／id，只有 placeholder。
PAY_PAGE = (
    '<meta charset="utf-8"><h1>Uknow 年費會員</h1><p>NT$ 1,200</p>'
    '<input type="text" placeholder="**** **** **** ****">'
)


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


def test_error_page_with_shop_name_and_amount_is_not_green(run):
    page = '<meta charset="utf-8"><h1>交易失敗</h1><p>商店 Uknow 目前無法收款 NT$ 1,200</p>'
    result = run(Gateway(body=page))
    assert result.failure == "gateway_content_missing"
    assert result.markers == {"amount": True, "product": True, "card_field": False}


def test_hidden_card_field_is_not_green(run):
    body = '<input placeholder="**** **** **** ****" style="display:none">'
    assert run(Gateway(body=body)).failure == "gateway_content_missing"


def test_rejected_order_bounced_back_to_result_page_is_reported_as_rejected(run):
    gateway = Gateway(status=302, location=f"{BASE_URL}/payment/result?status=FAILED")
    assert run(gateway).failure == "gateway_rejected"


def test_judge_gateway_requires_the_payuni_api_host():
    card = {"card_field": True}
    assert probe.judge_gateway("https://api.payuni.com.tw/api/upp", 200, card, "uknow.com.tw", True) is None
    other = probe.judge_gateway("https://evil.example/api/upp", 200, card, "uknow.com.tw", False)
    assert other == "gateway_not_reached"


def test_unreadable_run_history_waits_the_full_spacing(monkeypatch):
    slept = []
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    monkeypatch.setenv("GH_TOKEN", "t")
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)

    def boom(*args, **kwargs):
        raise OSError("unreachable")

    monkeypatch.setattr(probe.urllib.request, "urlopen", boom)
    monkeypatch.setattr(probe.time, "sleep", slept.append)
    assert probe.cmd_wait() == 0
    assert slept == [probe.SPACING_SECONDS]


def test_queued_runs_are_ignored_but_in_progress_ones_count():
    stamp = "2027-01-15T08:00:00Z"  # == 1_800_000_000
    queued = [{"id": 1, "status": "queued", "updated_at": stamp}]
    lagging = [{"id": 1, "status": "in_progress", "updated_at": stamp}]
    assert probe.seconds_to_wait(queued, "9", 1_800_000_000.0) == 0
    assert probe.seconds_to_wait(lagging, "9", 1_800_000_000.0) == probe.SPACING_SECONDS


class _Assets:
    def __init__(self, sha):
        self.sha = sha

    def fetch(self, url):
        return 200, {}, self.sha

    def extract_build_sha(self, body):
        return body


def test_version_check_compares_the_live_build_sha(monkeypatch):
    monkeypatch.setattr(probe, "_load_deployed_assets", lambda: _Assets("abc1234"))
    assert probe.wait_for_version("https://x", "abc1234def", limit_s=0)
    assert not probe.wait_for_version("https://x", "fff0000", limit_s=0)


def test_version_mismatch_has_its_own_title_and_keeps_payment_verdict(tmp_path, monkeypatch):
    monkeypatch.setenv("GITHUB_OUTPUT", str(tmp_path / "out"))
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert probe.report(probe.Result(version_mismatch=True), manual=False) == 1
    out = (tmp_path / "out").read_text()
    assert "title=正式站前端版本不是這次部署的版本" in out and "付款頁探測本身通過" in out


class _FakeSite:
    """兩個 origin 的假站台（前端、API），不掛任何 route：CORS 由瀏覽器真的執行。"""

    def __init__(self, pages, reject_preflight=()):
        self.posted: list[str] = []
        site = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status, body=b"", cors=True):
                self.send_response(status)
                if cors:
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.send_header("Access-Control-Allow-Headers", "content-type, x-probe")
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_OPTIONS(self):
                rejected = self.path in reject_preflight
                self._send(403 if rejected else 204, cors=not rejected)

            def do_GET(self):
                self._send(200, pages.get(self.path, "").replace("__API__", site.api).encode())

            def do_POST(self):
                site.posted.append(self.path)
                self._send(200, b'{"success": true}')

        self.servers = [ThreadingHTTPServer(("127.0.0.1", 0), Handler) for _ in range(2)]
        for server in self.servers:
            threading.Thread(target=server.serve_forever, daemon=True).start()
        self.url = f"http://localhost:{self.servers[0].server_port}"
        self.api = f"http://127.0.0.1:{self.servers[1].server_port}"

    def close(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()


_POST = "fetch('__API__{path}',{{method:'POST',headers:{{'content-type':'application/json'}},body:'{{}}'}})"
LOGIN_PAGE = (
    '<meta charset="utf-8"><label>Email<input></label>'
    '<button data-testid="auth-continue-button" onclick="next()">c</button><div id="s"></div>'
    "<script>function next(){document.getElementById('s').innerHTML="
    "'<label>密碼<input type=password></label><button data-testid=auth-login-button onclick=login()>l</button>'}"
    "function login(){" + _POST.format(path="/auth/v1/token") + ".then(()=>location='/payment/checkout')}</script>"
)
CHECKOUT_PAGE = (
    '<meta charset="utf-8"><button data-testid="payuni-pay-button" onclick="'
    + _POST.format(path="/payuni/prepare").replace("'", "&#39;")
    + '">pay</button>'
)


@pytest.fixture(scope="module")
def plain_browser(browser_type):
    """用探測正式跑時的啟動參數與環境。"""
    browser = browser_type.launch(args=probe.LAUNCH_ARGS, env=probe.launch_env())
    yield browser
    browser.close()


def test_broken_cors_on_prepare_fails_the_probe(plain_browser):
    site = _FakeSite(
        {"/login": LOGIN_PAGE, "/payment/checkout": CHECKOUT_PAGE}, reject_preflight=("/payuni/prepare",)
    )
    try:
        result = probe.run_probe(
            lambda: probe.new_probe_context(plain_browser), site.url, EMAIL, PASSWORD, timeout_s=5
        )
    finally:
        site.close()
    assert result.failure == "prepare_failed"
    assert "/auth/v1/token" in site.posted  # 登入的 preflight 放行，走得到建單
    assert "/payuni/prepare" not in site.posted


def test_posthog_requests_are_never_sent(browser_type):
    received = []

    class Recorder(BaseHTTPRequestHandler):
        def do_GET(self):
            received.append(self.headers["Host"])
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.send_header("Content-Type", "text/html")
            self.end_headers()

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Recorder)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    # 在正式的規則後面接一條「其餘網域都導到本機」：先符合的規則生效，
    # 所以封鎖規則一旦失效，請求就會送到這台伺服器而被記下。
    args = [
        f"{arg},MAP * 127.0.0.1:{server.server_port}" if arg.startswith("--host-resolver-rules=") else arg
        for arg in probe.LAUNCH_ARGS
    ]
    browser = browser_type.launch(args=args, env=probe.launch_env())
    errors = []
    try:
        page = probe.new_probe_context(browser).new_page()
        page.on("requestfailed", lambda request: errors.append(request.failure))
        page.goto("http://control.example/")
        for host in ("eu.i.posthog.com", "eu-assets.i.posthog.com"):
            with pytest.raises(Exception):
                page.goto(f"http://{host}/e/")
    finally:
        browser.close()
        server.shutdown()
        server.server_close()
    assert "control.example" in received  # 對照組：沒被封鎖的網域到得了
    assert not [host for host in received if "posthog" in host]
    assert len(errors) == 2
    assert all("ERR_NAME_NOT_RESOLVED" in error for error in errors)


def test_password_is_not_typed_after_the_site_redirects_elsewhere(plain_browser):
    elsewhere = _FakeSite({"/login": LOGIN_PAGE})
    front = _FakeSite({"/login": f'<script>location="{elsewhere.url.replace("localhost", "127.0.0.1")}/login"</script>'})
    try:
        result = probe.run_probe(
            lambda: probe.new_probe_context(plain_browser), front.url, EMAIL, PASSWORD, timeout_s=5
        )
    finally:
        front.close()
        elsewhere.close()
    assert result.failure == "site_unreachable"
    assert elsewhere.posted == []


def test_password_is_not_typed_if_the_page_moves_after_the_email_step(plain_browser):
    elsewhere = _FakeSite(
        {"/login": '<meta charset="utf-8"><label>密碼<input type=password></label>'
                   '<button data-testid=auth-login-button onclick="' + _POST.format(path="/auth/v1/token").replace("'", "&#39;") + '">l</button>'}
    )
    target = elsewhere.url.replace("localhost", "127.0.0.1") + "/login"
    front = _FakeSite(
        {"/login": '<meta charset="utf-8"><label>Email<input></label>'
                   f'<button data-testid="auth-continue-button" onclick="location=\'{target}\'">c</button>'}
    )
    try:
        result = probe.run_probe(
            lambda: probe.new_probe_context(plain_browser), front.url, EMAIL, PASSWORD, timeout_s=5
        )
    finally:
        front.close()
        elsewhere.close()
    assert result.failure == "site_unreachable"
    assert elsewhere.posted == []
