import hashlib
import ipaddress
import os
import uuid
from urllib.parse import urlsplit

from flask import Flask, render_template, request
from flask_socketio import SocketIO, emit, join_room, rooms


app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "landrop")


def is_own_page(origin, environ):
    """Keeps other websites from using a visitor's browser to list devices."""
    hosts = (environ.get("HTTP_HOST"), environ.get("HTTP_X_FORWARDED_HOST"))

    return bool(origin) and urlsplit(origin).netloc in hosts


socketio = SocketIO(
    app,
    cors_allowed_origins=is_own_page,
    async_mode="threading"
)

online_devices = {}


def is_behind_railway():
    return "RAILWAY_ENVIRONMENT_NAME" in os.environ


def is_behind_render():
    return "RENDER" in os.environ


def get_client_address():
    """The visitor's public address, as seen by the host's proxy.

    Each header is one that the host's proxy sets itself, so a visitor can't
    fake it. Anywhere else such headers are ignored.
    """
    if is_behind_railway():
        return request.headers.get("X-Real-IP", "")

    # Render's traffic comes through Cloudflare, which sets this header.
    if is_behind_render():
        return request.headers.get("CF-Connecting-IP", "")

    return request.remote_addr or ""


def get_network():
    """Names the network a device is on. Devices only see their own network.

    Devices behind the same router reach a hosted server from one public
    address.
    """
    address = get_client_address()

    try:
        ip = ipaddress.ip_address(address.strip())
    except ValueError:
        # Unknown network: show this device to nobody rather than everybody.
        return "unknown:" + request.sid

    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped

    if not (is_behind_railway() or is_behind_render()) and (ip.is_private or ip.is_loopback):
        return "local"

    if ip.version == 6:
        # Each device has its own IPv6 address, but a home shares the first half.
        return str(ipaddress.ip_network((ip, 64), strict=False))

    return str(ip)


def find_device(network, **match):
    for device in online_devices.values():
        if device["network"] == network and all(
            device[key] == value for key, value in match.items()
        ):
            return device

    return None


def transfer_room(room_id):
    # The prefix stops a page from joining a network's room by its name.
    return f"transfer:{room_id}"


@app.route("/")
def home():
    return render_template("index.html")


@app.after_request
def forbid_framing(response):
    """Stops other websites from hiding this page and tricking people to click."""
    response.headers["X-Frame-Options"] = "SAMEORIGIN"

    return response


@socketio.on("go-online")
def go_online(data):
    # The key stays between the device and the server. Others only see the ID made
    # from it, so they can't pose as a device that someone trusts.
    device_key = str(data.get("deviceKey") or uuid.uuid4())
    device_id = hashlib.sha256(device_key.encode()).hexdigest()[:32]
    device_name = str(data.get("deviceName") or "Unknown Device")[:60]
    avatar = str(data.get("avatar") or "")[:32]
    network = get_network()

    online_devices[device_id] = {
        "deviceId": device_id,
        "deviceName": device_name,
        "avatar": avatar,
        "socketId": request.sid,
        "network": network
    }

    join_room(f"network:{network}")
    emit("device-id", {"deviceId": device_id})
    broadcast_devices(network)


@socketio.on("request-connect")
def request_connect(data):
    network = get_network()
    sender = find_device(network, socketId=request.sid)
    target = find_device(network, deviceId=data["targetDeviceId"])

    if not sender or not target:
        return {"delivered": False}

    emit(
        "incoming-connect",
        {
            "deviceId": sender["deviceId"],
            "deviceName": sender["deviceName"],
            "socketId": request.sid,
            "trusted": data.get("trusted") is True,
            "resume": data.get("resume") is True,
            "pairCode": str(data.get("pairCode") or "")[:64]
        },
        to=target["socketId"]
    )

    return {"delivered": True}


def answer_request(event, data, answer):
    """Sends an answer back to the device that asked to connect."""
    network = get_network()
    sender = find_device(network, socketId=request.sid)
    requester = find_device(network, socketId=data["requesterSocketId"])

    if not sender or not requester:
        return {"delivered": False}

    emit(
        event,
        {"deviceId": sender["deviceId"], **answer},
        to=requester["socketId"]
    )

    return {"delivered": True}


@socketio.on("accept-connect")
def accept_connect(data):
    return answer_request("connect-accepted", data, {"roomId": data["roomId"]})


@socketio.on("decline-connect")
def decline_connect(data):
    return answer_request("connect-declined", data, {"busy": data.get("busy") is True})


@socketio.on("join-transfer-room")
def join_transfer_room(data):
    join_room(transfer_room(data["roomId"]))
    return {"joined": True}


@socketio.on("signal")
def signal(data):
    room = transfer_room(data["roomId"])

    if room not in rooms():
        return

    emit(
        "signal",
        {"roomId": data["roomId"], "signal": data["signal"]},
        to=room,
        include_self=False
    )


@socketio.on("disconnect")
def disconnect():
    for device_id, device in list(online_devices.items()):
        if device["socketId"] == request.sid:
            del online_devices[device_id]
            broadcast_devices(device["network"])
            break


def broadcast_devices(network):
    devices = [
        {
            "deviceId": d["deviceId"],
            "deviceName": d["deviceName"],
            "avatar": d["avatar"]
        }
        for d in list(online_devices.values())
        if d["network"] == network
    ]

    socketio.emit("devices-updated", devices, to=f"network:{network}")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))

    socketio.run(
        app,
        host="0.0.0.0",
        port=port,
        debug=False,
        allow_unsafe_werkzeug=True
    )