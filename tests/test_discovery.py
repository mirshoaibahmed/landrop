"""Server tests: devices only find and reach devices on their own network.

Run:  python -m pytest tests/test_discovery.py
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app as landrop


@pytest.fixture(autouse=True)
def railway(monkeypatch):
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_NAME", "test")
    landrop.online_devices.clear()


def join(name, address=None):
    headers = {"X-Real-IP": address} if address else {}
    client = landrop.socketio.test_client(landrop.app, headers=headers)
    client.emit("go-online", {"deviceKey": f"key-{name}", "deviceName": name})
    return client


def events(client, name):
    return [e["args"][0] for e in client.get_received() if e["name"] == name]


def visible(client):
    return {d["deviceName"] for d in events(client, "devices-updated")[-1]}


def device_id(name):
    return next(
        d["deviceId"]
        for d in landrop.online_devices.values()
        if d["deviceName"] == name
    )


def request_connect(client, target, **extra):
    return client.emit(
        "request-connect",
        {"targetDeviceId": device_id(target), **extra},
        callback=True,
    )


@pytest.mark.parametrize(
    "first, second, together",
    [
        ("203.0.113.5", "203.0.113.5", True),
        ("203.0.113.5", "203.0.113.6", False),
        ("2001:db8:1:1::a", "2001:db8:1:1::b", True),
        ("2001:db8:1:1::a", "2001:db8:1:2::a", False),
        ("::ffff:203.0.113.5", "203.0.113.5", True),
        (None, None, False),
        ("nonsense", "nonsense", False),
    ],
)
def test_who_sees_whom(first, second, together):
    a, b = join("a", first), join("b", second)
    everyone = {"a", "b"}

    assert visible(a) == (everyone if together else {"a"})
    assert visible(b) == (everyone if together else {"b"})


@pytest.mark.parametrize("address", ["127.0.0.1", "192.168.1.20", "10.0.0.7"])
def test_local_server_groups_everyone_and_ignores_the_header(monkeypatch, address):
    monkeypatch.delenv("RAILWAY_ENVIRONMENT_NAME")

    with landrop.app.test_request_context(
        environ_base={"REMOTE_ADDR": address},
        headers={"X-Real-IP": "203.0.113.5"},
    ):
        assert landrop.get_network() == "local"


def test_connect_requests_stay_on_the_network():
    a, b = join("a", "203.0.113.5"), join("b", "203.0.113.5")
    stranger = join("stranger", "198.51.100.9")

    assert request_connect(stranger, "b") == {"delivered": False}
    assert events(b, "incoming-connect") == []

    assert request_connect(a, "b") == {"delivered": True}
    [incoming] = events(b, "incoming-connect")
    accept = {"requesterSocketId": incoming["socketId"], "roomId": "r1"}

    stranger.emit("accept-connect", accept)
    assert events(a, "connect-accepted") == []

    b.emit("accept-connect", accept)
    assert events(a, "connect-accepted") == [
        {"deviceId": device_id("b"), "roomId": "r1"}
    ]


def test_a_device_cannot_pose_as_another():
    _, b = join("a", "203.0.113.5"), join("b", "203.0.113.5")
    impostor = join("impostor", "203.0.113.5")
    real_id = device_id("a")

    # Claiming the public ID of "a", in every place a page could try.
    impostor.emit("go-online", {"deviceId": real_id, "deviceKey": real_id})
    impostor.emit(
        "request-connect",
        {
            "targetDeviceId": device_id("b"),
            "senderDevice": {"deviceId": real_id},
            "deviceId": real_id,
            "trusted": True,
        },
    )

    [incoming] = events(b, "incoming-connect")
    assert incoming["deviceId"] != real_id
    assert landrop.online_devices[real_id]["deviceName"] == "a"


def test_device_id_is_stable_across_visits():
    a = join("a", "203.0.113.5")
    first = device_id("a")
    a.disconnect()
    join("a", "203.0.113.5")

    assert device_id("a") == first


def test_pages_cannot_listen_in_on_another_network():
    a = join("a", "203.0.113.5")
    stranger = join("stranger", "198.51.100.9")
    stranger.emit("join-transfer-room", {"roomId": "network:203.0.113.5"})
    stranger.get_received()

    join("b", "203.0.113.5")

    assert visible(a) == {"a", "b"}
    assert events(stranger, "devices-updated") == []


def test_only_devices_in_a_transfer_room_can_signal():
    a, b = join("a", "203.0.113.5"), join("b", "203.0.113.5")
    outsider = join("c", "203.0.113.5")
    message = {"roomId": "r1", "signal": {"type": "offer"}}

    for device in (a, b):
        device.emit("join-transfer-room", {"roomId": "r1"})

    outsider.emit("signal", message)
    assert events(b, "signal") == []

    a.emit("signal", message)
    assert events(b, "signal") == [message]


def test_leaving_updates_the_network():
    a, b = join("a", "203.0.113.5"), join("b", "203.0.113.5")
    b.disconnect()

    assert visible(a) == {"a"}


@pytest.mark.parametrize(
    "origin, status",
    [("https://landrop.example", 200), ("https://evil.example", 400)],
)
def test_other_websites_cannot_connect(origin, status):
    response = landrop.app.test_client().get(
        "/socket.io/?EIO=4&transport=polling",
        headers={
            "Host": "landrop.example",
            "Origin": origin,
            "X-Forwarded-Proto": "https",
        },
    )

    assert response.status_code == status


@pytest.mark.parametrize(
    "first, second, together",
    [
        ("203.0.113.5", "203.0.113.5", True),
        ("203.0.113.5", "203.0.113.6", False),
        (None, None, False),
    ],
)
def test_render_uses_the_address_from_its_proxy(monkeypatch, first, second, together):
    monkeypatch.delenv("RAILWAY_ENVIRONMENT_NAME")
    monkeypatch.setenv("RENDER", "true")
    clients = []

    for name, address in (("a", first), ("b", second)):
        # A visitor can write X-Real-IP or X-Forwarded-For, so they don't count.
        headers = {"X-Real-IP": "198.51.100.1", "X-Forwarded-For": "198.51.100.1"}

        if address:
            headers["CF-Connecting-IP"] = address

        client = landrop.socketio.test_client(landrop.app, headers=headers)
        client.emit("go-online", {"deviceKey": f"key-{name}", "deviceName": name})
        clients.append(client)

    assert visible(clients[0]) == ({"a", "b"} if together else {"a"})
