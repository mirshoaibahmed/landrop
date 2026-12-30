"""Starts the server and opens browser pages for the tests."""

import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest
from playwright.sync_api import expect, sync_playwright

from helpers import connect

ROOT = Path(__file__).resolve().parent.parent

# Stands in for StreamSaver so that tests can hold back its writes.
FAKE_STREAM_SAVER = """
window.written = 0;
window.closedStreams = 0;
window.holdWrites = null;
// The test files are small, and held writes must not count as a failure.
window.LANDROP_STREAM_MIN_BYTES = 0;
window.LANDROP_STREAM_START_MS = window.TEST_STREAM_START_MS ?? 60000;
window.streamSaver = {
    createWriteStream: () => new WritableStream({
        async write(chunk) {
            if (window.holdWrites) await window.holdWrites;
            window.written += chunk.byteLength;
        },
        close() { window.closedStreams += 1; }
    })
};
"""

# Two pages on one computer are faster than Wi-Fi. Reading each piece a little
# later gives the tests time to act during a transfer.
WIFI_SPEED = """
const readBlob = Blob.prototype.arrayBuffer;
Blob.prototype.arrayBuffer = async function () {
    await new Promise(resolve => setTimeout(resolve, 20));
    return readBlob.call(this);
};
"""


@pytest.fixture(scope="session")
def browser():
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("LANDROP_TEST_BROWSER") or None
        )
        yield browser
        browser.close()


@pytest.fixture
def server():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    process = subprocess.Popen(
        [sys.executable, "app.py"],
        cwd=ROOT,
        env={**os.environ, "PORT": str(port)},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    url = f"http://localhost:{port}"

    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(url)
                break
            except OSError:
                time.sleep(0.1)
        else:
            pytest.fail("The server did not start")

        yield url
    finally:
        process.terminate()
        process.wait()


@pytest.fixture
def open_device(browser, server):
    contexts = []

    def open_page(name, stream_saver=False):
        context = browser.new_context(accept_downloads=True)
        contexts.append(context)
        if stream_saver != "real":
            context.route(
                re.compile(r"StreamSaver"),
                lambda route: route.fulfill(
                    body=FAKE_STREAM_SAVER if stream_saver else "",
                    content_type="text/javascript",
                ),
            )
        context.add_init_script(WIFI_SPEED)
        context.add_init_script(
            f"localStorage.setItem('landrop_device_name', {json.dumps(name)})"
        )
        page = context.new_page()
        page.downloads = []
        page.on("download", page.downloads.append)
        page.goto(server)
        expect(page.locator("#status")).to_contain_text("Online")
        return page

    yield open_page

    for context in contexts:
        context.close()


@pytest.fixture
def pair(open_device):
    sender, receiver = open_device("Alpha"), open_device("Beta")
    connect(sender, receiver)
    return sender, receiver


@pytest.fixture
def make_file(tmp_path):
    def make(name, size):
        path = tmp_path / name
        path.write_bytes(os.urandom(size))
        return path

    return make
