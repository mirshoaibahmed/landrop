// Transfer analytics. The history is kept in this browser only.

const HISTORY_KEY = "landrop_transfer_history";
const MAX_HISTORY = 500;
const RECENT_TRANSFERS = 10;
const CHART_DAYS = 7;
// The speed of a tiny file says more about the start than about the network.
const MIN_SPEED_BYTES = 1024 * 1024;

const analyticsDialog = document.getElementById("analyticsDialog");
const analyticsContent = document.getElementById("analyticsContent");
const clearAnalytics = document.getElementById("clearAnalytics");

function getTransferHistory() {
    try {
        const history = JSON.parse(localStorage.getItem(HISTORY_KEY));

        return Array.isArray(history) ? history : [];
    } catch {
        return [];
    }
}

// Called when any transfer ends. Transfers nobody accepted don't count.
function recordTransfer(session) {
    if (session.startedAt === null) return;

    const completed = session.ended.state === "Completed";
    const moved = session.direction === "send"
        ? session.confirmedBytes
        : session.receivedBytes;

    const history = [
        ...getTransferHistory(),
        {
            at: session.startedAt,
            direction: session.direction,
            device: session.peerName || "Unknown device",
            files: session.fileCount,
            bytes: completed ? session.totalBytes : moved,
            ms: session.activeMs,
            state: session.ended.state
        }
    ];

    try {
        localStorage.setItem(
            HISTORY_KEY,
            JSON.stringify(history.slice(-MAX_HISTORY))
        );
    } catch (error) {
        // A full or blocked storage must not disturb the transfer itself.
        console.error("Could not save the transfer history:", error);
    }

    if (analyticsDialog.open) {
        renderAnalytics();
    }
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);

    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;

    return element;
}

function sumBytes(transfers, direction) {
    return transfers
        .filter(transfer => transfer.direction === direction)
        .reduce((sum, transfer) => sum + transfer.bytes, 0);
}

function getSpeed({ bytes, ms }) {
    return bytes / Math.max(ms, 1) * 1000;
}

function formatSpeed(bytesPerSecond) {
    return (bytesPerSecond / 1024 / 1024).toFixed(1) + " MiB/s";
}

function createTiles(history) {
    const timed = history.filter(({ bytes }) => bytes >= MIN_SPEED_BYTES);
    const completed = history.filter(({ state }) => state === "Completed");
    const average = {
        bytes: timed.reduce((sum, { bytes }) => sum + bytes, 0),
        ms: timed.reduce((sum, { ms }) => sum + ms, 0)
    };
    const tiles = createElement("dl", "analytics-tiles");

    [
        ["Sent", formatBytes(sumBytes(history, "send"))],
        ["Received", formatBytes(sumBytes(history, "receive"))],
        ["Completed", `${completed.length} of ${history.length}`],
        ["Average speed", timed.length ? formatSpeed(getSpeed(average)) : "–"],
        [
            "Fastest transfer",
            timed.length ? formatSpeed(Math.max(...timed.map(getSpeed))) : "–"
        ]
    ].forEach(([label, value]) => {
        const tile = createElement("div", "analytics-tile");

        tile.append(createElement("dt", "", label), createElement("dd", "", value));
        tiles.append(tile);
    });

    return tiles;
}

function getDailyTotals(history) {
    return Array.from({ length: CHART_DAYS }, (_, index) => {
        const start = new Date();

        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (CHART_DAYS - 1 - index));

        const end = new Date(start);

        end.setDate(end.getDate() + 1);

        const transfers = history.filter(({ at }) =>
            at >= start.getTime() && at < end.getTime()
        );

        return {
            label: start.toLocaleDateString(undefined, { weekday: "short" }),
            date: start.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
            sent: sumBytes(transfers, "send"),
            received: sumBytes(transfers, "receive")
        };
    });
}

function createChart(history) {
    const days = getDailyTotals(history);
    const highest = Math.max(...days.map(day => day.sent + day.received));
    const figure = createElement("figure", "analytics-chart");
    const legend = createElement("div", "chart-legend");
    const plot = createElement("div", "chart-plot");
    const detail = createElement("p", "chart-detail");
    const hint = highest > 0
        ? "Select a day to see its numbers."
        : "No transfers in the last 7 days.";

    [["sent", "Sent"], ["received", "Received"]].forEach(([type, text]) => {
        const entry = createElement("span", "", text);

        entry.prepend(createElement("i", `chart-key chart-${type}`));
        legend.append(entry);
    });

    days.forEach(day => {
        const total = day.sent + day.received;
        const summary =
            `${day.label} ${day.date}: ${formatBytes(day.sent)} sent, ` +
            `${formatBytes(day.received)} received`;
        const column = createElement("button", "chart-day");
        const stack = createElement("span", "chart-stack");

        column.type = "button";
        column.setAttribute("aria-label", summary);

        // Only the highest day is labeled. It gives the chart its scale.
        if (total > 0 && total === highest) {
            stack.append(createElement("span", "chart-value", formatBytes(total)));
        }

        ["received", "sent"].forEach(type => {
            if (day[type] === 0) return;

            const bar = createElement("span", `chart-bar chart-${type}`);

            bar.style.height = `${(day[type] / highest) * 100}%`;
            stack.append(bar);
        });

        column.append(stack, createElement("span", "chart-label", day.label));

        ["pointerenter", "focus"].forEach(event =>
            column.addEventListener(event, () => { detail.textContent = summary; })
        );
        ["pointerleave", "blur"].forEach(event =>
            column.addEventListener(event, () => { detail.textContent = hint; })
        );
        plot.append(column);
    });

    detail.textContent = hint;
    figure.append(
        createElement("figcaption", "", "Last 7 days"),
        legend,
        plot,
        detail
    );

    return figure;
}

function createRecentTable(history) {
    const wrapper = createElement("div", "analytics-table");
    const table = createElement("table");
    const head = createElement("tr");

    ["When", "Device", "Files", "Size", "Speed", "Result"].forEach(text => {
        const cell = createElement("th", "", text);

        cell.scope = "col";
        head.append(cell);
    });
    table.append(head);

    history.slice(-RECENT_TRANSFERS).reverse().forEach(transfer => {
        const row = createElement("tr");
        const when = new Date(transfer.at).toLocaleString(undefined, {
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit"
        });

        [
            when,
            (transfer.direction === "send" ? "To " : "From ") + transfer.device,
            transfer.files,
            formatBytes(transfer.bytes),
            transfer.bytes >= MIN_SPEED_BYTES ? formatSpeed(getSpeed(transfer)) : "–",
            transfer.state
        ].forEach(text => row.append(createElement("td", "", text)));
        table.append(row);
    });
    wrapper.append(table);

    return wrapper;
}

function renderAnalytics() {
    const history = getTransferHistory();

    clearAnalytics.hidden = history.length === 0;

    if (history.length === 0) {
        analyticsContent.replaceChildren(
            createElement("p", "", "No transfers yet. They appear here once you send or receive files.")
        );
        return;
    }

    analyticsContent.replaceChildren(
        createTiles(history),
        createChart(history),
        createElement("h3", "", "Recent transfers"),
        createRecentTable(history)
    );
}

document.getElementById("openAnalytics").addEventListener("click", () => {
    renderAnalytics();
    analyticsDialog.showModal();
});

clearAnalytics.addEventListener("click", () => {
    if (!confirm("Clear the transfer history on this device?")) return;

    localStorage.removeItem(HISTORY_KEY);
    renderAnalytics();
});
