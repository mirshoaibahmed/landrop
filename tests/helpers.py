"""Steps shared by the browser tests."""

import time
from pathlib import Path

from playwright.sync_api import expect

WAIT = 20_000


def answer(page, button):
    modal = page.locator(".modal-overlay.modal-visible")
    modal.get_by_role("button", name=button, exact=True).click()
    expect(modal).to_have_count(0)


def connect(sender, receiver, name="Beta"):
    device = sender.locator(".device-card", has_text=name)
    device.locator(".connect-btn").click()
    answer(receiver, "Accept")
    answer(receiver, "Not now")
    for page in (sender, receiver):
        page.wait_for_function("dataChannel?.readyState === 'open'")


def queue_files(page, *paths):
    page.set_input_files("#fileInput", [str(path) for path in paths])
    page.click("text=Send Selected")


def send(sender, receiver, *paths):
    queue_files(sender, *paths)
    answer(receiver, "Accept")


def expect_queue(page, *states):
    expect(page.locator(".queue-state")).to_have_text(list(states), timeout=WAIT)


def expect_received(page, *paths):
    deadline = time.time() + WAIT / 1000
    while len(page.downloads) < len(paths) and time.time() < deadline:
        page.wait_for_timeout(50)

    received = {
        download.suggested_filename: Path(download.path()).read_bytes()
        for download in page.downloads
    }
    assert received == {path.name: path.read_bytes() for path in paths}


def wait_until_moving(page):
    page.wait_for_function(
        "parseFloat(document.querySelector('.transfer-card .percent')?.innerText) > 0"
    )
