
// settings.js connects, once everything that answers messages has loaded.
const socket = io({ autoConnect: false });

// In Safari, and without service workers, StreamSaver keeps the whole file in
// memory. LANDrop's own way of saving needs less there.
const streamSaverKeepsFiles =
    /constructor/i.test(window.HTMLElement) ||
    Boolean(window.safari || window.WebKitPoint) ||
    !("serviceWorker" in navigator);
const largeFileMode = Boolean(window.streamSaver) && !streamSaverKeepsFiles;

// Smaller files are held in memory and saved in one go, which works in every
// browser. Only larger ones are written to disk while they arrive.
const STREAM_MIN_BYTES = window.LANDROP_STREAM_MIN_BYTES ?? 256 * 1024 * 1024;
// How long the browser gets to start such a download.
const STREAM_START_MS = window.LANDROP_STREAM_START_MS ?? 10 * 1000;

// Set when a download didn't start, so that the next file doesn't wait again.
let streamingBroken = false;

if (largeFileMode) {
    streamSaver.mitm = "/static/vendor/streamsaver/mitm.html?version=2.0.0";
}

let deviceId = null;
let deviceKey = localStorage.getItem("landrop_device_key");
let deviceName = localStorage.getItem("landrop_device_name");
let recentSaves = [];
let deviceAvatar = localStorage.getItem("landrop_device_avatar") || "";
let connectedPeer = null;
let outgoingRequest = null;
let incomingRequest = null;
let onlineDevices = [];

// The code in the QR code this device is showing, and the one it scanned.
let shownPairCode = null;
let scannedPairing = null;
let roomId = null;

let peerConnection = null;
let dataChannel = null;

let summaryCard = null;

let transferQueue = [];
let isProcessingQueue = false;

// Sending and receiving each have their own session, so pausing, cancelling
// or failing one direction never touches the other.
let sendSession = null;
let receiveSession = null;
let receiveChain = Promise.resolve();
let reconnecting = null;
const cancelledTransferIds = new Set();

// Browsers hold parts of some files in memory, so larger files are left to the
// planned LANDrop app.
const MAX_FILE_BYTES = 1.5 * 1024 * 1024 * 1024;
const MAX_FILE_TEXT = "1.5 GiB";
// Without streaming, received data is moved out of the page's memory in blocks.
const BLOB_PART_BYTES = 16 * 1024 * 1024;

// Large pieces keep up with fast Wi-Fi. Each browser sets its own limit.
const MAX_CHUNK_BYTES = 256 * 1024;
const SAFE_CHUNK_BYTES = 64 * 1024;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const LOW_BUFFERED_BYTES = 256 * 1024;
const MAX_UNCONFIRMED_BYTES = 8 * 1024 * 1024;
const CONFIRM_EVERY_BYTES = 1024 * 1024;
const LISTED_FILES = 20;
const DOWNLOADS_PER_SECOND = 8;
const REQUEST_TIMEOUT_MS = 60 * 1000;
const RECONNECT_EVERY_MS = 3 * 1000;
const RECONNECT_ATTEMPT_MS = 10 * 1000;
const RECONNECT_GIVE_UP_MS = 2 * 60 * 1000;
const DISCONNECT_GRACE_MS = 5 * 1000;

let lastTransferStatusMessage = null;
let screenWakeLock = null;

const TAB_HIDDEN_TRANSFER_MESSAGE =
    "Transfer continues if browser keeps this tab active. Do not close the tab.";

const statusText = document.getElementById("status");
const deviceList = document.getElementById("deviceList");
const deviceNameInput = document.getElementById("deviceNameInput");
const progressText = document.getElementById("progressText");
const progressBar = document.getElementById("progressBar");
const speedText = document.getElementById("speedText");
const fileInput = document.getElementById("fileInput");
const folderInput = document.getElementById("folderInput");
const selectedFileCount = document.getElementById("selectedFileCount");
const transferContainer = document.getElementById("transferContainer");
const queueContainer = document.getElementById("queueContainer");
const dropZone = document.getElementById("dropZone");
const zipModeInput = document.getElementById("zipModeInput");

if (queueContainer) {
    queueContainer.addEventListener("click", (event) => {
        const cancelBtn = event.target.closest(".queue-cancel-btn");

        if (cancelBtn) {
            cancelQueueItem(cancelBtn.dataset.id);
            return;
        }

        if (event.target.closest(".queue-clear-btn")) {
            clearCompletedQueueItems();
        }
    });
}

function updateSelectedCount() {
    selectedFileCount.innerText =
        fileInput.files.length + folderInput.files.length;
}

fileInput.addEventListener("change", updateSelectedCount);
folderInput.addEventListener("change", updateSelectedCount);

dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.style.borderColor = "#8b5cf6";
    dropZone.style.background = "rgba(139,92,246,0.12)";
});

dropZone.addEventListener("dragleave", () => {
    dropZone.style.borderColor = "";
    dropZone.style.background = "";
});

dropZone.addEventListener("drop", (e) => {
    e.preventDefault();

    dropZone.style.borderColor = "";
    dropZone.style.background = "";

    const dataTransfer = new DataTransfer();

    for (let i = 0; i < e.dataTransfer.files.length; i++) {
        dataTransfer.items.add(e.dataTransfer.files[i]);
    }

    fileInput.files = dataTransfer.files;
    updateSelectedCount();
});

function getDefaultDeviceName() {
    const ua = navigator.userAgent;

    if (/iPhone/i.test(ua)) return "iPhone";
    if (/iPad/i.test(ua)) return "iPad";
    if (/Android/i.test(ua)) return "Android";
    if (/Mac/i.test(ua)) return "Mac";
    if (/Windows/i.test(ua)) return "Windows-PC";

    return "LANDrop Device";
}

function getDeviceClass(name) {
    const lower = name.toLowerCase();

    if (lower.includes("iphone")) return "iphone";
    if (lower.includes("android")) return "android";
    if (lower.includes("windows")) return "windows";
    if (lower.includes("mac")) return "mac";

    return "windows";
}

function getDeviceIcon(name) {
    const lower = name.toLowerCase();

    if (lower.includes("iphone")) return "📱";
    if (lower.includes("android")) return "🤖";
    if (lower.includes("mac")) return "💻";
    if (lower.includes("windows")) return "🖥️";

    return "📡";
}

// An avatar is saved as "fox-blue". Other devices send theirs, so anything that
// isn't in these lists is ignored.
const AVATAR_ICONS = {
    fox: "🦊", cat: "🐱", dog: "🐶", panda: "🐼", penguin: "🐧", owl: "🦉",
    frog: "🐸", octopus: "🐙", rocket: "🚀", star: "⭐", leaf: "🍀", game: "🎮"
};
const AVATAR_COLORS = ["blue", "purple", "green", "teal", "orange", "pink"];

function parseAvatar(avatar) {
    const [icon, color] = String(avatar).split("-");
    const known =
        Object.hasOwn(AVATAR_ICONS, icon) && AVATAR_COLORS.includes(color);

    return known ? { icon, color } : null;
}

function createAvatar(avatar, name) {
    const element = document.createElement("div");
    const chosen = parseAvatar(avatar);

    element.className =
        "device-icon " +
        (chosen ? `avatar-${chosen.color}` : getDeviceClass(name));
    element.textContent =
        chosen ? AVATAR_ICONS[chosen.icon] : getDeviceIcon(name);

    return element;
}

function showOwnAvatar() {
    document
        .getElementById("ownAvatar")
        .replaceChildren(createAvatar(deviceAvatar, deviceName));
}

if (!deviceName) {
    deviceName = getDefaultDeviceName();
    localStorage.setItem("landrop_device_name", deviceName);
}

deviceNameInput.value = deviceName;

if (!deviceKey) {
    deviceKey = randomId();
    localStorage.setItem("landrop_device_key", deviceKey);
}

const rtcConfig = {
    iceServers: []
};

function randomId() {
    return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

// Names of files and devices come from other people. They must be escaped
// before they go into HTML, or a name could run code in this page.
function escapeHtml(text) {
    const element = document.createElement("div");

    element.textContent = text;

    return element.innerHTML;
}

function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + " KiB";
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + " MiB";
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GiB";
}

function getTrustedDevices() {
    try {
        const saved = JSON.parse(
            localStorage.getItem("landrop_trusted_devices")
        );

        // Earlier versions saved only the ID.
        return saved.map(device =>
            typeof device === "string" ? { id: device, name: null } : device
        );
    } catch {
        return [];
    }
}

function saveTrustedDevices(devices) {
    localStorage.setItem("landrop_trusted_devices", JSON.stringify(devices));
    renderDevices();
}

function isTrustedDevice(deviceId) {
    return getTrustedDevices().some(device => device.id === deviceId);
}

function trustDevice(deviceId, name) {
    untrustDevice(deviceId);
    saveTrustedDevices([...getTrustedDevices(), { id: deviceId, name }]);
}

function untrustDevice(deviceId) {
    saveTrustedDevices(
        getTrustedDevices().filter(device => device.id !== deviceId)
    );
}

function showModal({
    title,
    message,
    details = null,
    confirmText = "Confirm",
    cancelText = "Cancel",
    signal = null
}) {
    // An open panel would cover the question.
    document.querySelectorAll("dialog[open]").forEach(panel => panel.close());

    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "modal-overlay";

        const card = document.createElement("div");
        card.className = "modal-card";
        card.setAttribute("role", "dialog");
        card.setAttribute("aria-modal", "true");
        card.setAttribute("aria-labelledby", "landrop-modal-title");

        const titleEl = document.createElement("h2");
        titleEl.className = "modal-title";
        titleEl.id = "landrop-modal-title";
        titleEl.textContent = title;

        const messageEl = document.createElement("p");
        messageEl.className = "modal-message";
        messageEl.textContent = message;

        card.appendChild(titleEl);
        card.appendChild(messageEl);

        if (details) {
            const detailsEl = document.createElement("pre");
            detailsEl.className = "modal-details";
            detailsEl.textContent = details;
            card.appendChild(detailsEl);
        }

        const actions = document.createElement("div");
        actions.className = "modal-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "modal-secondary";
        cancelBtn.textContent = cancelText;

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "modal-primary";
        confirmBtn.textContent = confirmText;

        // Without a second choice, only the main button is shown.
        if (cancelText) {
            actions.appendChild(cancelBtn);
        }

        actions.appendChild(confirmBtn);
        card.appendChild(actions);
        overlay.appendChild(card);

        let settled = false;

        const finish = (result) => {
            if (settled) return;

            settled = true;
            document.removeEventListener("keydown", onKeyDown);
            overlay.classList.remove("modal-visible");

            const removeOverlay = () => {
                overlay.remove();
            };

            overlay.addEventListener("transitionend", removeOverlay, { once: true });
            setTimeout(removeOverlay, 350);
            resolve(result);
        };

        const onKeyDown = (event) => {
            if (event.key === "Escape") {
                finish(false);
            }
        };

        if (signal) {
            signal.addEventListener("abort", () => finish(false), { once: true });
        }

        confirmBtn.addEventListener("click", () => finish(true));
        cancelBtn.addEventListener("click", () => finish(false));

        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) {
                finish(false);
            }
        });

        document.body.appendChild(overlay);
        document.addEventListener("keydown", onKeyDown);

        requestAnimationFrame(() => {
            overlay.classList.add("modal-visible");
        });

        confirmBtn.focus();
    });
}

async function digestBytes(data) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

function toHex(bytes) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

// The whole-file check chains the chunk hashes together, so neither side has
// to load the full file into memory.
function extendFileDigest(fileDigest, chunkDigest) {
    const joined = new Uint8Array(64);

    joined.set(fileDigest);
    joined.set(chunkDigest, 32);

    return digestBytes(joined);
}

function updateProgress(percent, speedMbps) {
    progressBar.value = percent;
    progressText.innerText = percent.toFixed(2) + "%";
    speedText.innerText = speedMbps.toFixed(2) + " MiB/s";
}

function createTransferCard(fileName, direction) {
    const card = document.createElement("div");
    card.className = "transfer-card";

    card.innerHTML = `
        <h4>${direction}: ${escapeHtml(fileName)}</h4>
        <progress value="0" max="100"></progress>
        <p class="percent">0%</p>
        <p class="speed">0 MiB/s</p>
    `;

    transferContainer.appendChild(card);

    return card;
}

function createTransferSummary(session, folderName, fileCount, totalSize) {

    if (summaryCard) {
        summaryCard.remove();
    }

    summaryCard = document.createElement("div");

    summaryCard.className =
        "transfer-summary-card";

    summaryCard.innerHTML = `
        <h3>📁 ${escapeHtml(folderName)}</h3>

        <div class="summary-line"></div>

        <p>Files: ${fileCount}</p>

        <p>Total Size: ${formatBytes(totalSize)}</p>

        <progress
            id="summaryProgress"
            value="0"
            max="100">
        </progress>

        <div class="summary-stats">
            <span id="summaryPercent">
                0%
            </span>

            <span id="summarySpeed">
                0 MiB/s
            </span>
        </div>

        <div class="transfer-control-row">
            <button
                type="button"
                class="summary-pause-btn transfer-pause-btn">
                Pause
            </button>

            <button
                type="button"
                class="summary-cancel-btn transfer-cancel-btn">
                Cancel
            </button>
        </div>
    `;

    transferContainer.prepend(summaryCard);

    summaryCard
        .querySelector(".summary-cancel-btn")
        .addEventListener("click", () => cancelTransfer(session));
    summaryCard
        .querySelector(".summary-pause-btn")
        .addEventListener("click", () => togglePause(session));
}

function updateTransferCard(card, percent, speedMbps) {
    if (!card) return;

    card.querySelector("progress").value = percent;
    card.querySelector(".percent").innerText = percent.toFixed(2) + "%";
    card.querySelector(".speed").innerText = speedMbps.toFixed(2) + " MiB/s";
}

function setTransferCardSpeedText(card, text) {
    if (!card) return;

    card.querySelector(".speed").innerText = text;
}

function markTransferCardComplete(card, text = "Completed ✓") {
    if (!card) return;

    card.querySelector("progress").value = 100;
    card.querySelector(".percent").innerText = "100%";
    setTransferCardSpeedText(card, text);
    removeTransferControls(card);
}

function markTransferCardStopped(card, text) {
    if (!card) return;

    card.classList.remove("transfer-paused");
    card.classList.add("transfer-cancelled");
    setTransferCardSpeedText(card, text);
    removeTransferControls(card);
}

function removeTransferControls(card) {
    card
        .querySelectorAll(".transfer-pause-btn, .transfer-cancel-btn")
        .forEach(button => button.remove());
}

function createSession(direction, id) {
    return {
        direction,
        id,
        peerId: connectedPeer?.deviceId,
        peerName: connectedPeer?.deviceName,
        startedAt: null,
        activeSince: null,
        activeMs: 0,
        channel: dataChannel,
        online: true,
        paused: false,
        pauseVersion: 0,
        allSent: false,
        cancelRequested: false,
        committed: false,
        ended: null,
        waiters: [],
        openCards: new Set()
    };
}

// Counts the time a transfer was really moving, without pauses and breaks.
function setTransferActive(session, active) {
    if (!session.accepted) return;

    if (session.activeSince !== null) {
        session.activeMs += Date.now() - session.activeSince;
    }

    session.startedAt ??= Date.now();
    session.activeSince = active ? Date.now() : null;
}

function isSessionRunning(session) {
    return Boolean(session) && !session.ended;
}

function findRunningSession(transferId) {
    return [sendSession, receiveSession].find(session =>
        isSessionRunning(session) && session.id === transferId
    );
}

function wakeSession(session) {
    const waiters = session.waiters;

    session.waiters = [];
    waiters.forEach(resolve => resolve());
}

function assertSessionRunning(session) {
    if (session.ended) {
        throw new Error(session.ended.message);
    }
}

// Waits until the condition holds, and throws as soon as the session ends.
async function waitUntil(session, condition) {
    assertSessionRunning(session);

    while (!condition()) {
        await new Promise(resolve => session.waiters.push(resolve));
        assertSessionRunning(session);
    }
}

function sendControl(session, message) {
    if (session.channel.readyState !== "open") return;

    session.channel.send(JSON.stringify({
        ...message,
        transferId: session.id
    }));
}

function endSession(session, state, message) {
    if (!isSessionRunning(session)) return;

    setTransferActive(session, false);
    session.ended = { state, message };
    session.paused = false;

    if (state !== "Completed") {
        session.openCards.forEach(card => markTransferCardStopped(card, state));

        if (session.direction === "receive") {
            markSummaryStopped(state);
            session.prompt.abort();

            if (session.file) {
                discardReceivedFile(session.file);
            }
        }
    }

    session.openCards.clear();
    statusText.innerText = message;
    recordTransfer(session);
    wakeSession(session);

    if (!isActiveTransferRunning()) {
        releaseTransferSafety();
    }
}

function sendCancel(session) {
    sendControl(session, {
        type: "transfer_cancelled",
        reason: "user_cancelled"
    });
}

function cancelTransfer(session) {
    // A receiver that is saving the last file can't cancel any more.
    if (!isSessionRunning(session) || session.committed) return;
    if (session.cancelRequested) return;

    sendCancel(session);

    // Once everything is sent, the receiver may already have saved it. Only
    // its answer tells whether the transfer was cancelled or completed.
    if (session.allSent) {
        session.cancelRequested = true;
        session.openCards.forEach(removeTransferControls);
        setTransferStatus("Cancelling. Waiting for the other device...");
        return;
    }

    endSession(session, "Cancelled", "Transfer cancelled");
}

function handlePeerTransferCancelled(message) {
    const session = findRunningSession(message.transferId);

    if (!session) {
        // The request for this transfer may still be waiting in the queue.
        cancelledTransferIds.add(message.transferId);
        return;
    }

    // Too late to cancel: the files are being saved, and the result follows.
    if (session.committed) return;

    if (message.reason === "error") {
        endSession(session, "Failed", "Transfer failed on the other device");
        return;
    }

    // The sender may be waiting to hear that nothing was saved.
    if (session.direction === "receive") {
        sendCancel(session);
    }

    endSession(
        session,
        "Cancelled",
        session.cancelRequested ? "Transfer cancelled" : "Transfer cancelled by peer"
    );
}

// Queued files were meant for this device, so they must not be sent to
// whichever device connects next.
function endAllTransfers(message) {
    stopReconnecting();

    transferQueue.forEach(item => {
        if (item.state === "Queued") {
            item.state = "Failed";
        }
    });

    endSession(sendSession, "Failed", message);
    endSession(receiveSession, "Failed", message);
    renderQueueCard();
}

function isActiveTransferRunning() {
    return isSessionRunning(sendSession) || isSessionRunning(receiveSession);
}

async function acquireTransferWakeLock() {
    if (!("wakeLock" in navigator)) {
        return;
    }

    try {
        if (screenWakeLock) {
            return;
        }

        screenWakeLock = await navigator.wakeLock.request("screen");

        screenWakeLock.addEventListener("release", () => {
            screenWakeLock = null;

            if (isActiveTransferRunning() && !document.hidden) {
                acquireTransferWakeLock();
            }
        });
    } catch (error) {
        screenWakeLock = null;
    }
}

async function releaseTransferWakeLock() {
    if (!screenWakeLock) {
        return;
    }

    try {
        await screenWakeLock.release();
    } catch (error) {
        // Wake Lock may already be released (common on iOS Safari).
    }

    screenWakeLock = null;
}

function releaseTransferSafety() {
    releaseTransferWakeLock();
    lastTransferStatusMessage = null;
}

function rememberTransferStatus(message) {
    if (!isActiveTransferRunning()) {
        return;
    }

    if (message && message !== TAB_HIDDEN_TRANSFER_MESSAGE) {
        lastTransferStatusMessage = message;
    }
}

function setTransferStatus(message) {
    statusText.innerText = message;
    rememberTransferStatus(message);
}

function applyPauseState(session, paused, message) {
    session.paused = paused;
    setTransferActive(session, !paused && session.online);

    const cards = [...session.openCards];

    if (session.direction === "receive" && summaryCard) {
        cards.push(summaryCard);
    }

    cards.forEach(card => {
        const pauseBtn = card.querySelector(".transfer-pause-btn");
        const speed = card.querySelector(".speed, #summarySpeed");

        card.classList.toggle("transfer-paused", paused);

        if (pauseBtn) {
            pauseBtn.textContent = paused ? "Resume" : "Pause";
        }

        if (paused && speed) {
            speed.innerText = "Paused";
        }
    });

    setTransferStatus(message);
    wakeSession(session);
}

function togglePause(session) {
    if (!isSessionRunning(session) || !session.online) return;

    const paused = !session.paused;

    session.pauseVersion += 1;
    sendControl(session, {
        type: paused ? "transfer_paused" : "transfer_resumed",
        version: session.pauseVersion
    });
    applyPauseState(
        session,
        paused,
        paused ? "Transfer paused" : "Transfer resumed"
    );
}

function handlePeerPauseChange(message) {
    const session = findRunningSession(message.transferId);
    const paused = message.type === "transfer_paused";

    if (!session) return;

    // Both devices may press their buttons before hearing from each other.
    // The newer choice wins, and pausing wins a tie, so that they agree.
    const older = message.version < session.pauseVersion;
    const lostTie = message.version === session.pauseVersion && !paused;

    if (older || lostTie) return;

    session.pauseVersion = message.version;
    applyPauseState(
        session,
        paused,
        paused ? "Transfer paused by peer" : "Transfer resumed by peer"
    );
}

function addTransferControls(session, card) {
    [
        ["transfer-pause-btn", session.paused ? "Resume" : "Pause", togglePause],
        ["transfer-cancel-btn", "Cancel", cancelTransfer]
    ].forEach(([className, text, action]) => {
        const button = document.createElement("button");

        button.type = "button";
        button.className = className;
        button.textContent = text;
        button.addEventListener("click", () => action(session));
        card.appendChild(button);
    });

    session.openCards.add(card);
}

function setSummaryStatus(text) {
    if (summaryCard) {
        summaryCard.querySelector("#summarySpeed").innerText = text;
    }
}

function markSummaryStopped(text) {
    if (!summaryCard) return;

    summaryCard.classList.remove("transfer-paused");
    summaryCard.classList.add("transfer-cancelled");
    setSummaryStatus(text);
    removeTransferControls(summaryCard);
}

function generateQueueId() {
    return "queue-" + Date.now() + "-" + Math.random().toString(36).substring(2, 10);
}

function buildQueueLabel(files, zipMode) {
    if (zipMode) {
        return "Documents.zip";
    }

    if (files.length === 1) {
        const file = files[0];

        return file.webkitRelativePath || file.name;
    }

    const firstPath = files[0].webkitRelativePath || files[0].name;
    const folderName = firstPath.includes("/")
        ? firstPath.split("/")[0]
        : firstPath;

    return `${folderName} (${files.length} files)`;
}

function setQueueItemState(item, state) {
    if (!item) return;

    item.state = state;
    renderQueueCard();
}

function isQueueItemFinished(item) {
    return ["Completed", "Failed", "Cancelled", "Rejected"].includes(item.state);
}

function getQueueCounts() {
    const queued = transferQueue.filter(item => item.state === "Queued").length;
    const sending = transferQueue.filter(item =>
        item.state === "Preparing" ||
        item.state === "Sending" ||
        item.state === "Verifying"
    ).length;

    return { queued, sending };
}

function renderQueueCard() {
    if (!queueContainer) return;

    if (transferQueue.length === 0) {
        queueContainer.innerHTML = "";
        return;
    }

    const { queued, sending } = getQueueCounts();
    const hasFinished = transferQueue.some(isQueueItemFinished);

    queueContainer.innerHTML = `
        <div class="queue-card">
            <div class="queue-header">
                <h3>Queue</h3>
                <div class="queue-counters">
                    <span>Queued: ${queued}</span>
                    <span>Sending: ${sending}</span>
                </div>
            </div>

            <ol class="queue-list">
                ${transferQueue.map((item, index) => `
                    <li class="queue-item queue-state-${item.state.toLowerCase()}">
                        <div class="queue-item-main">
                            <span class="queue-index">${index + 1}.</span>
                            <span class="queue-label">${escapeHtml(item.label)}</span>
                            <span class="queue-state">${item.state}</span>
                        </div>
                        ${item.state === "Queued"
                            ? `<button
                                type="button"
                                class="queue-cancel-btn"
                                data-id="${item.id}">
                                Cancel
                            </button>`
                            : ""}
                    </li>
                `).join("")}
            </ol>

            ${hasFinished
                ? `<button type="button" class="queue-clear-btn">
                    Clear Finished
                </button>`
                : ""}
        </div>
    `;
}

function cancelQueueItem(queueId) {
    const item = transferQueue.find(entry => entry.id === queueId);

    if (!item || item.state !== "Queued") {
        return;
    }

    transferQueue = transferQueue.filter(entry => entry.id !== queueId);
    renderQueueCard();

    statusText.innerText = `Removed "${item.label}" from queue`;
}

function clearCompletedQueueItems() {
    transferQueue = transferQueue.filter(item => !isQueueItemFinished(item));
    renderQueueCard();
}

async function prepareQueueFiles(session, item) {
    if (!item.zipMode) {
        return item.files;
    }

    const total = item.files.reduce((sum, file) => sum + file.size, 0);
    let read = 0;

    statusText.innerText = "Building ZIP...";

    const blob = await createZip(item.files, bytes => {
        assertSessionRunning(session);
        read += bytes;
        statusText.innerText =
            `Building ZIP... ${Math.floor((read / total) * 100)}%`;
    });

    assertSessionRunning(session);

    return [
        new File([blob], "Documents.zip", { type: "application/zip" })
    ];
}

async function runQueueTransfer(session, item) {
    setQueueItemState(item, "Preparing");

    const files = await prepareQueueFiles(session, item);

    session.fileCount = files.length;
    session.totalBytes = files.reduce((sum, file) => sum + file.size, 0);

    // Only the files the prompt shows: a full list of a large folder would be
    // too long for one message.
    sendData(session, {
        type: "files_request",
        files: files.slice(0, LISTED_FILES).map(file => ({
            name: file.name,
            size: file.size,
            relativePath: file.webkitRelativePath || file.name
        })),
        fileCount: files.length,
        totalSize: session.totalBytes
    });

    statusText.innerText = "Waiting for receiver to accept files...";

    await waitUntil(session, () => session.accepted);

    if (session.activeSince === null && !session.paused) {
        setTransferActive(session, true);
    }

    setQueueItemState(item, "Sending");

    for (let i = 0; i < files.length; i++) {
        await sendSingleFile(session, files[i], i + 1, files.length);
    }

    sendData(session, { type: "all_complete" });
    session.allSent = true;
    setQueueItemState(item, "Verifying");
    statusText.innerText = "Waiting for the receiver to verify the files...";

    // Only the receiver knows whether the files were saved correctly.
    await waitUntil(session, () => session.result);

    if (session.result.failed > 0) {
        throw new Error(
            `${session.result.failed} of ${files.length} files failed on the other device`
        );
    }
}

async function processQueue() {
    if (isProcessingQueue || !isChannelOpen()) return;

    const item = transferQueue.find(entry => entry.state === "Queued");

    if (!item) return;

    isProcessingQueue = true;

    const session = createSession("send", item.id);

    session.accepted = false;
    session.result = null;
    session.sentBytes = 0;
    session.unconfirmed = [];
    session.handled = 0;
    session.confirmedBytes = 0;
    session.fileCards = new Map();
    sendSession = session;
    acquireTransferWakeLock();

    try {
        await runQueueTransfer(session, item);

        const remaining =
            transferQueue.filter(entry => entry.state === "Queued").length;

        endSession(
            session,
            "Completed",
            session.cancelRequested
                ? "Too late to cancel. The other device had already saved the files."
                : remaining > 0
                ? `Transfer complete. ${remaining} more in queue...`
                : "All queued transfers sent ✓"
        );
    } catch (error) {
        if (!session.ended) {
            console.error("Queue transfer error:", error);

            if (!session.result) {
                sendControl(session, {
                    type: "transfer_cancelled",
                    reason: "error"
                });
            }

            endSession(session, "Failed", `Transfer failed: ${error.message}`);
        }
    }

    isProcessingQueue = false;
    setQueueItemState(item, session.ended.state);
    processQueue();
}

// File data is kept until the receiver confirms it, so it can be sent again
// after the connection was lost. MAX_UNCONFIRMED_BYTES limits how much.
function sendData(session, payload) {
    const data = payload instanceof ArrayBuffer
        ? payload
        : JSON.stringify({ ...payload, transferId: session.id });

    session.unconfirmed.push(data);

    if (session.online && session.channel.readyState === "open") {
        session.channel.send(data);
    }
}

function confirmData(session, handled) {
    if (handled > session.handled) {
        session.unconfirmed.splice(0, handled - session.handled);
        session.handled = handled;
    }
}

function isChannelOpen() {
    return Boolean(dataChannel) && dataChannel.readyState === "open";
}

function joinTransferRoom(roomId) {
    return new Promise((resolve) => {
        socket.emit("join-transfer-room", { roomId }, () => resolve());
    });
}

function resetConnection() {
    endAllTransfers("Connection closed. Transfer failed.");
    closeConnection();
    connectedPeer = null;
}

// Closes the connection but leaves its transfers waiting for a new one.
function closeConnection() {
    const oldChannel = dataChannel;
    const oldConnection = peerConnection;

    [sendSession, receiveSession].filter(isSessionRunning).forEach(session => {
        session.online = false;
        setTransferActive(session, false);
    });

    dataChannel = null;
    peerConnection = null;
    roomId = null;

    if (oldChannel) oldChannel.close();
    if (oldConnection) oldConnection.close();
}

function hasUnfinishedTransfers() {
    return (
        isActiveTransferRunning() ||
        transferQueue.some(item => item.state === "Queued")
    );
}

// Returns false when there is no transfer worth reconnecting for.
function startReconnecting() {
    if (!hasUnfinishedTransfers()) return false;

    if (reconnecting) {
        // An attempt failed: the next one doesn't have to wait for it.
        reconnecting.attemptEnds = 0;
        return true;
    }

    closeConnection();

    reconnecting = {
        peer: connectedPeer,
        tries: 0,
        attemptEnds: 0,
        interval: setInterval(tryToReconnect, RECONNECT_EVERY_MS),
        giveUp: setTimeout(
            () => endAllTransfers("Connection lost. Transfer failed."),
            RECONNECT_GIVE_UP_MS
        )
    };

    [sendSession, receiveSession].filter(isSessionRunning).forEach(session => {
        session.openCards.forEach(card =>
            setTransferCardSpeedText(card, "Reconnecting...")
        );
    });
    setTransferStatus(
        `Connection lost. Reconnecting to ${connectedPeer.deviceName}...`
    );
    tryToReconnect();

    return true;
}

function stopReconnecting() {
    if (!reconnecting) return;

    clearInterval(reconnecting.interval);
    clearTimeout(reconnecting.giveUp);
    reconnecting = null;

    if (outgoingRequest?.resume) {
        outgoingRequest = null;
    }
}

function tryToReconnect() {
    if (!hasUnfinishedTransfers()) {
        stopReconnecting();
        return;
    }

    const { peer } = reconnecting;

    reconnecting.tries += 1;

    // One device goes first, so that their requests don't cross. The other
    // steps in later, in case the first one never noticed the problem.
    if (deviceId > peer.deviceId && reconnecting.tries < 4) return;
    if (!socket.connected || Date.now() < reconnecting.attemptEnds) return;
    if (outgoingRequest && !outgoingRequest.resume) return;

    closeConnection();
    reconnecting.attemptEnds = Date.now() + RECONNECT_ATTEMPT_MS;
    sendConnectRequest(peer, true);
}

// Whether this page still remembers a transfer with that device.
function canResumeWith(peerId) {
    return (
        connectedPeer?.deviceId === peerId &&
        [sendSession, receiveSession].some(session => session?.peerId === peerId)
    );
}

function describeSession(session) {
    if (!session || session.peerId !== connectedPeer.deviceId) return null;

    return {
        id: session.id,
        ended: session.ended?.state || null,
        paused: session.paused,
        pauseVersion: session.pauseVersion,
        accepted: session.accepted,
        handled: session.handled,
        bytes: session.processedBytes,
        finishedFiles: session.finishedFiles,
        failedFiles: session.failedFiles,
        result: session.result
    };
}

// Each side tells the other what it has, because messages may have been lost
// together with the old connection.
function sendSync(channel) {
    if (channel !== dataChannel || channel.readyState !== "open") return;

    channel.send(JSON.stringify({
        type: "sync",
        sending: describeSession(sendSession),
        receiving: describeSession(receiveSession)
    }));

    [sendSession, receiveSession].filter(isSessionRunning).forEach(session => {
        session.channel = channel;
    });
}

function handleSync(channel, { sending, receiving }) {
    if (isSessionRunning(receiveSession) && !receiveSession.online) {
        resumeReceiving(receiveSession, channel, sending);
    }

    if (isSessionRunning(sendSession) && !sendSession.online) {
        resumeSending(sendSession, channel, receiving);
    }

    processQueue();
}

function endFromSync(session, peer) {
    if (peer?.id === session.id && peer.ended === "Cancelled") {
        endSession(session, "Cancelled", "Transfer cancelled by peer");
    } else if (peer?.id === session.id && peer.ended === "Rejected") {
        endSession(session, "Rejected", "Receiver rejected the files.");
    } else {
        endSession(session, "Failed", "The other device lost this transfer.");
    }
}

function resumeReceiving(session, channel, peer) {
    if (peer?.id !== session.id || peer.ended) {
        endFromSync(session, peer);
        return;
    }

    session.channel = channel;
    session.online = true;
    showResumed(session, peer);
}

function resumeSending(session, channel, peer) {
    const known = peer?.id === session.id;

    if (known && peer.result) {
        confirmFiles(session, peer);
        session.result = peer.result;
        session.online = true;
        wakeSession(session);
        return;
    }

    // An unknown transfer is fine if the request itself was what got lost.
    if (known ? peer.ended : session.handled > 0) {
        endFromSync(session, peer);
        return;
    }

    if (known) {
        confirmFiles(session, peer);
        confirmData(session, peer.handled);
        session.confirmedBytes = peer.bytes;
        session.accepted = session.accepted || peer.accepted;
    }

    session.channel = channel;
    session.online = true;
    session.unconfirmed.forEach(data => channel.send(data));

    if (session.cancelRequested) {
        sendCancel(session);
    }
    showResumed(session, known ? peer : null);
}

function confirmFiles(session, peer) {
    for (let number = 1; number <= peer.finishedFiles; number++) {
        showFileResult(session, number, !peer.failedFiles.includes(number));
    }
}

function showResumed(session, peer) {
    // A pause or resume may have been lost together with the old connection.
    session.pauseVersion =
        Math.max(session.pauseVersion, peer?.pauseVersion || 0);

    if (session.paused || peer?.paused) {
        applyPauseState(session, true, "Reconnected. Transfer is paused.");
        return;
    }

    setTransferActive(session, true);
    session.openCards.forEach(card =>
        setTransferCardSpeedText(card, "Resuming...")
    );
    setTransferStatus(
        session.accepted
            ? "Reconnected. Transfer continuing..."
            : "Reconnected. Waiting for the receiver to accept files..."
    );
    wakeSession(session);
}

function goOnline() {
    deviceName = deviceNameInput.value.trim();

    if (!deviceName) {
        alert("Enter device name");
        return;
    }

    localStorage.setItem("landrop_device_name", deviceName);

    socket.emit("go-online", {
        deviceKey,
        deviceName,
        avatar: deviceAvatar
    });
    showOwnAvatar();

    if (!isChannelOpen() && !reconnecting) {
        statusText.innerText = "🟢 Online • Searching for nearby devices";
    }
}

window.goOnline = goOnline;

socket.on("device-id", (data) => {
    deviceId = data.deviceId;
});

socket.on("devices-updated", (devices) => {
    onlineDevices = devices;
    renderDevices();
    connectToScannedDevice();
});

function renderDevices() {
    deviceList.innerHTML = "";

    onlineDevices
        .filter(device => device.deviceId !== deviceId)
        .forEach(device => {
            const li = document.createElement("li");
            const trusted = isTrustedDevice(device.deviceId);
            const statusLabel = trusted ? "Trusted ✓" : "Online now";
            const connectLabel = trusted ? "Quick Connect" : "Connect";

            li.className = "device-card";

            li.innerHTML = `
                <div class="device-left">
                    <div>
                        <div class="device-name">
                            ${escapeHtml(device.deviceName)}
                        </div>

                        <div class="device-status">
                            <span class="online-dot"></span>
                            ${statusLabel}
                        </div>
                    </div>
                </div>

                <button class="connect-btn">
                    ${connectLabel}
                </button>
            `;

            li.querySelector(".device-left").prepend(
                createAvatar(device.avatar, device.deviceName)
            );

            li.querySelector(".connect-btn").onclick = () => {
                requestConnect(device);
            };

            deviceList.appendChild(li);
        });
}

async function requestConnect(peer, pairCode = null) {
    if (reconnecting?.peer.deviceId === peer.deviceId) {
        tryToReconnect();
        return;
    }

    if (isActiveTransferRunning()) {
        const confirmed = await showModal({
            title: "Stop Current Transfer?",
            message: `Connecting to ${peer.deviceName} will stop the transfer in progress.`,
            confirmText: "Connect",
            cancelText: "Keep Transfer"
        });

        if (!confirmed) return;
    }

    if (reconnecting) {
        endAllTransfers("Transfer stopped.");
    }

    sendConnectRequest(peer, false, pairCode);
    statusText.innerText = "Connection request sent to " + peer.deviceName;
}

function sendConnectRequest(peer, resume, pairCode = null) {
    const request = { deviceId: peer.deviceId, peer, resume };

    outgoingRequest = request;

    // The current connection stays open until the other device accepts.
    socket.emit("request-connect", {
        targetDeviceId: peer.deviceId,
        trusted: isTrustedDevice(peer.deviceId),
        resume,
        pairCode
    }, ({ delivered }) => {
        if (delivered || outgoingRequest !== request) return;

        outgoingRequest = null;

        if (!resume) {
            statusText.innerText = peer.deviceName + " is no longer online.";
        } else if (reconnecting) {
            reconnecting.attemptEnds = 0;
        }
    });
}

async function acceptIncomingConnection(senderDevice, resume = false) {
    if (resume) {
        closeConnection();
    } else {
        resetConnection();
    }

    if (reconnecting) {
        reconnecting.attemptEnds = Date.now() + RECONNECT_ATTEMPT_MS;
    }

    if (outgoingRequest?.deviceId === senderDevice.deviceId) {
        outgoingRequest = null;
    }

    const newRoomId = randomId();

    roomId = newRoomId;
    connectedPeer = senderDevice;
    createPeerConnection();
    statusText.innerText = "Accepted. Waiting for connection...";

    await joinTransferRoom(newRoomId);

    socket.emit("accept-connect", {
        requesterSocketId: senderDevice.socketId,
        roomId: newRoomId
    }, ({ delivered }) => {
        if (!delivered && roomId === newRoomId) {
            if (resume) {
                closeConnection();
                startReconnecting();
                return;
            }

            resetConnection();
            statusText.innerText = senderDevice.deviceName + " is no longer online.";
        }
    });
}

function declineConnection(senderDevice, busy) {
    socket.emit("decline-connect", {
        requesterSocketId: senderDevice.socketId,
        busy
    });
}

function askToConnect(senderDevice, signal) {
    let message = `${senderDevice.deviceName} wants to connect.`;

    if (isActiveTransferRunning()) {
        message += " Accepting will stop the transfer in progress.";
    } else if (isChannelOpen()) {
        message += ` Accepting will disconnect ${connectedPeer.deviceName}.`;
    }

    return showModal({
        title: "Connection Request",
        message,
        confirmText: "Accept",
        cancelText: "Decline",
        signal
    });
}

async function handleResumeRequest(senderDevice) {
    const peerId = senderDevice.deviceId;

    if (!canResumeWith(peerId)) {
        declineConnection(senderDevice, false);
        return;
    }

    const requestsCrossed =
        outgoingRequest?.resume &&
        outgoingRequest.deviceId === peerId &&
        deviceId < peerId;

    if (requestsCrossed) {
        declineConnection(senderDevice, true);
        return;
    }

    await acceptIncomingConnection(senderDevice, true);
}

socket.on("incoming-connect", async (senderDevice) => {
    if (senderDevice.resume) {
        await handleResumeRequest(senderDevice);
        return;
    }

    if (incomingRequest) {
        declineConnection(senderDevice, true);
        return;
    }

    // Even a trusted device may not replace a connection to another device
    // without asking.
    const replacesOther =
        (isChannelOpen() || isActiveTransferRunning()) &&
        connectedPeer.deviceId !== senderDevice.deviceId;

    // Knowing the code proves that someone could see this device's screen.
    const scannedCode =
        isPairingOpen() && senderDevice.pairCode === shownPairCode;

    const trustEachOther =
        senderDevice.trusted === true && isTrustedDevice(senderDevice.deviceId);

    const autoAccept = (scannedCode || trustEachOther) && !replacesOther;

    if (scannedCode) {
        closePairing();
    }

    if (!autoAccept) {
        const request = {
            deviceId: senderDevice.deviceId,
            prompt: new AbortController(),
            answeredElsewhere: false
        };

        incomingRequest = request;

        const timer = setTimeout(
            () => request.prompt.abort(),
            REQUEST_TIMEOUT_MS
        );
        const accepted = await askToConnect(senderDevice, request.prompt.signal);

        clearTimeout(timer);
        incomingRequest = null;

        if (request.answeredElsewhere) return;

        if (!accepted) {
            declineConnection(senderDevice, false);

            if (!isChannelOpen()) {
                statusText.innerText = "Connection request declined.";
            }

            return;
        }
    }

    await acceptIncomingConnection(senderDevice);

    if (!isTrustedDevice(senderDevice.deviceId)) {
        const trust = await showModal({
            title: "Trust Device",
            message: "Trust this device for faster connections next time?",
            confirmText: "Trust",
            cancelText: "Not now"
        });

        if (trust) {
            trustDevice(senderDevice.deviceId, senderDevice.deviceName);
        }
    }
});

socket.on("connect-declined", ({ deviceId: peerId, busy }) => {
    if (outgoingRequest?.deviceId !== peerId) return;

    const { resume, peer: { deviceName: peerName } } = outgoingRequest;

    outgoingRequest = null;

    if (resume) {
        if (busy && reconnecting) {
            reconnecting.attemptEnds = 0;
        } else {
            endAllTransfers(`${peerName} no longer has this transfer.`);
        }

        return;
    }

    statusText.innerText = busy
        ? `${peerName} is answering another request. Try again soon.`
        : `${peerName} declined the connection.`;
});

socket.on("connect-accepted", async (data) => {
    // Only a device that this one asked may start a connection.
    if (outgoingRequest?.deviceId !== data.deviceId) return;

    const { peer, resume } = outgoingRequest;

    outgoingRequest = null;

    // Both devices asked each other: this answer settles both requests.
    if (incomingRequest?.deviceId === data.deviceId) {
        incomingRequest.answeredElsewhere = true;
        incomingRequest.prompt.abort();
    }

    if (resume) {
        closeConnection();
    } else {
        resetConnection();
    }

    roomId = data.roomId;
    connectedPeer = peer;
    statusText.innerText = "Connecting...";
    createPeerConnection();

    const connection = peerConnection;

    await joinTransferRoom(data.roomId);

    if (connection !== peerConnection) return;

    dataChannel = connection.createDataChannel("landrop");
    setupDataChannel();

    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);

    socket.emit("signal", {
        roomId: data.roomId,
        signal: offer
    });
});

socket.on("signal", async ({ roomId: signalRoomId, signal }) => {
    // Ignore leftovers from an earlier connection.
    if (!peerConnection || signalRoomId !== roomId) return;

    const connection = peerConnection;

    if (signal.type === "offer") {
        await connection.setRemoteDescription(signal);

        const answer = await connection.createAnswer();
        await connection.setLocalDescription(answer);

        socket.emit("signal", {
            roomId: signalRoomId,
            signal: answer
        });
    } else if (signal.type === "answer") {
        await connection.setRemoteDescription(signal);
    } else if (signal.candidate) {
        try {
            await connection.addIceCandidate(signal);
        } catch (error) {
            console.error("ICE candidate error:", error);
        }
    }
});

function createPeerConnection() {
    const connection = new RTCPeerConnection(rtcConfig);

    peerConnection = connection;

    connection.onicecandidate = (event) => {
        if (event.candidate && connection === peerConnection) {
            socket.emit("signal", {
                roomId,
                signal: event.candidate
            });
        }
    };

    connection.onconnectionstatechange = () => {
        if (connection !== peerConnection) return;

        const state = connection.connectionState;

        if (state === "failed" || state === "closed") {
            if (!startReconnecting()) {
                statusText.innerText = "Connection: " + state;
            }
        } else if (state === "disconnected") {
            setTransferStatus("Connection interrupted. Trying to recover...");
            setTimeout(() => {
                if (
                    connection === peerConnection &&
                    connection.connectionState === "disconnected"
                ) {
                    startReconnecting();
                }
            }, DISCONNECT_GRACE_MS);
        } else if (state === "connected") {
            setTransferStatus(
                isActiveTransferRunning()
                    ? "Connection recovered. Transfer continuing..."
                    : "CONNECTED ✓ Ready to send."
            );
        } else if (!reconnecting) {
            statusText.innerText = "Connection: " + state;
        }
    };

    connection.ondatachannel = (event) => {
        if (connection !== peerConnection) return;

        dataChannel = event.channel;
        setupDataChannel();
    };
}

function setupDataChannel() {
    const channel = dataChannel;

    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = LOW_BUFFERED_BYTES;

    channel.onopen = () => {
        if (channel !== dataChannel) return;

        stopReconnecting();
        statusText.innerText = "CONNECTED ✓ Ready to send.";

        // Data that arrived before is finished first, so that it is counted.
        receiveChain = receiveChain.then(() => sendSync(channel));
    };

    channel.onbufferedamountlow = () => {
        if (isSessionRunning(sendSession)) {
            wakeSession(sendSession);
        }
    };

    channel.onmessage = (event) => {
        if (channel !== dataChannel) return;

        receiveData(channel, event.data);
    };

    channel.onclose = () => {
        if (channel !== dataChannel) return;

        if (!startReconnecting()) {
            statusText.innerText = "Data channel closed.";
        }
    };

    channel.onerror = (error) => {
        if (channel !== dataChannel) return;

        console.error("Data channel error:", error);
    };
}

// Returns the files to send. An empty list means that nothing should be sent.
async function leaveOutLargeFiles(files, zipMode) {
    const tooLarge = files.filter(file => file.size > MAX_FILE_BYTES);
    // The ZIP is one file on the other device, so the limit is for all of it.
    const zipTooLarge = zipMode && tooLarge.length === 0 &&
        (files.length > ZIP_MAX_FILES || getZipSize(files) > MAX_FILE_BYTES);

    if (tooLarge.length === 0 && !zipTooLarge) {
        return files;
    }

    if (zipTooLarge) {
        await showModal({
            title: "ZIP Is Too Large",
            message:
                `A ZIP can be up to ${MAX_FILE_TEXT} and hold ${ZIP_MAX_FILES} files. ` +
                "Turn off ZIP mode to send these files one by one.",
            confirmText: "OK",
            cancelText: null
        });

        return [];
    }

    const others = files.filter(file => file.size <= MAX_FILE_BYTES);
    const sendOthers = await showModal({
        title: `Files Over ${MAX_FILE_TEXT}`,
        message:
            `The browser version sends files up to ${MAX_FILE_TEXT} each. ` +
            "Larger files will need the LANDrop app, which is planned.",
        details: tooLarge
            .slice(0, LISTED_FILES)
            .map(file => `• ${file.name} (${formatBytes(file.size)})`)
            .join("\n"),
        confirmText: others.length > 0 ? "Send the Others" : "OK",
        cancelText: others.length > 0 ? "Cancel" : null
    });

    return sendOthers && others.length > 0
        ? leaveOutLargeFiles(others, zipMode)
        : [];
}

async function requestFileSend() {
    const selectedFiles = [
        ...Array.from(fileInput.files),
        ...Array.from(folderInput.files)
    ];

    if (selectedFiles.length === 0) {
        alert("Select at least one file or folder");
        return;
    }

    if (!dataChannel || dataChannel.readyState !== "open") {
        alert("Not connected to another device");
        return;
    }

    if (!window.crypto?.subtle) {
        alert("Sending needs a secure page. Open LANDrop over HTTPS or on localhost.");
        return;
    }

    const zipMode = zipModeInput.checked;
    const files = await leaveOutLargeFiles(selectedFiles, zipMode);

    if (files.length === 0) return;

    // The connection may have closed while the question was open.
    if (!isChannelOpen()) {
        alert("Not connected to another device");
        return;
    }

    const label = buildQueueLabel(files, zipMode);

    transferQueue.push({
        id: generateQueueId(),
        files,
        zipMode,
        timestamp: Date.now(),
        state: "Queued",
        label
    });

    fileInput.value = "";
    folderInput.value = "";
    updateSelectedCount();
    renderQueueCard();
    statusText.innerText = `Added "${label}" to queue`;
    processQueue();
}

window.requestFileSend = requestFileSend;

// Runs on every connection, so a device comes back after the server restarts
// or the network drops.
socket.on("connect", goOnline);

socket.on("disconnect", () => {
    onlineDevices = [];
    renderDevices();

    if (!isChannelOpen()) {
        statusText.innerText = "Offline. Reconnecting...";
    }
});

window.addEventListener("beforeunload", (event) => {
    if (!isActiveTransferRunning()) {
        return;
    }

    event.preventDefault();
    event.returnValue = "";
});

document.addEventListener("visibilitychange", () => {
    if (!isActiveTransferRunning()) {
        return;
    }

    if (document.hidden) {
        rememberTransferStatus(statusText.innerText);
        statusText.innerText = TAB_HIDDEN_TRANSFER_MESSAGE;

        return;
    }

    if (lastTransferStatusMessage) {
        statusText.innerText = lastTransferStatusMessage;
    }

    acquireTransferWakeLock();
});

function getChunkSize() {
    return Math.min(
        MAX_CHUNK_BYTES,
        peerConnection?.sctp?.maxMessageSize || SAFE_CHUNK_BYTES
    );
}

async function sendSingleFile(session, file, fileNumber, totalFiles) {
    const relativePath = file.webkitRelativePath || file.name;

    await waitUntil(session, () => !session.paused);

    sendData(session, {
        type: "metadata",
        name: file.name,
        relativePath,
        size: file.size,
        fileNumber,
        totalFiles
    });

    updateProgress(0, 0);
    setTransferStatus(`Sending ${fileNumber}/${totalFiles}: ${relativePath}`);

    const card = createTransferCard(relativePath, "Sending");

    addTransferControls(session, card);
    session.fileCards.set(fileNumber, card);

    let offset = 0;
    let chunkIndex = 0;
    let lastTime = Date.now();
    let lastBytes = 0;
    let fileDigest = new Uint8Array(32);

    while (offset < file.size) {
        // The last two conditions keep a slow receiver from having to
        // hold a large file in memory.
        await waitUntil(session, () =>
            !session.paused &&
            session.online &&
            session.channel.bufferedAmount <= MAX_BUFFERED_BYTES &&
            session.sentBytes - session.confirmedBytes < MAX_UNCONFIRMED_BYTES
        );

        const buffer = await file
            .slice(offset, offset + getChunkSize())
            .arrayBuffer();
        const chunkDigest = await digestBytes(buffer);

        fileDigest = await extendFileDigest(fileDigest, chunkDigest);
        assertSessionRunning(session);

        // The description and its bytes are sent together, with no wait between.
        sendData(session, {
            type: "chunk_meta",
            fileNumber,
            chunkIndex,
            size: buffer.byteLength,
            sha256: toHex(chunkDigest)
        });
        sendData(session, buffer);

        offset += buffer.byteLength;
        session.sentBytes += buffer.byteLength;
        chunkIndex += 1;

        const now = Date.now();
        const elapsed = (now - lastTime) / 1000;

        if (!session.paused && (elapsed >= 0.5 || offset >= file.size)) {
            const speed = elapsed > 0
                ? (offset - lastBytes) / elapsed / 1024 / 1024
                : 0;
            const percent = (offset / file.size) * 100;

            updateProgress(percent, speed);
            updateTransferCard(card, percent, speed);

            lastTime = now;
            lastBytes = offset;
        }
    }

    sendData(session, {
        type: "file_complete",
        fileNumber,
        digest: toHex(fileDigest)
    });

    // The receiver may already have confirmed a small file.
    if (session.openCards.has(card) && !session.paused) {
        setTransferCardSpeedText(card, "Verifying...");
    }
}

function handleFileResult(message) {
    const session = sendSession;

    if (!isSessionRunning(session) || session.id !== message.transferId) return;

    confirmData(session, message.handled);
    showFileResult(session, message.fileNumber, message.ok);
}

function showFileResult(session, fileNumber, ok) {
    const card = session.fileCards.get(fileNumber);

    if (!card || !session.openCards.has(card)) return;

    if (ok) {
        markTransferCardComplete(card);
    } else {
        markTransferCardStopped(card, "Failed ✕");
    }

    session.openCards.delete(card);
}

function updateSendSession(message, changes) {
    const session = sendSession;

    if (!isSessionRunning(session) || session.id !== message.transferId) return;

    Object.assign(session, changes);
    wakeSession(session);
}

function getStreamSaveFileName(relativePath) {
    const parts = relativePath.split(/[/\\]/);

    return parts[parts.length - 1] || relativePath;
}

function openReceiveStream(file) {
    if (!largeFileMode || streamingBroken || file.size < STREAM_MIN_BYTES) {
        return;
    }

    try {
        file.writer = streamSaver
            .createWriteStream(
                getStreamSaveFileName(file.relativePath),
                { size: file.size }
            )
            .getWriter();
        // Failures are reported by the writes themselves.
        file.writer.closed.catch(() => {});
    } catch (error) {
        console.error("StreamSaver setup error:", error);
        file.writer = null;
    }
}

function discardReceivedFile(file) {
    const writer = file.writer;

    file.failed = true;
    file.writer = null;
    file.parts = [];
    file.buffers = [];

    if (writer) {
        writer.abort().catch(() => {});
    }
}

function failReceivedFile(session, text, error) {
    const file = session.file;

    if (!file || file.failed) return;

    console.error("File receive error:", error);
    discardReceivedFile(file);
    markTransferCardStopped(file.card, text);
    session.openCards.delete(file.card);
    session.failedFiles.push(file.fileNumber);
    setTransferStatus(`${text} ${file.relativePath}`);
}

// Chromium drops downloads without an error when a page starts more than 10 of
// them within a second.
// Writes one piece to the download. Returns false when the download never
// started, so the caller has to keep the piece itself.
async function writeToStream(file, data) {
    const writer = file.writer;

    if (file.received > 0) {
        await writer.write(new Uint8Array(data));
        return true;
    }

    // Some browsers and extensions block the helper that saves the download.
    // The first write then never finishes. A copy is written, so that the
    // piece is still here afterwards.
    let timer;
    const started = await Promise.race([
        writer.write(new Uint8Array(data.slice(0))).then(() => true, () => false),
        new Promise(resolve => {
            timer = setTimeout(resolve, STREAM_START_MS, false);
        })
    ]);

    clearTimeout(timer);

    if (!started) {
        console.warn("The download did not start. Keeping the file in memory.");
        streamingBroken = true;
        writer.abort().catch(() => {});
        file.writer = null;
        file.card.classList.remove("stream-receive");
    }

    return started;
}

async function waitForDownloadSlot() {
    const wait = (recentSaves.at(-DOWNLOADS_PER_SECOND) || 0) + 1100 - Date.now();

    if (wait > 0) {
        await new Promise(resolve => setTimeout(resolve, wait));
    }

    recentSaves = [...recentSaves, Date.now()].slice(-DOWNLOADS_PER_SECOND);
}

async function saveReceivedFile(file) {
    if (file.writer) {
        await file.writer.close();
        file.writer = null;
        return;
    }

    await waitForDownloadSlot();

    const url = URL.createObjectURL(new Blob([...file.parts, ...file.buffers]));
    const link = document.createElement("a");

    link.href = url;
    link.download = file.relativePath;
    link.click();

    // Revoking right away can stop the browser from saving the file.
    setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
    file.parts = [];
    file.buffers = [];
}

function startReceivingFile(session, message) {
    const relativePath = message.relativePath || message.name;
    const card = createTransferCard(relativePath, "Receiving");
    const file = {
        fileNumber: message.fileNumber,
        relativePath,
        size: message.size,
        card,
        writer: null,
        buffers: [],
        parts: [],
        buffered: 0,
        received: 0,
        digest: new Uint8Array(32),
        chunkMeta: null,
        failed: false,
        lastTime: Date.now(),
        lastBytes: 0
    };

    session.file = file;
    addTransferControls(session, card);
    openReceiveStream(file);
    updateProgress(0, 0);

    if (file.writer) {
        card.classList.add("stream-receive");
    }

    setTransferStatus(
        `Receiving ${message.fileNumber}/${message.totalFiles}: ${relativePath}`
    );
}

async function receiveChunk(session, data) {
    const file = session.file;

    if (file && !file.failed) {
        try {
            await storeChunk(session, file, data);
        } catch (error) {
            if (session.ended) return;

            failReceivedFile(session, "Corrupted ✕", error);
        }
    }

    // Bytes of a failed file count too, or the sender would wait forever.
    session.processedBytes += data.byteLength;

    if (
        session.processedBytes - session.confirmedBytes >= CONFIRM_EVERY_BYTES
    ) {
        session.confirmedBytes = session.processedBytes;
        sendControl(session, {
            type: "transfer_progress",
            bytes: session.confirmedBytes,
            handled: session.handled
        });
    }
}

async function storeChunk(session, file, data) {
    const meta = file.chunkMeta;

    file.chunkMeta = null;

    if (!meta || data.byteLength !== meta.size) {
        throw new Error("Chunk does not match its description");
    }

    if (file.received + data.byteLength > file.size) {
        throw new Error("More data than the file's size");
    }

    const chunkDigest = await digestBytes(data);

    if (toHex(chunkDigest) !== meta.sha256) {
        throw new Error("Chunk SHA-256 mismatch");
    }

    file.digest = await extendFileDigest(file.digest, chunkDigest);

    if (session.ended) return;

    // A cancel while waiting for the download ends the session.
    const written = Boolean(file.writer) && await writeToStream(file, data);

    if (session.ended) return;

    if (!written) {
        file.buffers.push(data);
        file.buffered += data.byteLength;

        if (file.buffered >= BLOB_PART_BYTES) {
            file.parts.push(new Blob(file.buffers));
            file.buffers = [];
            file.buffered = 0;
        }
    }

    file.received += data.byteLength;
    session.receivedBytes += data.byteLength;
    showReceiveProgress(session, file);
}

function showReceiveProgress(session, file) {
    const now = Date.now();
    const elapsed = (now - file.lastTime) / 1000;

    if (session.ended || session.paused) return;
    if (elapsed < 0.5 && file.received < file.size) return;

    const speed = elapsed > 0
        ? (file.received - file.lastBytes) / elapsed / 1024 / 1024
        : 0;
    const percent = Math.min((file.received / file.size) * 100, 100);
    const overall = (session.receivedBytes / session.totalBytes) * 100;

    updateProgress(percent, speed);
    updateTransferCard(file.card, percent, speed);
    summaryCard.querySelector("#summaryProgress").value = overall;
    summaryCard.querySelector("#summaryPercent").innerText =
        overall.toFixed(1) + "%";
    setSummaryStatus(speed.toFixed(2) + " MiB/s");

    file.lastTime = now;
    file.lastBytes = file.received;
}

async function finishReceivedFile(session, message) {
    const file = session.file;

    if (!file) return;

    if (!file.failed) {
        try {
            if (
                file.received !== file.size ||
                toHex(file.digest) !== message.digest
            ) {
                throw new Error("File does not match the original");
            }
        } catch (error) {
            failReceivedFile(session, "Corrupted ✕", error);
        }
    }

    if (!file.failed) {
        // From here on the last file is saved, whatever the sender does.
        if (file.fileNumber === session.fileCount) {
            session.committed = true;
            session.openCards.forEach(removeTransferControls);
            removeTransferControls(summaryCard);
        }

        try {
            await saveReceivedFile(file);

            if (session.ended) return;

            markTransferCardComplete(file.card, "Verified ✓");
            session.openCards.delete(file.card);
            updateProgress(100, 0);
            setTransferStatus("Verified " + file.relativePath + " ✓");
        } catch (error) {
            if (session.ended) return;

            failReceivedFile(session, "Failed to save ✕", error);
        }
    }

    session.file = null;
    session.finishedFiles = file.fileNumber;
    sendControl(session, {
        type: "file_result",
        fileNumber: file.fileNumber,
        handled: session.handled,
        ok: !file.failed
    });
}

function finishReceiving(session) {
    const failed = session.failedFiles.length;

    session.result = { failed };
    sendControl(session, { type: "transfer_result", failed });

    if (failed > 0) {
        endSession(session, "Failed", `Transfer finished with ${failed} failed files`);
        return;
    }

    summaryCard.classList.remove("transfer-paused");
    summaryCard.querySelector("#summaryProgress").value = 100;
    summaryCard.querySelector("#summaryPercent").innerText = "100%";
    setSummaryStatus("Completed ✓");
    removeTransferControls(summaryCard);
    endSession(session, "Completed", "All files received ✓");
}

async function handleFilesRequest(message) {
    if (cancelledTransferIds.delete(message.transferId)) return;

    // These come from the other device and are shown on the page, so anything
    // but a number is ignored.
    if (
        !Number.isSafeInteger(message.fileCount) ||
        !Number.isSafeInteger(message.totalSize)
    ) {
        return;
    }

    if (
        !Array.isArray(message.files) ||
        !message.files.every(file => Number.isSafeInteger(file?.size))
    ) {
        return;
    }

    // The sender checks this too, but its page could be changed or out of date.
    if (message.files.some(file => file.size > MAX_FILE_BYTES)) {
        dataChannel.send(JSON.stringify({
            type: "files_reject",
            transferId: message.transferId
        }));
        setTransferStatus(`Refused a file over ${MAX_FILE_TEXT}.`);
        return;
    }

    const session = createSession("receive", message.transferId);

    session.accepted = false;
    session.prompt = new AbortController();
    session.file = null;
    session.failedFiles = [];
    session.finishedFiles = 0;
    session.result = null;
    session.handled = 1;
    session.fileCount = message.fileCount;
    session.totalBytes = message.totalSize;
    session.receivedBytes = 0;
    session.processedBytes = 0;
    session.confirmedBytes = 0;
    receiveSession = session;

    createTransferSummary(
        session,
        message.files[0]?.relativePath?.split("/")[0] || "Transfer",
        message.fileCount,
        message.totalSize
    );

    const fileListText = message.files
        .map(file => `• ${file.relativePath || file.name} (${formatBytes(file.size)})`)
        .join("\n");

    const moreText =
        message.fileCount > message.files.length
            ? `\n...and ${message.fileCount - message.files.length} more files`
            : "";

    const accepted = await showModal({
        title: "Incoming Transfer",
        message: "A device wants to send files to you.",
        details:
            fileListText +
            moreText +
            `\n\nTotal: ${formatBytes(message.totalSize)}`,
        confirmText: "Accept",
        cancelText: "Reject",
        signal: session.prompt.signal
    });

    if (session.ended) return;

    if (!accepted) {
        sendControl(session, { type: "files_reject" });
        endSession(session, "Rejected", "Files rejected.");
        return;
    }

    session.accepted = true;
    setTransferActive(session, session.online);
    acquireTransferWakeLock();
    statusText.innerText = "Files accepted. Waiting for transfer...";
    sendControl(session, { type: "files_accept" });
}

// Messages about a transfer's state act at once, even while file data that
// arrived earlier is still being written. Returns false for anything else.
function handleControlMessage(message) {
    switch (message.type) {
        case "transfer_cancelled":
            handlePeerTransferCancelled(message);
            return true;
        case "transfer_paused":
        case "transfer_resumed":
            handlePeerPauseChange(message);
            return true;
        case "files_accept":
            updateSendSession(message, { accepted: true });
            return true;
        case "files_reject":
            if (findRunningSession(message.transferId) === sendSession) {
                endSession(sendSession, "Rejected", "Receiver rejected the files.");
            }
            return true;
        case "transfer_progress":
            if (findRunningSession(message.transferId) === sendSession) {
                confirmData(sendSession, message.handled);
            }

            updateSendSession(message, { confirmedBytes: message.bytes });
            return true;
        case "file_result":
            handleFileResult(message);
            return true;
        case "transfer_result":
            updateSendSession(message, { result: message });
            return true;
        default:
            return false;
    }
}

function receiveData(channel, data) {
    const message = typeof data === "string" ? JSON.parse(data) : null;

    if (message?.type === "sync") {
        handleSync(channel, message);
        return;
    }

    if (message && handleControlMessage(message)) return;

    // File data is handled strictly in the order it arrived.
    receiveChain = receiveChain
        .then(() => {
            // What a lost connection left behind will be sent again.
            if (channel !== dataChannel) return;

            return handleTransferData(message, data);
        })
        .catch(error => console.error("Receive data error:", error));
}

async function handleTransferData(message, data) {
    if (message?.type === "files_request") {
        // Not awaited: the prompt must not hold up the queue.
        handleFilesRequest(message);
        return;
    }

    const session = receiveSession;

    // Leftovers of a cancelled or failed transfer are ignored.
    if (!isSessionRunning(session) || !session.accepted) return;

    if (message && message.transferId !== session.id) return;

    await handleFileMessage(session, message, data);
    session.handled += 1;
}

async function handleFileMessage(session, message, data) {
    if (!message) {
        await receiveChunk(session, data);
        return;
    }

    switch (message.type) {
        case "metadata":
            // The request lists only some of the files, so each one is checked.
            if (
                !Number.isSafeInteger(message.size) ||
                message.size < 0 ||
                message.size > MAX_FILE_BYTES
            ) {
                sendControl(session, { type: "transfer_cancelled", reason: "error" });
                endSession(session, "Failed", `Refused a file over ${MAX_FILE_TEXT}.`);
                break;
            }

            startReceivingFile(session, message);
            break;
        case "chunk_meta":
            if (session.file) session.file.chunkMeta = message;
            break;
        case "file_complete":
            await finishReceivedFile(session, message);
            break;
        case "all_complete":
            finishReceiving(session);
            break;
    }
}
