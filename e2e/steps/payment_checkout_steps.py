"""Steps for payment_checkout.feature."""

import re

from playwright.sync_api import expect
from pytest_bdd import given, parsers, scenarios, then, when

from mocks.backend_api_mock import build_payuni_response
from steps.common_steps import *  # noqa: F401,F403

scenarios("payment_checkout.feature")


@then(parsers.parse('I should not see the text "{text}"'))
def should_not_see_text(page, text):
    expect(page.get_by_text(text)).to_have_count(0)


@given(parsers.parse('PayUni will report a successful payment for trade number "{trade_no}"'))
def payuni_success(api_mock, trade_no):
    # activate_profile：付款成功導回時，profile 也切換成有效會員——
    # 否則新版 PaymentResult 會停在「開通中」輪詢（付款成功但 profile
    # 永遠不轉 active 是事故情境，不是快樂路徑）。
    api_mock.mock_prepare_and_redirect(trade_no, "SUCCESS", activate_profile={"registration_step": 3})
    api_mock.set_payuni_result(trade_no, "completed", build_payuni_response("SUCCESS", TradeNo=trade_no))


@given(parsers.parse('PayUni will report a failed payment for trade number "{trade_no}"'))
def payuni_failed(api_mock, trade_no):
    api_mock.mock_prepare_and_redirect(trade_no, "FAILED")
    api_mock.set_payuni_result(
        trade_no,
        "failed",
        build_payuni_response("FAILED", TradeNo=trade_no, ResCode="51", ResCodeMsg="卡片額度不足"),
    )


@given("PayUni's prepare call never resolves")
def payuni_prepare_hangs(api_mock):
    api_mock.mock_prepare_that_never_resolves()


@given(parsers.parse('PayUni preparation fails with "{message}"'))
def payuni_prepare_fails(api_mock, message):
    api_mock.set_prepare_error(message, code="DUPLICATE_SUBSCRIPTION")


@given("logging out succeeds")
def logout_succeeds(auth_mock):
    auth_mock.mock_signout()


@given("resetting registration succeeds")
def reset_registration_succeeds(api_mock):
    api_mock.set_reset_registration_success()


@when("I click pay")
def click_pay(payment_checkout_page):
    payment_checkout_page.click_pay()


@when("I click pay later")
def click_pay_later(payment_checkout_page):
    payment_checkout_page.click_pay_later()


@then(parsers.parse('the pay-later button should be labeled "{label}"'))
def pay_later_button_labeled(payment_checkout_page, label):
    expect(payment_checkout_page.pay_later_button()).to_have_text(label, timeout=5_000)


@when("I click edit")
def click_edit(payment_checkout_page):
    payment_checkout_page.click_edit()


@then(parsers.parse('I should see the payment result "{state}"'))
def should_see_payment_result(payment_result_page, state):
    expect(payment_result_page.state_container(state)).to_be_visible(timeout=10_000)


@then("the pay button should be disabled")
def pay_button_disabled(payment_checkout_page):
    expect(payment_checkout_page.pay_button()).to_be_disabled(timeout=5_000)


@then("I should remain on the complete profile page")
def remain_on_complete_profile(page):
    # The bug this guards: clicking edit landed on /auth/complete-profile and
    # then bounced straight back to /payment/checkout. Wait past the profile
    # re-fetch that used to trigger the bounce, then assert we're still here and
    # the form actually rendered.
    page.wait_for_timeout(1500)
    expect(page).to_have_url(re.compile(r"/auth/complete-profile"))
    expect(page.get_by_text("完善個人資料")).to_be_visible(timeout=5_000)


@then(parsers.parse('the name field should contain "{value}"'))
def name_field_contains(page, value):
    expect(page.locator("#name")).to_have_value(value, timeout=5_000)


@then(parsers.parse('the phone field should contain "{value}"'))
def phone_field_contains(page, value):
    expect(page.locator("#phone")).to_have_value(value, timeout=5_000)


@given("I am logged in with registration step 1 as a suspended member")
def logged_in_suspended_step1(context):
    seed_authenticated_session(context, registration_step=1, suspended=True)


@then("the pay button is not shown")
def pay_button_not_shown(page):
    expect(page.get_by_test_id("payuni-pay-button")).to_have_count(0)


@given(parsers.parse('PayUni opens but never reports a result for trade number "{trade_no}"'))
def payuni_never_reports(api_mock, trade_no):
    api_mock.mock_prepare_with_stuck_gateway(trade_no)


@when("I use a 360 by 640 phone screen")
def small_phone_screen(page):
    page.set_viewport_size({"width": 360, "height": 640})


@when("I scroll the pay button into view")
def scroll_to_pay_button(payment_checkout_page):
    # scroll_into_view_if_needed 在鈕已可見時不會捲，量到的會是首屏；這裡要真的捲過去。
    payment_checkout_page.pay_button().evaluate("el => el.scrollIntoView({ block: 'center', behavior: 'instant' })")


@when("the PayUni page has opened")
def payuni_page_opened(page):
    expect(page.get_by_text("gateway stub")).to_be_visible(timeout=10_000)


@then(parsers.parse('the payment help should show "{text}"'))
def payment_help_shows(payment_checkout_page, text):
    expect(payment_checkout_page.payment_help()).to_contain_text(text, timeout=5_000)


@then("the pay button is ready")
def pay_button_ready(payment_checkout_page):
    # 狀態確認完鈕才可按；提示框也是那之後才會出現，太早量會恆真。
    expect(payment_checkout_page.pay_button()).to_be_enabled(timeout=10_000)


@then("no payment help should take up space")
def no_payment_help(payment_checkout_page):
    expect(payment_checkout_page.payment_help()).to_be_empty()
    gap = payment_checkout_page.pay_button().evaluate(
        """button => {
          const help = document.querySelector('[data-testid="payment-help"]');
          const next = help.nextElementSibling.getBoundingClientRect().top;
          return next - button.getBoundingClientRect().bottom;
        }"""
    )
    assert abs(gap - 12) < 1, f"space under the pay button changed: {gap}px"


@then("the whole payment help and the pay button should fit on the screen together")
def help_and_button_fit(page, payment_checkout_page):
    button = payment_checkout_page.pay_button().bounding_box()
    help_box = payment_checkout_page.payment_help().bounding_box()
    assert button is not None and help_box is not None
    height = page.viewport_size["height"]
    assert button["y"] >= 0, f"pay button is above the viewport: {button}"
    assert help_box["y"] + help_box["height"] <= height, (
        f"payment help is cut off: bottom={help_box['y'] + help_box['height']} > {height}"
    )


@then(parsers.parse('the checkout events for "{trade_no}" should include "{first}" then "{second}"'))
def checkout_events_include(page, api_mock, trade_no, first, second):
    for _ in range(50):
        steps = [step for trade, step in api_mock.checkout_events if trade == trade_no]
        if first in steps and second in steps:
            break
        page.wait_for_timeout(100)
    assert first in steps and second in steps, f"recorded: {api_mock.checkout_events}"
    assert steps.index(first) < steps.index(second), f"wrong order: {steps}"
