"""Browser tests: transfers continue after the connection was lost.

Run:  python -m pytest tests/test_reconnect.py
"""

import pytest
from playwright.sync_api import expect

from helpers import (
    WAIT,
    answer,
    connect,
    expect_queue,
    expect_received,
    queue_files,
    send,
    wait_until_moving,
)

BIG = 30_000_000
BREAK = "() => { peerConnection.close(); }"
GO_OFFLINE = "() => { socket.disconnect(); peerConnection.close(); }"
GO_ONLINE = "() => { socket.connect(); }"


def break_and_reconnect(page, sender):
    sender.evaluate("() => { window.oldChannel = dataChannel; }")
    page.evaluate(BREAK)
    sender.wait_for_function(
        "dataChannel?.readyState === 'open' && dataChannel !== window.oldChannel",
        timeout=WAIT,
    )


def expect_status(page, text):
    expect(page.locator("#status")).to_contain_text(text, timeout=WAIT)


@pytest.mark.parametrize("who", ["sender", "receiver"])
def test_transfer_continues_after_a_lost_connection(pair, make_file, who):
    sender, receiver = pair
    files = [make_file("first.bin", BIG), make_file("second.bin", 50_000)]

    send(sender, receiver, *files)
    wait_until_moving(receiver)
    # Counts the files that start from here on.
    receiver.evaluate(
        """() => {
            window.starts = 0;
            const start = startReceivingFile;
            startReceivingFile = (...args) => { window.starts += 1; start(...args); };
        }"""
    )
    (sender if who == "sender" else receiver).evaluate(BREAK)

    expect_queue(sender, "Completed")
    expect_received(receiver, *files)
    # The first file went on from where it was: only the second one started.
    assert receiver.evaluate("window.starts") == 1


def test_transfer_survives_several_breaks(pair, make_file):
    sender, receiver = pair
    path = make_file("bumpy.bin", 60_000_000)

    send(sender, receiver, path)
    for page in (receiver, sender, receiver):
        before = receiver.evaluate("receiveSession.receivedBytes")
        receiver.wait_for_function(
            "before => receiveSession.receivedBytes > before + 2e6", arg=before
        )
        break_and_reconnect(page, sender)

    expect_queue(sender, "Completed")
    expect_received(receiver, path)


def test_both_directions_continue(pair, make_file):
    first, second = pair
    to_second, to_first = make_file("one.bin", BIG), make_file("two.bin", BIG)

    send(first, second, to_second)
    send(second, first, to_first)
    first.wait_for_function("receiveSession.receivedBytes > 1e6")
    first.evaluate(BREAK)

    expect_queue(first, "Completed")
    expect_queue(second, "Completed")
    expect_received(first, to_first)
    expect_received(second, to_second)


def test_accepting_while_offline_is_not_lost(pair, make_file):
    sender, receiver = pair
    path = make_file("offline-accept.bin", 1_000)

    queue_files(sender, path)
    expect(receiver.locator(".modal-visible")).to_have_count(1)
    receiver.evaluate(GO_OFFLINE)
    expect_status(sender, "Reconnecting")
    answer(receiver, "Accept")
    receiver.evaluate(GO_ONLINE)

    expect_queue(sender, "Completed")
    expect_received(receiver, path)


def test_lost_result_is_recovered(pair, make_file):
    sender, receiver = pair
    path = make_file("done.bin", 1_000)
    receiver.evaluate(
        """() => {
            const send = dataChannel.send.bind(dataChannel);
            dataChannel.send = data => {
                if (JSON.parse(data).type === "transfer_result") {
                    peerConnection.close();
                } else {
                    send(data);
                }
            };
        }"""
    )

    send(sender, receiver, path)

    expect_queue(sender, "Completed")
    expect_received(receiver, path)


@pytest.mark.parametrize("who", ["sender", "receiver"])
def test_cancelling_while_offline_reaches_the_other_device(pair, make_file, who):
    sender, receiver = pair
    page, other = (sender, receiver) if who == "sender" else (receiver, sender)

    send(sender, receiver, make_file("cancelled.bin", BIG))
    wait_until_moving(receiver)
    page.evaluate(GO_OFFLINE)
    expect_status(other, "Reconnecting")
    page.click(".transfer-card .transfer-cancel-btn")
    page.evaluate(GO_ONLINE)

    expect_status(other, "Transfer cancelled by peer")
    expect_queue(sender, "Cancelled")


def test_paused_transfer_stays_paused(pair, make_file):
    sender, receiver = pair
    path = make_file("paused.bin", BIG)

    send(sender, receiver, path)
    wait_until_moving(receiver)
    receiver.click(".transfer-card .transfer-pause-btn")
    receiver.evaluate(BREAK)
    expect_status(sender, "Transfer is paused")
    expect_status(receiver, "Transfer is paused")
    sender.click(".transfer-card .transfer-pause-btn")

    expect_queue(sender, "Completed")
    expect_received(receiver, path)


def test_reloaded_page_fails_the_transfer(pair, make_file):
    sender, receiver = pair

    send(sender, receiver, make_file("lost.bin", BIG))
    wait_until_moving(sender)
    receiver.on("dialog", lambda dialog: dialog.accept())
    receiver.reload()

    expect_queue(sender, "Failed")
    expect_status(sender, "Beta no longer has this transfer")


def test_gives_up_when_the_device_stays_away(pair, make_file):
    sender, receiver = pair
    sender.clock.install()

    send(sender, receiver, make_file("lost.bin", BIG))
    wait_until_moving(sender)
    queue_files(sender, make_file("queued.bin", 1_000))
    receiver.close()
    sender.wait_for_function("reconnecting")
    sender.clock.fast_forward(121_000)

    expect_queue(sender, "Failed", "Failed")


def test_other_devices_cannot_resume_a_transfer(pair, open_device, make_file):
    sender, receiver = pair
    other = open_device("Gamma")
    path = make_file("private.bin", BIG)

    send(sender, receiver, path)
    wait_until_moving(receiver)
    other.evaluate(
        "id => sendConnectRequest({ deviceId: id, deviceName: 'Beta' }, true)",
        receiver.evaluate("deviceId"),
    )
    other.wait_for_function("outgoingRequest === null")

    expect_queue(sender, "Completed")
    expect_received(receiver, path)


def test_slow_disk_does_not_lose_data(open_device, make_file):
    sender = open_device("Alpha")
    receiver = open_device("Beta", stream_saver=True)
    connect(sender, receiver)
    receiver.evaluate(
        "() => { window.holdWrites = new Promise(done => window.releaseWrites = done); }"
    )

    send(sender, receiver, make_file("slow.bin", 20_000_000))
    sender.wait_for_function("sendSession.sentBytes > 7e6")
    break_and_reconnect(receiver, sender)
    receiver.evaluate("() => { window.holdWrites = null; window.releaseWrites(); }")

    expect_queue(sender, "Completed")
    assert receiver.evaluate("window.written") == 20_000_000
