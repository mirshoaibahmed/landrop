# LANDrop

Fast, private peer-to-peer file transfer across devices on the same network.

LANDrop is a side project built to explore modern browser-based file transfer using WebRTC, with a focus on speed, privacy, reliability, and a clean user experience. It allows devices on the same network to discover each other and transfer files directly without uploading data to the cloud.

> No cloud. No accounts. No limits.

---

## Features

### Device Discovery

* Automatic device detection on the same network
* Quick Connect support
* Trusted Devices for faster connections
* QR code pairing for phones

### File Transfer

* Single file transfer
* Multi-file transfer
* Folder transfer
* ZIP mode for preserving folder structure
* Drag & drop support

### Reliability

* Chunk-level SHA-256 verification
* Whole-file verification, built from the chunk hashes
* Large file streaming support
* Transfer queue management
* Pause and resume transfers
* Active transfer cancellation
* Automatic reconnect that continues an interrupted transfer

### User Experience

* Modern responsive interface
* Mobile-friendly design
* Installable as an app
* Settings for the device name and trusted devices
* Transfer progress tracking
* Real-time transfer speed monitoring
* Premium connection and transfer dialogs

### Privacy

* Peer-to-peer transfers using WebRTC
* No cloud storage
* No account required
* Files only travel over the local network
* All libraries are served by LANDrop itself

---

## Tech Stack

### Frontend

* HTML5
* CSS3
* JavaScript (ES6+)

### Backend

* Python
* Flask
* Flask-SocketIO

### Transfer Layer

* WebRTC DataChannel
* Socket.IO Signaling

### Storage & Utilities

* JSZip
* StreamSaver.js
* qrcode-generator

---

## Project Status

LANDrop is currently under active development.

### Known Limits

* An interrupted transfer continues only while both pages stay open. A reloaded or closed page has to start again.
* LANDrop has been tested in Chromium. Safari, Firefox and phones still need testing.
* ZIP mode builds the archive in memory, so it is not suited to very large folders.

### Planned

* Device Avatars
* Enhanced Transfer Analytics

---

## Coming Soon

### LANDrop for Android

Native Android application currently planned.

### LANDrop for iOS

Native iPhone and iPad application currently planned.

### Official Website

A dedicated LANDrop website and documentation portal are coming soon.

---

## Why LANDrop?

Most file transfer solutions either:

* Require cloud uploads
* Require user accounts
* Limit transfer sizes
* Depend on external servers

LANDrop aims to provide a simple alternative:

* Direct device-to-device transfers
* Local-first architecture
* No account creation
* No unnecessary complexity

---

## Getting Started

### Clone the Repository

```bash
git clone https://github.com/mirshoaibahmed/landrop.git
cd landrop
```

### Create Virtual Environment

```bash
python -m venv venv
```

### Activate Environment

Windows:

```bash
venv\Scripts\activate
```

macOS / Linux:

```bash
source venv/bin/activate
```

### Install Dependencies

```bash
pip install -r requirements.txt
```

### Run LANDrop

```bash
python app.py
```

Open:

```text
http://localhost:8080
```

Set the `PORT` environment variable to use another port.

Browsers only allow verified transfers on a secure page. `localhost` counts as one, so you can try LANDrop with two browsers on one computer. To use it from other devices, open it from an `https://` address.

### Host LANDrop

LANDrop is set up for [Railway](https://railway.com), which provides the `https://` address. The server only helps devices find each other. Files go directly between them.

On Railway, devices see each other when they share a public IP address, which normally means the same Wi-Fi. Some mobile and shared networks give many customers one address, so strangers there may see each other's device names. They still have to be accepted before they can connect.

This check relies on Railway's `X-Real-IP` header. To host LANDrop elsewhere, change `get_network()` in `app.py` first, or everyone may see each other.

### Run the Tests

```bash
pip install -r requirements-dev.txt
python -m playwright install chromium
python -m pytest tests
```

---

## Screenshots

Screenshots and demos will be added soon.

---

## Contributing

Contributions, ideas, bug reports, and feature suggestions are welcome.

If you find an issue or have an improvement idea, please open an issue or submit a pull request.

---

## License

Licensed under the Apache License 2.0.

See the LICENSE file for details.

---

## Author

**Mir Shoaib Ahmed**

Software Engineer & Technology Enthusiast

GitHub: https://github.com/mirshoaibahmed

---

### Disclaimer

LANDrop is currently a personal side project and is under active development. Features, APIs, and behavior may change as the project evolves.
