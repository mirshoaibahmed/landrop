# Included libraries

LANDrop serves these itself, so pages don't load code from other websites.

| File | Package | Version | License |
| --- | --- | --- | --- |
| `socket.io.min.js` | socket.io-client | 4.7.5 | MIT |
| `jszip.min.js` | jszip | 3.10.1 | MIT |
| `qrcode.js` | qrcode-generator | 2.0.4 | MIT |
| `streamsaver/` | streamsaver | 2.0.6 | MIT |

`streamsaver/mitm.html` has one change: it only accepts messages from LANDrop's
own pages. Keep that change when updating it.
