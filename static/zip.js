// A small ZIP writer. Files are stored as they are, so the ZIP is made of
// references to them and only a small piece of a file is in memory at a time.

const ZIP_READ_BYTES = 4 * 1024 * 1024;
const ZIP_MAX_FILES = 65535;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;

    for (let bit = 0; bit < 8; bit++) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }

    return value >>> 0;
});

function updateCrc(crc, bytes) {
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    }

    return crc;
}

// Two selected files can have the same name. Neither may replace the other.
function getZipEntries(files) {
    const encoder = new TextEncoder();
    const used = new Set();

    return files.map(file => {
        const path = file.webkitRelativePath || file.name;
        const dot = path.lastIndexOf(".");
        const end = dot > path.lastIndexOf("/") + 1 ? dot : path.length;
        let name = path;

        for (let number = 2; used.has(name); number++) {
            name = `${path.slice(0, end)} (${number})${path.slice(end)}`;
        }

        used.add(name);

        return { file, name: encoder.encode(name) };
    });
}

// The exact size of the ZIP that createZip makes.
function getZipSize(files) {
    return getZipEntries(files).reduce(
        (size, { file, name }) => size + 30 + 46 + 2 * name.length + file.size,
        22
    );
}

// Builds one record from [bytes, value] pairs, followed by the name.
function zipRecord(fields, name = new Uint8Array(0)) {
    const length = fields.reduce((sum, [bytes]) => sum + bytes, 0);
    const record = new Uint8Array(length + name.length);
    const view = new DataView(record.buffer);
    let offset = 0;

    fields.forEach(([bytes, value]) => {
        if (bytes === 2) view.setUint16(offset, value, true);
        else view.setUint32(offset, value, true);

        offset += bytes;
    });
    record.set(name, length);

    return record;
}

async function getCrc(file, onRead) {
    let crc = 0xffffffff;

    for (let offset = 0; offset < file.size; offset += ZIP_READ_BYTES) {
        const piece = await file.slice(offset, offset + ZIP_READ_BYTES).arrayBuffer();

        crc = updateCrc(crc, new Uint8Array(piece));
        onRead(piece.byteLength);
    }

    return (crc ^ 0xffffffff) >>> 0;
}

function getZipTime(milliseconds) {
    const date = new Date(milliseconds);
    const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);

    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
}

// onRead is told how many bytes were read. It can throw to stop the work.
async function createZip(files, onRead) {
    const parts = [];
    const directory = [];
    let offset = 0;

    for (const { file, name } of getZipEntries(files)) {
        const { time, date } = getZipTime(file.lastModified);
        const crc = await getCrc(file, onRead);
        // Names are UTF-8 (0x0800). The same fields are in both records.
        const shared = [
            [2, 20], [2, 0x0800], [2, 0], [2, time], [2, date],
            [4, crc], [4, file.size], [4, file.size], [2, name.length], [2, 0]
        ];
        const header = zipRecord([[4, 0x04034b50], ...shared], name);

        parts.push(header, file);
        directory.push(zipRecord(
            [[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]],
            name
        ));
        offset += header.length + file.size;
    }

    const directorySize = directory.reduce((sum, record) => sum + record.length, 0);
    const end = zipRecord([
        [4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length],
        [4, directorySize], [4, offset], [2, 0]
    ]);

    return new Blob([...parts, ...directory, end], { type: "application/zip" });
}
