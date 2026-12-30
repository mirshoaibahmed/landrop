"""Browser tests for the size limit, avatars and transfer analytics.

Run:  python -m pytest tests/test_extras.py
"""

import json
import os
import time
import zipfile

import pytest
from playwright.sync_api import expect

from helpers import (
    STALL_LINK,
    answer,
    connect,
    expect_queue,
    expect_received,
    queue_files,
    send,
    wait_until_moving,
)

GB = 1024**3
MB = 1024 * 1024


@pytest.fixture
def make_large_file(tmp_path):
    """Makes files that report a size without using that much disk space."""

    def make(name, size):
        path = tmp_path / name
        with path.open("wb") as file:
            file.truncate(int(size))
        return path

    return make


def history(page):
    return json.loads(page.evaluate("localStorage.landrop_transfer_history || '[]'"))


def test_too_large_file_is_not_sent(pair, make_large_file):
    sender, receiver = pair

    queue_files(sender, make_large_file("movie.mkv", 1.5 * GB + 1))

    modal = sender.locator(".modal-overlay.modal-visible")
    expect(modal).to_contain_text("movie.mkv")
    expect(modal).to_contain_text("LANDrop app")
    expect(modal.get_by_role("button")).to_have_text(["OK"])
    answer(sender, "OK")
    expect(sender.locator(".queue-state")).to_have_count(0)
    expect(receiver.locator(".modal-overlay.modal-visible")).to_have_count(0)


def test_file_at_the_limit_is_offered(pair, make_large_file):
    sender, receiver = pair

    queue_files(sender, make_large_file("movie.mkv", 1.5 * GB))

    expect(receiver.locator(".modal-overlay.modal-visible")).to_contain_text("1.50 GiB")


def test_other_files_can_still_be_sent(pair, make_file, make_large_file):
    sender, receiver = pair
    small = make_file("notes.txt", 5000)

    queue_files(sender, make_large_file("movie.mkv", 2 * GB), small)
    answer(sender, "Send the Others")
    answer(receiver, "Accept")

    expect_queue(sender, "Completed")
    expect_received(receiver, small)


def test_zip_is_limited_as_a_whole(pair, make_large_file):
    sender, _ = pair
    sender.check("#zipModeInput", force=True)

    queue_files(
        sender, make_large_file("a.bin", GB), make_large_file("b.bin", GB)
    )

    expect(sender.locator(".modal-overlay.modal-visible")).to_contain_text(
        "Turn off ZIP mode"
    )
    answer(sender, "OK")
    expect(sender.locator(".queue-state")).to_have_count(0)


# The sizes are only reported, so that no test has to build a large ZIP.
CHECK_SIZES = """async ([sizes, zip]) => {
    const files = sizes.map((size, index) => ({ name: `${index}.bin`, size }));
    const result = leaveOutLargeFiles(files, zip);
    const asked = document.querySelector(".modal-overlay");
    asked?.querySelector(".modal-primary").click();
    return { asked: Boolean(asked), sent: (await result).map(file => file.size) };
}"""
LIMIT = 3 * GB // 2
# 22 bytes, plus 76 and twice the name's length for each file.
ONE_FILE_ZIP = 22 + 76 + 2 * len("0.bin")
TWO_FILE_ZIP = ONE_FILE_ZIP + 76 + 2 * len("1.bin")


@pytest.mark.parametrize(
    "sizes, zip_mode, asked, sent",
    [
        ([LIMIT], False, False, [LIMIT]),
        ([LIMIT + 1], False, True, []),
        ([LIMIT, LIMIT], False, False, [LIMIT, LIMIT]),
        ([LIMIT + 1, LIMIT], False, True, [LIMIT]),
        # A ZIP of files named 0.bin and 1.bin adds this much to their sizes.
        ([LIMIT - ONE_FILE_ZIP], True, False, [LIMIT - ONE_FILE_ZIP]),
        ([LIMIT - ONE_FILE_ZIP + 1], True, True, []),
        ([LIMIT - TWO_FILE_ZIP - 1, 1], True, False, [LIMIT - TWO_FILE_ZIP - 1, 1]),
        ([LIMIT - TWO_FILE_ZIP, 1], True, True, []),
        ([LIMIT + 1], True, True, []),
    ],
)
def test_limit_boundary(open_device, sizes, zip_mode, asked, sent):
    page = open_device("Alpha")

    result = page.evaluate(CHECK_SIZES, [sizes, zip_mode])

    assert result == {"asked": asked, "sent": sent}


@pytest.mark.parametrize("field", ["fileCount", "totalSize"])
def test_request_cannot_put_markup_on_the_page(pair, field):
    sender, receiver = pair
    request = {
        "type": "files_request",
        "transferId": "crafted",
        "files": [{"name": "a", "size": 1, "relativePath": "a"}],
        "fileCount": 1,
        "totalSize": 1,
        field: '<img src=x onerror="window.injected = true">',
    }

    sender.evaluate("request => dataChannel.send(JSON.stringify(request))", request)
    receiver.wait_for_timeout(1000)

    assert receiver.evaluate("window.injected") is None
    expect(receiver.locator(".transfer-summary-card")).to_have_count(0)


def test_long_file_list_is_shortened(pair, make_file):
    sender, receiver = pair
    files = [make_file(f"{number}.txt", 100) for number in range(25)]

    queue_files(sender, *files)
    expect(receiver.locator(".modal-overlay.modal-visible")).to_contain_text(
        "...and 5 more files"
    )
    answer(receiver, "Accept")

    expect_queue(sender, "Completed")
    expect_received(receiver, *files)
    assert history(sender)[0]["files"] == history(receiver)[0]["files"] == 25


def test_files_are_sent_in_the_largest_allowed_pieces(pair):
    sender, _ = pair

    assert sender.evaluate("getChunkSize()") == 256 * 1024


def test_avatar_reaches_other_devices(open_device):
    a, b = open_device("Alpha"), open_device("Beta")

    a.click("#openSettings")
    a.get_by_role("button", name="fox", exact=True).click()
    a.get_by_role("button", name="pink", exact=True).click()

    for icon in (a.locator("#ownAvatar > div"), b.locator(".device-card .device-icon")):
        expect(icon).to_have_text("🦊")
        expect(icon).to_have_class("device-icon avatar-pink")

    a.reload()
    expect(a.locator("#ownAvatar > div")).to_have_text("🦊")

    a.click("#openSettings")
    a.get_by_role("button", name="Automatic", exact=True).click()
    expect(b.locator(".device-card .device-icon")).not_to_have_text("🦊")


@pytest.mark.parametrize("avatar", ["<img src=x>", "constructor-blue", "fox-x y", "fox"])
def test_unknown_avatar_is_ignored(open_device, avatar):
    a, b = open_device("Alpha"), open_device("Beta")
    normal = b.locator(".device-card .device-icon").get_attribute("class")

    a.evaluate("avatar => { deviceAvatar = avatar; goOnline(); }", avatar)

    a.evaluate("deviceName = 'x'; deviceNameInput.value = 'Alpha 2'; goOnline();")
    expect(b.locator(".device-name")).to_have_text("Alpha 2")
    expect(b.locator(".device-card .device-icon")).to_have_attribute("class", normal)
    expect(b.locator(".device-card img")).to_have_count(0)


def test_transfers_are_counted_on_both_devices(pair, make_file):
    sender, receiver = pair
    send(sender, receiver, make_file("a.bin", 3 * MB), make_file("b.bin", MB))
    expect_queue(sender, "Completed")

    for page, direction, other in (
        (sender, "send", "Beta"),
        (receiver, "receive", "Alpha"),
    ):
        [transfer] = history(page)
        assert transfer["direction"] == direction
        assert transfer["device"] == other
        assert transfer["bytes"] == 4 * MB
        assert transfer["files"] == 2
        assert transfer["state"] == "Completed"
        assert transfer["ms"] > 0

    sender.click("#openAnalytics")
    tiles = sender.locator(".analytics-tile dd")
    expect(tiles.nth(0)).to_have_text("4.00 MiB")
    expect(tiles.nth(2)).to_have_text("1 of 1")
    expect(sender.locator(".chart-bar.chart-sent")).to_have_count(1)
    expect(sender.locator(".chart-bar.chart-received")).to_have_count(0)
    sender.locator(".chart-day").last.hover()
    expect(sender.locator(".chart-detail")).to_contain_text("4.00 MiB sent, ")
    expect(sender.locator(".analytics-table")).to_contain_text("To Beta")

    sender.once("dialog", lambda dialog: dialog.accept())
    sender.click("#clearAnalytics")
    expect(sender.locator("#analyticsContent")).to_contain_text("No transfers yet")
    assert history(sender) == []


def test_rejected_transfers_are_not_counted(pair, make_file):
    sender, receiver = pair
    queue_files(sender, make_file("a.bin", 1000))
    answer(receiver, "Reject")
    expect_queue(sender, "Rejected")

    assert history(sender) == history(receiver) == []


# What a device has counted so far, read in one step.
TIMING = """name => {
    const session = name === "send" ? sendSession : receiveSession;
    return {
        now: Date.now(), startedAt: session.startedAt, activeMs: session.activeMs,
        activeSince: session.activeSince, paused: session.paused
    };
}"""


def test_paused_time_does_not_lower_the_speed(pair, make_file):
    sender, receiver = pair
    devices = [(sender, "send"), (receiver, "receive")]

    def timing():
        return [page.evaluate(TIMING, name) for page, name in devices]

    sender.evaluate(STALL_LINK)
    send(sender, receiver, make_file("a.bin", 30 * MB))
    sender.wait_for_function("window.stalled")

    sender.locator(".transfer-pause-btn").first.click()
    sender_paused = timing()[0]
    # The receiver has not heard of the pause, so it is still counting.
    assert sender_paused["paused"] and sender_paused["activeSince"] is None
    assert timing()[1]["paused"] is False

    sender.evaluate("release()")
    receiver.wait_for_function("receiveSession.paused")
    paused = timing()
    sender.wait_for_timeout(3000)
    later = timing()

    for before, after in zip(paused, later):
        assert before["paused"] and before["activeSince"] is None
        assert after["paused"] and after["activeMs"] == before["activeMs"]
    assert later[0]["activeMs"] == sender_paused["activeMs"]

    resumed = timing()
    sender.locator(".transfer-pause-btn").first.click()
    expect_queue(sender, "Completed")
    receiver.wait_for_function("localStorage.landrop_transfer_history")

    # Each device counts what it had before the pause, plus at most the time
    # since the resume. Nothing from the pause between them.
    for (page, name), frozen, resume in zip(devices, later, resumed):
        ended = page.evaluate("Date.now()")
        [transfer] = history(page)
        counted_after = transfer["ms"] - frozen["activeMs"]
        assert 0 <= counted_after <= ended - resume["now"], (name, transfer["ms"], frozen, resume, ended)


def test_cancelled_transfer_counts_only_what_moved(pair, make_file):
    sender, receiver = pair
    send(sender, receiver, make_file("a.bin", 80 * MB))
    wait_until_moving(sender)
    sender.evaluate("cancelTransfer(sendSession)")
    expect_queue(sender, "Cancelled")
    receiver.wait_for_function("localStorage.landrop_transfer_history")

    for page in (sender, receiver):
        [transfer] = history(page)
        assert transfer["state"] == "Cancelled"
        assert transfer["bytes"] < 80 * MB


def test_device_names_in_the_history_are_shown_as_text(open_device):
    page = open_device("Alpha")
    page.evaluate("""() => localStorage.setItem("landrop_transfer_history", JSON.stringify([{
        at: Date.now(), direction: "receive", device: "<img src=x>",
        files: 1, bytes: 10, ms: 5, state: "Completed"
    }]))""")

    page.click("#openAnalytics")

    expect(page.locator(".analytics-table")).to_contain_text("From <img src=x>")
    expect(page.locator(".analytics-table img")).to_have_count(0)


HOLD_MESSAGES = """() => {
    const send = dataChannel.send.bind(dataChannel);
    const held = [];
    dataChannel.send = data => held.push(data);
    window.release = () => { dataChannel.send = send; held.forEach(send); };
}"""


def test_crossing_pause_and_resume_leave_both_devices_agreeing(pair, make_file):
    sender, receiver = pair
    path = make_file("crossed.bin", 30_000_000)
    send(sender, receiver, path)
    wait_until_moving(receiver)

    # Neither device hears the other until both have pressed their buttons.
    for page in pair:
        page.evaluate(HOLD_MESSAGES)
    sender.evaluate("togglePause(sendSession); togglePause(sendSession)")
    receiver.evaluate("togglePause(receiveSession)")
    for page in pair:
        page.evaluate("release()")

    expect_queue(sender, "Completed")
    expect_received(receiver, path)


def test_zip_holds_every_file_unchanged(pair, make_file, tmp_path):
    sender, receiver = pair
    folder = tmp_path / "Trip"
    (folder / "day one").mkdir(parents=True)
    contents = {
        "Trip/day one/photo.bin": os.urandom(9 * MB),
        "Trip/day one/empty.txt": b"",
        "Trip/caf\u00e9 \u65e5\u672c.txt": b"hello",
    }
    for name, data in contents.items():
        (tmp_path / name).write_bytes(data)

    sender.check("#zipModeInput")
    sender.set_input_files("#folderInput", str(folder))
    sender.click("text=Send Selected")
    answer(receiver, "Accept")
    expect_queue(sender, "Completed")

    # The browser can report a download a moment after the page saved it.
    deadline = time.time() + 20
    while not receiver.downloads and time.time() < deadline:
        receiver.wait_for_timeout(50)

    [download] = receiver.downloads
    with zipfile.ZipFile(download.path()) as archive:
        assert archive.testzip() is None
        assert {name: archive.read(name) for name in archive.namelist()} == contents


def test_zip_keeps_files_that_share_a_name(open_device):
    page = open_device("Alpha")

    size, expected, names = page.evaluate("""async () => {
        const files = [new File(["one"], "a.txt"), new File(["two"], "a.txt")];
        const blob = await createZip(files, () => {});
        return [blob.size, getZipSize(files),
                getZipEntries(files).map(entry => new TextDecoder().decode(entry.name))];
    }""")

    assert size == expected
    assert names == ["a.txt", "a (2).txt"]


# Skips the sender's own check, as a changed page could.
NO_SENDER_CHECK = "() => { leaveOutLargeFiles = async files => files; }"


def test_receiver_refuses_a_file_over_the_limit(pair, make_large_file):
    sender, receiver = pair
    sender.evaluate(NO_SENDER_CHECK)

    queue_files(sender, make_large_file("movie.mkv", 1.5 * GB + 1))

    expect_queue(sender, "Rejected")
    expect(receiver.locator("#status")).to_contain_text("Refused a file over 1.5 GiB")
    expect(receiver.locator(".modal-overlay.modal-visible")).to_have_count(0)


def test_receiver_checks_files_that_the_request_did_not_list(
    pair, make_file, make_large_file
):
    sender, receiver = pair
    sender.evaluate(NO_SENDER_CHECK)
    files = [make_file(f"{number}.txt", 100) for number in range(20)]

    queue_files(sender, *files, make_large_file("movie.mkv", 1.5 * GB + 1))
    answer(receiver, "Accept")

    expect_queue(sender, "Failed")
    expect(receiver.locator("#status")).to_contain_text("Refused a file over 1.5 GiB")
    assert "movie.mkv" not in [d.suggested_filename for d in receiver.downloads]


def test_receiver_refuses_more_data_than_was_announced(pair, make_file):
    sender, receiver = pair
    # Announces a smaller size than the file that follows.
    sender.evaluate("""() => {
        const send = dataChannel.send.bind(dataChannel);
        dataChannel.send = data => {
            if (typeof data === "string" && data.includes('"metadata"')) {
                data = JSON.stringify({ ...JSON.parse(data), size: 1000 });
            }
            send(data);
        };
    }""")

    send(sender, receiver, make_file("a.bin", 3 * MB))

    expect_queue(sender, "Failed")
    assert receiver.downloads == []


# The receiver's save of the file waits until the test allows it.
HOLD_SAVE = """() => {
    const allowed = new Promise(resolve => { window.allowSave = resolve; });
    window.streamSaver.createWriteStream = () => new WritableStream({
        close() { window.saving = true; return allowed; }
    });
}"""


def test_cancel_that_is_too_late_shows_completed_on_both(open_device, make_file):
    sender = open_device("Alpha")
    receiver = open_device("Beta", stream_saver=True)
    connect(sender, receiver)
    receiver.evaluate(HOLD_SAVE)
    send(sender, receiver, make_file("a.bin", MB))
    receiver.wait_for_function("window.saving")

    sender.locator(".transfer-cancel-btn").first.click()
    expect(sender.locator("#status")).to_contain_text("Cancelling")
    expect(receiver.locator(".transfer-cancel-btn")).to_have_count(0)
    receiver.evaluate("allowSave()")

    expect_queue(sender, "Completed")
    expect(sender.locator("#status")).to_contain_text("Too late to cancel")
    receiver.wait_for_function("receiveSession.ended")
    for page in (sender, receiver):
        assert [t["state"] for t in history(page)] == ["Completed"]


@pytest.mark.parametrize("who", ["sender", "receiver"])
def test_cancel_before_saving_shows_cancelled_on_both(open_device, make_file, who):
    sender = open_device("Alpha")
    receiver = open_device("Beta", stream_saver=True)
    connect(sender, receiver)
    receiver.evaluate("() => { window.holdWrites = new Promise(r => { window.allow = r; }); }")
    send(sender, receiver, make_file("a.bin", MB))
    sender.wait_for_function("sendSession.allSent")

    page = sender if who == "sender" else receiver
    page.locator(".transfer-cancel-btn").first.click()
    expect_queue(sender, "Cancelled")
    receiver.evaluate("allow()")

    receiver.wait_for_function("receiveSession.ended")
    for page in (sender, receiver):
        assert [t["state"] for t in history(page)] == ["Cancelled"]
    assert receiver.evaluate("window.closedStreams") == 0


# A download that never starts, as when the browser blocks StreamSaver's helper.
STUCK_STREAM = """() => {
    window.streamsOpened = 0;
    window.streamSaver.createWriteStream = () => {
        window.streamsOpened += 1;
        return new WritableStream({ write: () => new Promise(() => {}) });
    };
}"""


def test_a_download_that_never_starts_falls_back_to_memory(open_device, make_file):
    sender = open_device("Alpha")
    receiver = open_device("Beta", stream_saver=True)
    receiver.add_init_script("window.TEST_STREAM_START_MS = 500")
    receiver.reload()
    expect(receiver.locator("#status")).to_contain_text("Online")
    connect(sender, receiver)
    receiver.evaluate(STUCK_STREAM)
    files = [make_file("a.bin", 2 * MB), make_file("b.bin", MB)]

    send(sender, receiver, *files)

    expect_queue(sender, "Completed")
    expect_received(receiver, *files)
    # The second file doesn't try again.
    assert receiver.evaluate("window.streamsOpened") == 1


def test_small_files_do_not_depend_on_stream_saver(open_device, make_file):
    sender = open_device("Alpha")
    # The real StreamSaver, with nothing changed about when it is used.
    receiver = open_device("Beta", stream_saver="real")
    connect(sender, receiver)
    receiver.evaluate(STUCK_STREAM)
    photo = make_file("photo.jpg", 3 * MB)

    send(sender, receiver, photo)

    expect_queue(sender, "Completed")
    expect_received(receiver, photo)
    assert receiver.evaluate("window.streamsOpened") == 0
