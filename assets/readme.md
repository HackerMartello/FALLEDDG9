# Koshan EDD strumming controller

## Architecture

The Uno Q's Linux-side Python app advertises a BLE GATT peripheral. A browser-based website connects to it and sends commands. The Arduino sketch is only a responsive servo driver: it accepts angle/speed targets and ramps the servos to those positions. The default strum sequence is run by the Python app after a single `rN` command, so the browser does not need to send each motion over Bluetooth.

The BLE device name is `Koshan_EDD_{UUID}`. The UUID is generated once and stored under `~/.config/koshan-edd/device-uuid`, so it remains stable when the app restarts. BLE advertising packets are limited in size, so BlueZ may shorten the name in advertisements; the `Koshan_EDD_` prefix remains available for discovery.

## Browser app

Open [the web app](../python/web/index.html) from a secure origin. `localhost` is considered secure for local development; a phone connecting to a website hosted elsewhere needs HTTPS. Web Bluetooth is currently available in Chromium-based browsers, not all browsers.

For a computer-only smoke test from the project root, run `python -m http.server 8000 --directory python\web` and open `http://localhost:8000`. That static page is only the client; the Python BLE peripheral/control API runs on the Uno Q, and the phone communicates directly with the Uno Q over Bluetooth.

On the first visit, tap **Connect Bluetooth** and select the `Koshan_EDD_...` device. Browsers require this user gesture and permission before a site can connect. On later visits, the page asks the browser for previously approved devices and reconnects automatically when supported.

## BLE API

All commands are UTF-8 JSON written to the command characteristic:

- Service UUID: `91f9b245-e1ba-4fb9-8cfe-5f492c6b7a01`
- Command characteristic: `91f9b245-e1ba-4fb9-8cfe-5f492c6b7a02`
- Status characteristic (read/notify): `91f9b245-e1ba-4fb9-8cfe-5f492c6b7a03`

Move either motor to an angle at a requested speed in degrees per second:

```json
{"type":"move","motor":"main","angle":155,"speed":600}
```

`motor` is `main` or `micro`; `angle` is an integer from 0 to 180; `speed` is an integer from 1 to 720 degrees/second.

Run the default strum sequence three times:

```json
{"type":"strum","code":"r3"}
```

The supported count is 1–100. The default pattern starts at micro 140° / main 20°, then repeats main 155°, micro 100°, main 20°, and micro 140° with the original sequence timings. Status updates are sent through the status characteristic.

The Uno Q Linux app requires BlueZ and the Python dependency in [requirements.txt](../python/requirements.txt). Compile and upload [sketch.ino](../sketch/sketch.ino) separately; the sketch no longer starts a strum sequence at boot or parses motor commands from the monitor.
