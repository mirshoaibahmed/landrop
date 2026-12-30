"""Browser tests: two real browser pages send files to each other over WebRTC.

Setup:  pip install -r requirements-dev.txt
        python -m playwright install chromium
Run:    python -m pytest tests

LANDROP_TEST_BROWSER can point at an already installed Chromium or Chrome.
"""

import pytest
from playwright.sync_api import expect

from helpers import (
    answer,
    connect,
    expect_queue,
    expect_received,
    queue_files,
    send,
    wait_until_moving,
)


def test_several_files_arrive_intact(pair, make_file):
    sender, receiver = pair
    sizes = [10, 20_000, 300_000, 1_000, 70_000, 16_384, 3_000_000]
    files = [make_file(f"file{i}.bin", size) for i, size in enumerate(sizes)]

    send(sender, receiver, *files)

    expect_queue(sender, "Completed")
    expect_received(receiver, *files)
    expect(receiver.locator(".transfer-card .speed")).to_have_text(
        ["Verified ✓"] * len(files)
    )
    expect(receiver.locator(".transfer-cancel-btn")).to_have_count(0)


def test_empty_file_is_not_skipped(pair, make_file):
    sender, receiver = pair
    files = [make_file("empty.txt", 0), make_file("full.txt", 100)]

    send(sender, receiver, *files)

    expect_queue(sender, "Completed")
    expect_received(receiver, *files)


def test_zip_mode(pair, make_file):
    sender, receiver = pair
    sender.check("#zipModeInput")

    send(sender, receiver, make_file("a.bin", 1_000), make_file("b.bin", 90_000))

    expect_queue(sender, "Completed")
    expect(receiver.locator(".transfer-card h4")).to_have_text(
        "Receiving: Documents.zip"
    )


@pytest.mark.parametrize("who", ["sender", "receiver"])
def test_pause_and_resume_keeps_file_intact(pair, make_file, who):
    sender, receiver = pair
    page = sender if who == "sender" else receiver
    path = make_file("paused.bin", 30_000_000)

    send(sender, receiver, path)
    wait_until_moving(page)
    page.click(".transfer-card .transfer-pause-btn")
    for each in pair:
        expect(each.locator(".transfer-card .speed")).to_have_text("Paused")

    sender.wait_for_timeout(500)
    sent = sender.evaluate("sendSession.sentBytes")
    sender.wait_for_timeout(500)
    assert sender.evaluate("sendSession.sentBytes") == sent < path.stat().st_size

    page.click(".transfer-card .transfer-pause-btn")
    expect_queue(sender, "Completed")
    expect_received(receiver, path)


@pytest.mark.parametrize("who", ["sender", "receiver"])
def test_next_transfer_works_after_cancel(pair, make_file, who):
    sender, receiver = pair
    page = sender if who == "sender" else receiver

    send(sender, receiver, make_file("cancelled.bin", 30_000_000))
    wait_until_moving(page)
    page.click(".transfer-card .transfer-cancel-btn")
    expect_queue(sender, "Cancelled")
    expect(receiver.locator(".transfer-card .speed")).to_have_text("Cancelled")

    path = make_file("next.bin", 50_000)
    send(sender, receiver, path)

    expect_queue(sender, "Cancelled", "Completed")
    expect_received(receiver, path)


def test_next_transfer_works_after_reject(pair, make_file):
    sender, receiver = pair
    queue_files(sender, make_file("unwanted.bin", 1_000))
    answer(receiver, "Reject")
    expect_queue(sender, "Rejected")

    path = make_file("wanted.bin", 1_000)
    send(sender, receiver, path)

    expect_queue(sender, "Rejected", "Completed")
    expect_received(receiver, path)


def test_both_devices_can_send_at_once(pair, make_file):
    first, second = pair
    to_second = make_file("to-second.bin", 5_000_000)
    to_first = make_file("to-first.bin", 5_000_000)

    queue_files(first, to_second)
    expect(second.locator(".modal-visible")).to_have_count(1)
    second.set_input_files("#fileInput", str(to_first))
    second.evaluate("requestFileSend()")
    answer(first, "Accept")
    answer(second, "Accept")

    expect_queue(first, "Completed")
    expect_queue(second, "Completed")
    expect_received(first, to_first)
    expect_received(second, to_second)


def test_lost_connection_fails_the_transfer(pair, make_file):
    sender, receiver = pair
    path = make_file("lost.bin", 60_000_000)

    send(sender, receiver, path)
    wait_until_moving(sender)
    queue_files(sender, make_file("queued.bin", 1_000))
    receiver.evaluate("peerConnection.close()")

    expect_queue(sender, "Failed", "Failed")
    expect(sender.locator(".transfer-card .speed")).to_have_text("Failed")
    assert receiver.downloads == []


def test_queued_files_never_go_to_another_device(pair, open_device, make_file):
    sender, receiver = pair
    other = open_device("Gamma")

    queue_files(sender, make_file("for-beta.bin", 1_000))
    expect(receiver.locator(".modal-visible")).to_have_count(1)
    queue_files(sender, make_file("also-for-beta.bin", 1_000))
    sender.locator(".device-card", has_text="Gamma").locator(".connect-btn").click()
    answer(sender, "Connect")
    answer(other, "Accept")
    answer(other, "Not now")

    expect_queue(sender, "Failed", "Failed")
    other.wait_for_timeout(500)
    expect(other.locator(".modal-visible")).to_have_count(0)


def test_corrupted_file_is_reported_to_the_sender(pair, make_file):
    sender, receiver = pair
    sender.evaluate("""() => {
        const send = dataChannel.send.bind(dataChannel);
        let chunks = 0;
        dataChannel.send = data => {
            if (typeof data !== "string" && ++chunks === 3) {
                data = data.slice(0);
                new Uint8Array(data)[0] ^= 255;
            }
            send(data);
        };
    }""")
    bad, good = make_file("bad.bin", 12_000_000), make_file("good.bin", 5_000)

    send(sender, receiver, bad, good)

    expect_queue(sender, "Failed")
    expect(sender.locator(".transfer-card .speed")).to_have_text(
        ["Failed ✕", "Completed ✓"]
    )
    expect_received(receiver, good)


def test_slow_disk_holds_back_the_sender(open_device, make_file):
    sender = open_device("Alpha")
    receiver = open_device("Beta", stream_saver=True)
    connect(sender, receiver)
    receiver.evaluate(
        "() => { window.holdWrites = new Promise(done => window.releaseWrites = done); }"
    )
    files = [make_file("large.bin", 30_000_000), make_file("small.bin", 100)]

    send(sender, receiver, *files)
    sender.wait_for_timeout(3000)
    assert 0 < sender.evaluate("sendSession.sentBytes") < 9_000_000

    receiver.evaluate("window.holdWrites = null; window.releaseWrites()")
    expect_queue(sender, "Completed")
    assert receiver.evaluate("[window.written, window.closedStreams]") == [
        30_000_100,
        2,
    ]


def test_device_comes_back_after_losing_the_server(pair, make_file):
    sender, receiver = pair
    device = sender.locator(".device-card", has_text="Beta")

    receiver.evaluate("() => { socket.disconnect(); }")
    expect(device).to_have_count(0)
    receiver.evaluate("() => { socket.connect(); }")
    expect(device).to_have_count(1)

    # Files go directly, so the open connection survives.
    path = make_file("after.bin", 1_000)
    send(sender, receiver, path)
    expect_received(receiver, path)
