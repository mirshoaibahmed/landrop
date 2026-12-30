"""Browser tests for settings, QR pairing and the installable app.

Run:  python -m pytest tests/test_settings.py
"""

import json
import urllib.request

from playwright.sync_api import expect

from helpers import answer, connect, expect_received, send

# The link inside the QR code, kept when the page draws the code.
READ_LINK = """() => {
    const original = qrcode;
    qrcode = (...args) => {
        const code = original(...args);
        const addData = code.addData;
        code.addData = data => { window.pairingLink = data; addData(data); };
        return code;
    };
}"""


def show_code(page):
    page.evaluate(READ_LINK)
    page.click("#openPairing")
    expect(page.locator("#qrCode svg")).to_be_visible()
    return page.evaluate("window.pairingLink")


def scan(page, link):
    page.evaluate("link => { location.hash = new URL(link).hash; }", link)


def expect_connected(*pages):
    for page in pages:
        page.wait_for_function("dataChannel?.readyState === 'open'")


def test_new_name_reaches_other_devices(open_device):
    a, b = open_device("Alpha"), open_device("Beta")

    a.click("#openSettings")
    a.fill("#newDeviceName", "Kitchen laptop")
    a.click("#deviceNameForm button")

    expect(b.locator(".device-name")).to_have_text("Kitchen laptop")
    expect(a.locator("#deviceNameInput")).to_have_value("Kitchen laptop")
    assert a.evaluate("localStorage.landrop_device_name") == "Kitchen laptop"


def test_trusted_device_can_be_removed(open_device):
    a, b = open_device("<b>Alpha</b>"), open_device("Beta")
    a.locator(".connect-btn").click()
    answer(b, "Accept")
    answer(b, "Trust")
    expect(b.locator(".connect-btn")).to_have_text("Quick Connect")

    b.click("#openSettings")
    expect(b.locator("#trustedList span")).to_have_text("<b>Alpha</b>")
    b.click("#trustedList button")

    expect(b.locator("#trustedList")).to_have_text("No trusted devices yet.")
    expect(b.locator(".connect-btn")).to_have_text("Connect")


def test_scanning_the_code_connects_without_a_prompt(open_device, make_file):
    a, b = open_device("Alpha"), open_device("Phone")

    scan(b, show_code(a))

    expect_connected(a, b)
    expect(a.locator("#pairingDialog")).to_be_hidden()
    expect(a.locator(".modal-visible .modal-title")).to_have_text("Trust Device")
    answer(a, "Not now")
    assert "connect=" not in b.url

    path = make_file("scanned.bin", 1_000)
    send(b, a, path)
    expect_received(a, path)


def test_link_opened_in_a_new_page_connects(open_device):
    a, b = open_device("Alpha"), open_device("Phone")
    link = show_code(a)

    b.goto("about:blank")
    b.goto(link)

    expect_connected(a, b)


def test_a_used_code_does_not_work_again(open_device):
    a, b, c = open_device("Alpha"), open_device("Phone"), open_device("Gamma")
    link = show_code(a)
    scan(b, link)
    expect_connected(a, b)
    answer(a, "Not now")

    scan(c, link)

    expect(a.locator(".modal-visible .modal-message")).to_contain_text("Gamma wants to connect")


def test_closing_the_code_makes_it_useless(open_device):
    a, b = open_device("Alpha"), open_device("Phone")
    link = show_code(a)
    a.locator("#pairingDialog .panel-actions button").click()

    scan(b, link)

    expect(a.locator(".modal-visible .modal-message")).to_contain_text("Phone wants to connect")


def test_code_of_an_unreachable_device_is_explained(open_device):
    page = open_device("Phone")
    page.clock.install()

    scan(page, f"http://localhost/#connect={'a' * 32}.{'b' * 32}")
    page.wait_for_function("scannedPairing")
    page.clock.fast_forward(11_000)

    expect(page.locator("#status")).to_contain_text("isn't on this network")


def test_scanned_code_does_not_cut_off_another_device(pair, open_device):
    a, b = pair
    c = open_device("Phone")

    scan(c, show_code(b))

    expect(b.locator(".modal-visible .modal-message")).to_contain_text("disconnect Alpha")
    expect_connected(a, b)


def test_request_is_visible_over_an_open_panel(open_device):
    a, b = open_device("Alpha"), open_device("Beta")
    b.click("#openSettings")

    connect(a, b)


def test_app_can_be_installed_and_loads_nothing_from_elsewhere(open_device, server):
    page = open_device("Alpha")
    hosts = set()
    page.on("request", lambda request: hosts.add(request.url.split("/")[2]))
    page.reload()
    expect(page.locator("#status")).to_contain_text("Online")

    devtools = page.context.new_cdp_session(page)
    errors = devtools.send("Page.getInstallabilityErrors")["installabilityErrors"]
    # Test pages run in private windows, which can never install apps.
    assert [e["errorId"] for e in errors if e["errorId"] != "in-incognito"] == []
    assert hosts == {server.split("/")[2]}

    with urllib.request.urlopen(server + "/static/manifest.webmanifest") as reply:
        manifest = json.load(reply)
    for icon in manifest["icons"]:
        assert urllib.request.urlopen(server + icon["src"]).status == 200


def test_files_are_saved_by_the_included_stream_saver(open_device, make_file):
    a, b = open_device("Alpha"), open_device("Beta", stream_saver="real")
    # Stream these small files too.
    b.add_init_script("window.LANDROP_STREAM_MIN_BYTES = 0")
    b.reload()
    expect(b.locator("#status")).to_contain_text("Online")
    connect(a, b)
    files = [make_file("large.bin", 5_000_000), make_file("empty.bin", 0)]

    send(a, b, *files)

    expect_received(b, *files)
    expect(b.locator(".transfer-card.stream-receive")).to_have_count(2)
