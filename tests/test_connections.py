"""Browser tests for connecting, declining and untrusted names.

Run:  python -m pytest tests/test_connections.py
"""

from playwright.sync_api import expect

from helpers import (
    STALL_LINK,
    answer,
    connect,
    expect_queue,
    expect_received,
    send,
    wait_until_moving,
)

EVIL = '<img src=x onerror="window.hacked = true">'


def click_connect(page, name):
    page.locator(".device-card", has_text=name).locator(".connect-btn").click()


def is_connected(*pages):
    return all(p.evaluate("dataChannel?.readyState") == "open" for p in pages)


def test_device_names_are_shown_as_text(open_device):
    page = open_device("Alpha")
    evil = open_device(EVIL)

    expect(page.locator(".device-name")).to_have_text(EVIL)
    click_connect(evil, "Alpha")
    expect(page.locator(".modal-visible .modal-message")).to_contain_text(EVIL)
    page.wait_for_timeout(300)
    assert page.evaluate("window.hacked") is None


def test_file_names_are_shown_as_text(pair):
    sender, receiver = pair
    sender.evaluate(
        """name => {
            const files = new DataTransfer();
            files.items.add(new File(["hello"], name));
            fileInput.files = files.files;
            requestFileSend();
        }""",
        EVIL,
    )
    answer(receiver, "Accept")

    expect_queue(sender, "Completed")
    expect(receiver.locator(".transfer-card h4")).to_have_text("Receiving: " + EVIL)
    expect(sender.locator(".queue-label")).to_have_text(EVIL)
    for page in pair:
        page.wait_for_timeout(300)
        assert page.evaluate("window.hacked") is None


def test_requester_is_told_about_a_decline(open_device):
    a, b = open_device("Alpha"), open_device("Beta")

    click_connect(a, "Beta")
    answer(b, "Decline")

    expect(a.locator("#status")).to_have_text("Beta declined the connection.")


def test_unanswered_request_is_declined(open_device):
    a, b = open_device("Alpha"), open_device("Beta")
    b.clock.install()

    click_connect(a, "Beta")
    expect(b.locator(".modal-visible")).to_have_count(1)
    b.clock.fast_forward(61_000)

    expect(a.locator("#status")).to_have_text("Beta declined the connection.")


def test_a_request_does_not_interrupt_a_transfer(pair, open_device, make_file):
    sender, receiver = pair
    other = open_device("Gamma")
    path = make_file("kept.bin", 20_000_000)

    sender.evaluate(STALL_LINK)
    send(sender, receiver, path)
    # The transfer can't finish while the network is held back.
    sender.wait_for_function("window.stalled")
    click_connect(other, "Beta")
    expect(receiver.locator(".modal-visible .modal-message")).to_contain_text("stop the transfer")
    answer(receiver, "Decline")

    expect(other.locator("#status")).to_have_text("Beta declined the connection.")
    sender.evaluate("release()")
    expect_queue(sender, "Completed")
    expect_received(receiver, path)


def test_declined_requester_keeps_its_connection(pair, open_device, make_file):
    sender, receiver = pair
    other = open_device("Gamma")

    click_connect(sender, "Gamma")
    answer(other, "Decline")
    expect(sender.locator("#status")).to_have_text("Gamma declined the connection.")

    path = make_file("still-works.bin", 1_000)
    send(sender, receiver, path)
    expect_received(receiver, path)


def test_accepting_switches_to_the_new_device(pair, open_device, make_file):
    _, receiver = pair
    other = open_device("Gamma")

    click_connect(other, "Beta")
    expect(receiver.locator(".modal-visible .modal-message")).to_contain_text("disconnect Alpha")
    answer(receiver, "Accept")
    answer(receiver, "Not now")
    other.wait_for_function("dataChannel?.readyState === 'open'")

    path = make_file("from-gamma.bin", 1_000)
    send(other, receiver, path)
    expect_received(receiver, path)


def test_second_request_is_told_to_wait(open_device):
    a, b, c = open_device("Alpha"), open_device("Beta"), open_device("Gamma")

    click_connect(a, "Beta")
    expect(b.locator(".modal-visible")).to_have_count(1)
    click_connect(c, "Beta")

    expect(c.locator("#status")).to_contain_text("answering another request")
    expect(b.locator(".modal-visible")).to_have_count(1)


def test_devices_that_ask_each_other_connect_once(open_device):
    a, b = open_device("Alpha"), open_device("Beta")

    click_connect(a, "Beta")
    expect(b.locator(".modal-visible")).to_have_count(1)
    b.evaluate("document.querySelector('.connect-btn').click()")
    expect(a.locator(".modal-visible")).to_have_count(1)
    answer(a, "Accept")

    for page in (a, b):
        page.wait_for_function("dataChannel?.readyState === 'open'")
    expect(b.locator(".modal-visible")).to_have_count(0)


def test_trusted_devices_reconnect_without_asking(open_device):
    a, b = open_device("Alpha"), open_device("Beta")

    for first, second, name in ((a, b, "Beta"), (b, a, "Alpha")):
        click_connect(first, name)
        answer(second, "Accept")
        answer(second, "Trust")
        first.wait_for_function("dataChannel?.readyState === 'open'")

    a.reload()
    expect(a.locator(".connect-btn")).to_have_text("Quick Connect")
    click_connect(a, "Beta")

    for page in (a, b):
        page.wait_for_function("dataChannel?.readyState === 'open'")
    expect(b.locator(".modal-visible")).to_have_count(0)


def test_trusted_device_still_asks_before_replacing_another(open_device):
    a, b, c = open_device("Alpha"), open_device("Beta"), open_device("Gamma")
    connect(a, b)
    c.evaluate("id => trustDevice(id)", b.evaluate("deviceId"))
    b.evaluate("id => trustDevice(id)", c.evaluate("deviceId"))

    click_connect(c, "Beta")

    expect(b.locator(".modal-visible .modal-message")).to_contain_text("disconnect Alpha")
    assert is_connected(a, b)
