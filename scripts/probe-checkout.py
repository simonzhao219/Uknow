#!/usr/bin/env python3
"""正式站付款頁探測：登入 → 結帳頁 → 按付款 → 統一金流付款頁有打開。

**永遠不付款**：到統一金流付款頁就停，不填任何欄位、不送出。
repo 是 public、log 人人可看：輸出只有固定的分類代碼與固定文字——不印例外訊息
（Playwright 的呼叫紀錄會帶 fill 的值）、單號、表單欄位、帳號、頁面內容；不開 trace／截圖。

失敗分三類（`.github/workflows/checkout-probe.yml` 依此決定告警）：
  broken  探測本身壞了（帳密、帳號狀態）——請人修測試帳號或 Secrets
  uknow   Uknow 這端壞了（網站、登入、結帳頁、建單、版本）
  gateway 按了付款，統一金流付款頁沒打開

用法：
  probe-checkout.py wait   # 距上一次探測結束不足 31 分鐘就等（避開「30 分鐘 3 單」告警）
  probe-checkout.py probe  # 跑探測；帳密由 CHECKOUT_PROBE_EMAIL／PASSWORD 環境變數傳入
測試：e2e/test_checkout_probe.py（全 mock 網路）。
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
import time
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

BASE_URL = "https://uknow.com.tw"
GATEWAY_HOST = "api.payuni.com.tw"
ERROR_PATH = "/error/general-error.html"
# 卡號欄：第一個是 e2e/journey/builders/payuni_sandbox_page.py 對真 sandbox 校準過的結構
# （沒有 name／id，只有 placeholder），其餘留給改版。
CARD_SELECTOR = (
    "input[placeholder='**** **** **** ****'], input[autocomplete='cc-number'], "
    "input[name*='card' i], input[id*='card' i]"
)
# 用啟動參數擋分析流量，不用 context.route：只要有任何 route，Playwright 就替**每一個**
# CORS preflight 回 204 放行，後端 CORS 壞掉時探測仍會判綠。
# 有 proxy 時名稱由 proxy 解析，上面的規則會失效；headless shell 即使帶
# --no-proxy-server 仍讀 proxy 環境變數，所以 launch_env() 也要拿掉。
LAUNCH_ARGS = ["--no-proxy-server", "--host-resolver-rules=MAP *.posthog.com ~NOTFOUND"]


def launch_env() -> dict[str, str]:
    """瀏覽器用的環境變數：拿掉所有 *_proxy。"""
    return {key: value for key, value in os.environ.items() if not key.lower().endswith("_proxy")}
# 每次探測最多建 2 筆單（原單＋重試 1 次），兩次探測相隔至少 31 分鐘，
# 任何 30 分鐘內最多 2 筆，碰不到同一會員 3 單的告警門檻。
MAX_ATTEMPTS = 2
SPACING_SECONDS = 31 * 60
MAX_WAIT_SECONDS = 35 * 60
WORKFLOW_FILE = "checkout-probe.yml"

REASONS = {
    # broken
    "secrets_missing": ("broken", "GitHub 的測試帳號 Secrets 沒設定，請設定後重跑"),
    "account_not_found": ("broken", "測試帳號不存在，請確認 Secrets 的 Email"),
    "login_rejected": ("broken", "測試帳號登入被拒，請確認 GitHub 的測試帳號 Secrets"),
    "email_unverified": ("broken", "測試帳號 Email 未驗證，請到網站完成驗證"),
    "has_membership": ("broken", "測試帳號已有會籍，請換一個未付款帳號"),
    "needs_profile": ("broken", "測試帳號資料未填齊，請到網站補完基本資料"),
    "suspended": ("broken", "測試帳號被停權，請換一個測試帳號"),
    "payment_pending": ("broken", "測試帳號有已付款待開通的單，請處理後換一個未付款帳號"),
    "account_anomaly": ("broken", "測試帳號資料異常，請換一個測試帳號"),
    # uknow
    "site_unreachable": ("uknow", "正式站登入頁打不開，請開 Claude 處理"),
    "login_failed": ("uknow", "正式站登入沒有完成，請開 Claude 處理"),
    "checkout_missing": ("uknow", "登入後結帳頁沒有出現，請開 Claude 處理"),
    "prepare_failed": ("uknow", "按付款後建單失敗，請開 Claude 處理"),
    "version_mismatch": ("version", "正式站前端版本不是這次部署的版本，請開 Claude 處理"),
    "probe_error": ("uknow", "探測中途出錯，請開 Claude 處理"),
    # gateway
    "gateway_not_reached": ("gateway", "按付款後沒有連到統一金流"),
    "gateway_http_error": ("gateway", "統一金流付款頁回應錯誤狀態"),
    "gateway_error_page": ("gateway", "統一金流顯示錯誤頁"),
    "gateway_content_missing": ("gateway", "統一金流頁面沒有可輸入卡號的欄位"),
    "gateway_rejected": ("gateway", "統一金流拒絕這筆交易，請查商店狀態／憑證"),
}

ALERTS = {
    "broken": ("P2", "付款頁探測無法執行"),
    "uknow": ("P1", "正式站登入或結帳頁失敗"),
    "gateway": ("P1", "正式站按付款後統一金流頁沒打開"),
    "version": ("P1", "正式站前端版本不是這次部署的版本"),
}


class ProbeFailure(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code

    @property
    def category(self) -> str:
        return REASONS[self.code][0]


@dataclass
class Result:
    failure: str | None = None  # 最後一次嘗試的失敗代碼；None＝通過
    first_failure: str | None = None
    orders: int = 0
    markers: dict[str, bool] = field(default_factory=dict)
    version_mismatch: bool = False


def seconds_to_wait(runs: list[dict], current_run_id: str, now: float) -> int:
    """依先前探測 run 的結束時間算還要等幾秒。被跳過（沒建單）的 run 不算。"""
    wait = 0.0
    for run in runs:
        if str(run.get("id")) == current_run_id or run.get("conclusion") == "skipped":
            continue
        if run.get("status") in ("queued", "pending", "waiting", "requested"):
            continue
        finished = datetime.fromisoformat(run["updated_at"].replace("Z", "+00:00"))
        wait = max(wait, finished.timestamp() + SPACING_SECONDS - now)
    return int(wait + 0.999)


def required_wait(runs: list[dict], current_run_id: str, attempt: int, now: float) -> int:
    """Re-run 沿用同一個 run id，前一次嘗試建的單在清單裡查不到——一律等滿間隔。"""
    if attempt > 1:
        return SPACING_SECONDS
    return seconds_to_wait(runs, current_run_id, now)


def _is_payuni(url: str) -> bool:
    host = urlparse(url).hostname or ""
    return host == "payuni.com.tw" or host.endswith(".payuni.com.tw")


def judge_gateway(
    url: str, status: int | None, markers: dict[str, bool], own_host: str, saw_payuni: bool
) -> str | None:
    """按付款後最後停在哪一頁 → 失敗代碼；None＝付款頁有打開（看得到卡號欄）。

    `amount`／`product` 只供診斷：統一金流的錯誤頁也會有商店名。
    """
    parsed = urlparse(url)
    if parsed.path == ERROR_PATH:
        return "gateway_error_page"
    if saw_payuni and parsed.hostname == own_host and parsed.path.startswith("/payment/result"):
        return "gateway_rejected"
    if parsed.hostname != GATEWAY_HOST or status is None:
        return "gateway_not_reached"
    if status >= 400:
        return "gateway_http_error"
    if not markers.get("card_field"):
        return "gateway_content_missing"
    return None


def _has_visible_card_field(page) -> bool:
    for frame in page.frames:
        if not _is_payuni(frame.url):
            continue
        try:
            fields = frame.locator(CARD_SELECTOR)
            if any(fields.nth(i).is_visible() for i in range(fields.count())):
                return True
        except Exception:  # noqa: BLE001 — 已卸載的 frame 讀不到就略過
            continue
    return False


def read_markers(page, wait_s: float) -> dict[str, bool]:
    """付款頁的可辨識內容。只回布林值，不回頁面內容。卡號欄由前端畫出，最多等 `wait_s` 秒。"""
    deadline = time.monotonic() + wait_s
    card_field = _has_visible_card_field(page)
    while not card_field and time.monotonic() < deadline:
        page.wait_for_timeout(500)
        card_field = _has_visible_card_field(page)
    texts = []
    for frame in page.frames:
        try:
            texts.append(frame.locator("body").inner_text(timeout=5_000))
        except Exception:  # noqa: BLE001 — 跨來源或已卸載的 frame 讀不到就略過
            continue
    text = "\n".join(texts)
    return {
        "amount": re.search(r"(?<!\d)1,?200(?!\d)", text) is not None,
        "product": "Uknow" in text,
        "card_field": card_field,
    }


def _wait_for_checkout(page, timeout_s: float) -> None:
    """登入後輪詢落點：付款鈕可按＝通過；其他落點各有分類。"""
    deadline = time.monotonic() + timeout_s
    button = page.get_by_test_id("payuni-pay-button")
    while time.monotonic() < deadline:
        path = urlparse(page.url).path
        if path.startswith("/dashboard"):
            raise ProbeFailure("has_membership")
        if path.startswith("/auth/complete-profile"):
            raise ProbeFailure("needs_profile")
        if path.startswith("/auth/verify-otp"):
            raise ProbeFailure("email_unverified")
        if path.startswith("/payment/result"):
            raise ProbeFailure("payment_pending")
        if page.get_by_test_id("auth-anomaly").is_visible():
            raise ProbeFailure("account_anomaly")
        if page.get_by_role("heading", name="帳號已停權").is_visible():
            raise ProbeFailure("suspended")
        if path.startswith("/payment/checkout") and button.is_visible() and button.is_enabled():
            return
        page.wait_for_timeout(500)
    raise ProbeFailure("checkout_missing")


def _login(page, base_url: str, email: str, password: str, timeout_s: float) -> None:
    host = urlparse(base_url).hostname
    ms = timeout_s * 1000
    try:
        page.goto(f"{base_url}/login", timeout=ms)
        page.get_by_test_id("auth-continue-button").wait_for(timeout=ms)
    except Exception:  # noqa: BLE001
        raise ProbeFailure("site_unreachable") from None
    # 填帳密前確認表單真的在自家網域上。
    if urlparse(page.url).hostname != host:
        raise ProbeFailure("site_unreachable")

    try:
        page.get_by_label("Email", exact=True).fill(email)
        page.get_by_test_id("auth-continue-button").click()
        login = page.get_by_test_id("auth-login-button")
        login.or_(page.get_by_test_id("auth-signup-button")).first.wait_for(timeout=ms)
        if not login.is_visible():
            raise ProbeFailure("account_not_found")
        if urlparse(page.url).hostname != host:
            raise ProbeFailure("site_unreachable")
        page.get_by_label("密碼", exact=True).fill(password)
        with page.expect_response(lambda r: "/auth/v1/token" in r.url, timeout=ms) as token:
            login.click()
        response = token.value
    except ProbeFailure:
        raise
    except Exception:  # noqa: BLE001
        raise ProbeFailure("login_failed") from None

    if response.status in (400, 401):
        try:
            body = response.json()
        except Exception:  # noqa: BLE001
            body = {}
        code = body.get("error_code") or body.get("code")
        raise ProbeFailure("email_unverified" if code == "email_not_confirmed" else "login_rejected")
    if response.status >= 400:
        raise ProbeFailure("login_failed")


def _pay(page, result: Result, base_url: str, timeout_s: float) -> None:
    ms = timeout_s * 1000
    navigations: list = []

    def remember(response):
        if response.request.is_navigation_request() and response.frame == page.main_frame:
            navigations.append(response)

    page.on("response", remember)
    try:
        with page.expect_response(lambda r: "/payuni/prepare" in r.url, timeout=ms) as prepare:
            page.get_by_test_id("payuni-pay-button").click()
        response = prepare.value
    except Exception:  # noqa: BLE001
        result.orders += 1  # 回應沒收到不代表沒建單，保守算一筆
        raise ProbeFailure("prepare_failed") from None

    if response.status != 200:
        if response.status == 403:
            raise ProbeFailure("suspended")
        if response.status == 409:
            raise ProbeFailure("payment_pending")
        raise ProbeFailure("prepare_failed")
    result.orders += 1

    deadline = time.monotonic() + timeout_s
    ours = urlparse(base_url).hostname

    def settled() -> bool:
        if any(urlparse(n.url).hostname != ours and (n.status < 300 or n.status >= 400) for n in navigations):
            return True
        # 被拒單：付款網址直接導回自家結果頁，中間沒有 200 的外部頁面。
        return urlparse(page.url).path.startswith("/payment/result")

    while time.monotonic() < deadline and not settled():
        page.wait_for_timeout(500)

    # 給付款頁的前端腳本時間畫出內容（或把人導去錯誤頁）。
    for state in ("load", "networkidle"):
        try:
            page.wait_for_load_state(state, timeout=min(ms, 15_000))
        except Exception:  # noqa: BLE001
            pass

    external = [n for n in navigations if urlparse(n.url).hostname != ours]
    status = external[-1].status if external else None
    saw_payuni = any(_is_payuni(n.url) for n in navigations)
    on_gateway = urlparse(page.url).hostname == GATEWAY_HOST
    result.markers = read_markers(page, min(timeout_s, 15)) if on_gateway else {}
    failure = judge_gateway(page.url, status, result.markers, ours, saw_payuni)
    if failure:
        raise ProbeFailure(failure)


def run_probe(new_context, base_url: str, email: str, password: str, timeout_s: float = 60) -> Result:
    """跑探測（失敗重試一次）。`new_context` 每次回一個乾淨的 BrowserContext。"""
    result = Result()
    for _ in range(MAX_ATTEMPTS):
        context = new_context()
        try:
            page = context.new_page()
            _login(page, base_url, email, password, timeout_s)
            _wait_for_checkout(page, timeout_s)
            _pay(page, result, base_url, timeout_s)
            result.failure = None
            return result
        except ProbeFailure as failure:
            result.failure = failure.code
        except Exception:  # noqa: BLE001 — 不印例外：訊息可能帶帳密
            result.failure = "probe_error"
        finally:
            context.close()
        result.first_failure = result.first_failure or result.failure
        if REASONS[result.failure][0] == "broken":
            break  # 帳號問題重試也一樣
    return result


def new_probe_context(browser):
    """探測用的乾淨 context。**不掛任何 route**（見 LAUNCH_ARGS 的說明）。"""
    return browser.new_context(locale="zh-TW", viewport={"width": 390, "height": 844})


def _load_deployed_assets():
    path = Path(__file__).with_name("check-deployed-assets.py")
    spec = importlib.util.spec_from_file_location("check_deployed_assets", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def wait_for_version(base_url: str, expect_sha: str, limit_s: float = 600) -> bool:
    """正式站首頁的 build-sha 是否為這次部署的 commit；短暫等待後放棄。"""
    assets = _load_deployed_assets()
    deadline = time.monotonic() + limit_s
    while True:
        try:
            # 沿用 deploy smoke 的抓法與 User-Agent（Python-urllib 預設值可能被擋）。
            live = assets.extract_build_sha(assets.fetch(base_url)[2])
        except Exception:  # noqa: BLE001
            live = None
        if live and (expect_sha.lower().startswith(live.lower()) or live.lower().startswith(expect_sha.lower())):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(20)


def _write(env_name: str, text: str) -> None:
    path = os.environ.get(env_name)
    if path:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(text + "\n")


def _summary(line: str) -> None:
    print(line)
    _write("GITHUB_STEP_SUMMARY", line)


def report(result: Result, manual: bool) -> int:
    if manual and result.markers:
        # 只在手動跑印命中與否（不印頁面內容），用來校正判準。
        _summary("付款頁內容命中：" + "、".join(f"{k}={v}" for k, v in result.markers.items()))
    _summary(f"本次建立訂單數：{result.orders}")
    if result.failure is None and not result.version_mismatch:
        if result.first_failure:
            _summary(f"第一次失敗（{result.first_failure}）：{REASONS[result.first_failure][1]}；重試通過")
        _summary("✅ 付款頁有打開（未付款）")
        return 0
    code = result.failure or "version_mismatch"
    category, message = REASONS[code]
    level, title = ALERTS[category]
    if result.failure and result.version_mismatch:
        message += "；另外前端版本也不是這次部署的版本"
    elif result.version_mismatch:
        message += "（付款頁探測本身通過）"
    if result.first_failure and result.first_failure != result.failure:
        _summary(f"第一次失敗：{result.first_failure}")
    _summary(f"❌ {title}（{code}）：{message}")
    _write("GITHUB_OUTPUT", f"level={level}")
    _write("GITHUB_OUTPUT", f"title={title}")
    _write("GITHUB_OUTPUT", f"body={message}（{code}）")
    return 1


def cmd_wait() -> int:
    repo, token = os.environ["GITHUB_REPOSITORY"], os.environ["GH_TOKEN"]
    url = f"https://api.github.com/repos/{repo}/actions/workflows/{WORKFLOW_FILE}/runs?per_page=20"
    try:
        request = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            runs = json.load(response)["workflow_runs"]
        wait = required_wait(
            runs,
            os.environ.get("GITHUB_RUN_ID", ""),
            int(os.environ.get("GITHUB_RUN_ATTEMPT", "1")),
            datetime.now(timezone.utc).timestamp(),
        )
    except Exception:  # noqa: BLE001
        _summary("讀不到先前的探測紀錄，保守等滿間隔")
        wait = SPACING_SECONDS
    if wait > MAX_WAIT_SECONDS:
        _summary("略過：距上一次探測太近，超過可等待的上限（不算失敗）")
        _write("GITHUB_OUTPUT", "skip=true")
        return 0
    if wait > 0:
        _summary(f"距上一次探測不足 31 分鐘（或本次是重跑），等待 {wait} 秒")
        time.sleep(wait)
    return 0


def cmd_probe() -> int:
    manual = os.environ.get("MANUAL") == "true"
    email = os.environ.get("CHECKOUT_PROBE_EMAIL", "")
    password = os.environ.get("CHECKOUT_PROBE_PASSWORD", "")
    if not email or not password:
        return report(Result(failure="secrets_missing"), manual)
    base_url = os.environ.get("PROBE_BASE_URL") or BASE_URL
    expect_sha = os.environ.get("EXPECT_SHA", "").strip()
    # 版本不符仍照樣探測付款：版本另外回報。
    version_mismatch = bool(expect_sha) and not wait_for_version(base_url, expect_sha)

    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(args=LAUNCH_ARGS, env=launch_env())
            result = run_probe(lambda: new_probe_context(browser), base_url, email, password)
            browser.close()
    except Exception:  # noqa: BLE001 — 不印例外：訊息可能帶帳密
        result = Result(failure="probe_error")
    result.version_mismatch = version_mismatch
    return report(result, manual)


def main(argv: list[str]) -> int:
    commands = {"wait": cmd_wait, "probe": cmd_probe}
    if len(argv) != 1 or argv[0] not in commands:
        print("用法：probe-checkout.py wait|probe", file=sys.stderr)
        return 2
    return commands[argv[0]]()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
