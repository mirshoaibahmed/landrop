// Settings, app installation and QR pairing.

const PAIRING_WAIT_MS = 10 * 1000;

const settingsDialog = document.getElementById("settingsDialog");
const newDeviceName = document.getElementById("newDeviceName");
const avatarIcons = document.getElementById("avatarIcons");
const avatarColors = document.getElementById("avatarColors");
const trustedList = document.getElementById("trustedList");
const installHint = document.getElementById("installHint");
const installButton = document.getElementById("installButton");
const pairingDialog = document.getElementById("pairingDialog");
const qrCode = document.getElementById("qrCode");
const pairingWarning = document.getElementById("pairingWarning");

let installPrompt = null;

function openSettings() {
    newDeviceName.value = deviceName;
    renderAvatarChoices();
    renderTrustedDevices();
    renderInstallOption();
    settingsDialog.showModal();
}

function chooseAvatar(avatar) {
    deviceAvatar = avatar;
    localStorage.setItem("landrop_device_avatar", avatar);
    goOnline();
    renderAvatarChoices();
}

function createChoice(label, selected, onChoose) {
    const button = document.createElement("button");

    button.type = "button";
    button.className = "avatar-choice";
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(selected));
    button.addEventListener("click", onChoose);

    return button;
}

function renderAvatarChoices() {
    const chosen = parseAvatar(deviceAvatar);
    const color = chosen?.color || AVATAR_COLORS[0];

    const automatic = createChoice("Automatic", !chosen, () => chooseAvatar(""));

    automatic.textContent = "Auto";

    const icons = Object.entries(AVATAR_ICONS).map(([icon, emoji]) => {
        const button = createChoice(icon, chosen?.icon === icon, () =>
            chooseAvatar(`${icon}-${color}`)
        );

        button.textContent = emoji;

        return button;
    });

    avatarIcons.replaceChildren(automatic, ...icons);
    avatarColors.hidden = !chosen;
    avatarColors.replaceChildren(...AVATAR_COLORS.map(name => {
        const button = createChoice(name, chosen?.color === name, () =>
            chooseAvatar(`${chosen.icon}-${name}`)
        );

        button.classList.add(`avatar-${name}`);

        return button;
    }));
}

function renderTrustedDevices() {
    const devices = getTrustedDevices();

    trustedList.replaceChildren(...devices.map(device => {
        const item = document.createElement("li");
        const name = document.createElement("span");
        const remove = document.createElement("button");

        name.textContent = device.name || "Unnamed device";
        remove.type = "button";
        remove.className = "button-secondary";
        remove.textContent = "Remove";
        remove.addEventListener("click", () => {
            untrustDevice(device.id);
            renderTrustedDevices();
        });
        item.append(name, remove);

        return item;
    }));

    if (devices.length === 0) {
        const empty = document.createElement("li");

        empty.textContent = "No trusted devices yet.";
        trustedList.append(empty);
    }
}

document.getElementById("deviceNameForm").addEventListener("submit", (event) => {
    event.preventDefault();

    const name = newDeviceName.value.trim();

    if (!name) return;

    deviceNameInput.value = name;
    goOnline();
    settingsDialog.close();
});

function renderInstallOption() {
    const installed = matchMedia("(display-mode: standalone)").matches;
    const isApple = /iPhone|iPad/i.test(navigator.userAgent);

    installButton.hidden = !installPrompt;

    if (installed) {
        installHint.textContent = "LANDrop is installed on this device.";
    } else if (installPrompt) {
        installHint.textContent = "Open LANDrop from your home screen or desktop.";
    } else if (isApple) {
        installHint.textContent =
            "In Safari, tap Share, then Add to Home Screen.";
    } else {
        installHint.textContent =
            "If your browser supports it, choose Install in the browser menu.";
    }
}

window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
    renderInstallOption();
});

window.addEventListener("appinstalled", () => {
    installPrompt = null;
    renderInstallOption();
});

installButton.addEventListener("click", async () => {
    const prompt = installPrompt;

    // A browser allows each prompt to be used once.
    installPrompt = null;
    await prompt.prompt();
    renderInstallOption();
});

function openPairing() {
    if (!deviceId || !socket.connected) {
        alert("Go online first");
        return;
    }

    shownPairCode = randomId();

    const code = qrcode(0, "M");

    code.addData(`${location.origin}/#connect=${deviceId}.${shownPairCode}`);
    code.make();
    qrCode.innerHTML = code.createSvgTag({ scalable: true, margin: 4 });
    pairingWarning.hidden =
        location.protocol === "https:" && location.hostname !== "localhost";
    pairingDialog.showModal();
}

// Asks the dialog itself, because its close event can come late.
function isPairingOpen() {
    return pairingDialog.open && shownPairCode !== null;
}

// Each code works once, and only while it is on the screen.
function closePairing() {
    pairingDialog.close();
    shownPairCode = null;
}

pairingDialog.addEventListener("close", () => {
    shownPairCode = null;
    qrCode.replaceChildren();
});

function readScannedCode() {
    const match = location.hash.match(/^#connect=([0-9a-f]+)\.([0-9a-f]+)$/);

    if (!match) return;

    // Keeps the used code out of the address bar and bookmarks.
    history.replaceState(null, "", location.pathname);

    const pairing = { deviceId: match[1], code: match[2] };

    scannedPairing = pairing;
    setTimeout(() => {
        if (scannedPairing !== pairing) return;

        scannedPairing = null;
        statusText.innerText =
            "The scanned device isn't on this network. Connect both to the same Wi-Fi and scan again.";
    }, PAIRING_WAIT_MS);
    connectToScannedDevice();
}

function connectToScannedDevice() {
    const device = onlineDevices.find(
        ({ deviceId: id }) => id === scannedPairing?.deviceId
    );

    if (!device) return;

    const { code } = scannedPairing;

    scannedPairing = null;
    requestConnect(device, code);
}

document.getElementById("openSettings").addEventListener("click", openSettings);
document.getElementById("openPairing").addEventListener("click", openPairing);
window.addEventListener("hashchange", readScannedCode);
readScannedCode();
socket.connect();
