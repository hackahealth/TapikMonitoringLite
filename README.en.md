# TAPIK Lite — Local Inverter Monitoring

**[فارسی](README.md) · English**

**The free, lightweight edition of the TAPIK Solar Plant Monitoring System**

TAPIK Lite is split off from the main TAPIK monitoring system (Tose'e Energy Paydar Yaran Kahroba) and takes its device-reading core from that system.
It does one thing: **it reads the plant's inverters on the local network and shows their values.**
It needs no cloud account, no licence and no internet connection.

---

## Features

| | |
|---|---|
| 🔌 **Connection** | Modbus TCP, or Modbus RTU through an RS485-to-Ethernet converter |
| 🛡️ **Safe** | Read-only (function codes 3 and 4); it never writes anything to an inverter |
| 📊 **Dashboard** | Total power, today's energy, live status of every inverter (Persian UI) |
| 📈 **Charts** | Any parameter, from 24 hours to one year; CSV export |
| 💾 **Storage** | One record per minute (average of the polls), kept for two years |
| 📴 **Offline** | Everything ships in the package: no CDN, no external fonts |
| 🔑 **Simple** | One local password; no users or roles |

### Ready-made inverter maps

Huawei SUN2000 · Huawei SmartLogger 3000 · Sungrow SG (string and central) · Growatt · SMA Sunny Tripower / Sunny Boy ·
SunSpec 103 (Fronius, SolarEdge, ABB, Delta) · Fronius Symo / Eco · KACO blueplanet · Deye / Sunsynk · GoodWe · Solis / Ginlong · KOSTAL

---

## Quick start

Requires **Node.js 22.5 or newer** ([nodejs.org](https://nodejs.org)).

1. Download the repository (Code → Download ZIP) and unzip it.
2. Run it:
   - Windows: double-click `START.bat`.
   - Linux / macOS: `./start.sh`
3. Open `http://localhost:9190` in a browser.
4. On first run, set a password.
5. Go to the **Inverters** tab and enter the model, IP address, port (usually 502) and Unit ID.

Live values appear on the **Monitoring** tab a few seconds later.

---

## Settings (optional)

Set these as environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `9190` | Web port |
| `HOST` | `0.0.0.0` | Set to `127.0.0.1` to allow access from this computer only |
| `DATA_DIR` | `./data` | Database location |
| `POLL_S` | `5` | Polling interval (seconds) |
| `RECORD_S` | `60` | Recording interval (seconds) |
| `RETENTION_DAYS` | `730` | Older data is deleted |
| `LITE_UPDATE_CHECK` | `1` | `0` turns off the automatic check for a new version on GitHub |
| `LITE_UPDATE_HOURS` | `12` | Hours between update checks |

**Updates:** every 12 hours the app looks at the latest Release of this repository on GitHub and shows a new version at the
top of the page (no account or token; only the version number is read). In Settings → "به‌روزرسانی از GitHub", enter your
password to download that Release's `tapik-lite-<version>.zip`, check it against the published SHA-256 and install it. Only
program files change, never the `data` folder; the previous files are kept in `data/update-backup/`. When started with
`start.sh` or `START.bat`, the app restarts by itself.

> ⚠️ The app has no HTTPS. Run it only on a trusted internal network and never expose its port to the internet.

---

## Lite or the full edition?

| | Lite | Full TAPIK edition |
|---|:---:|:---:|
| Live inverter monitoring and charts | ✅ | ✅ |
| Meters, weather stations, batteries, DC boxes | — | ✅ |
| Alarms, SMS, Bale, email | — | ✅ |
| PR, soiling, forecasting, official reports | — | ✅ |
| Maintenance (PM/CM), inventory, checklists | — | ✅ |
| Multiple plants, users and roles | — | ✅ |
| Central server and remote access | — | ✅ |
| TAPIK support | — | ✅ |

For the full edition, contact **TAPIK**.

---

## Development

```bash
npm install
npm test
```

The `src/shared/` folder is copied from the main edition. Make changes to those files in the main edition, not here.

## License

MIT, see [`LICENSE`](LICENSE).
