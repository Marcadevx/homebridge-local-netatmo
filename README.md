# Homebridge Local Netatmo

Bring a Netatmo Weather Station back into Apple Home while keeping the local HTTP API available to other apps. This Homebridge dynamic platform reads [Local-Netatmo](https://github.com/Marcadevx/Local-Netatmo) over HTTP. Only Local-Netatmo pairs with the station. The plugin needs no Netatmo account, Apple credentials or station pairing files.

**Beta · 0.1.0-beta.1** · Tested with simulated readings and Homebridge 1.11.4 and 2.6.0 on Node.js 24. Physical station, Apple Home pairing and real automations still need validation. See the [original feature request](https://github.com/Marcadevx/Local-Netatmo/issues/1).

## Before moving a station

If the station is already in Apple Home, record your automations and room assignments first. Moving it to Local-Netatmo can interrupt automations. Homebridge presents new accessories, so you may have to update or recreate existing rules. Consider testing the plugin with a separate Homebridge instance before relying on it.

1. Follow the [Local-Netatmo setup instructions](https://github.com/Marcadevx/Local-Netatmo#first-run) and verify that its `GET /api/readings` returns current data.
2. Confirm Homebridge can reach the API. Use the **API server** address, not the weather station's IP. An existing Local-Netatmo pairing can stay in place.
3. Install the plugin in Homebridge, then configure one platform for one API instance.

## Install the beta from source

Use Node.js 24 with npm and a supported Homebridge installation. The plugin is available here in source form. To build a local package and install it on a host using a global npm installation of Homebridge, run the following with the same npm prefix as Homebridge.

```sh
git clone https://github.com/Marcadevx/homebridge-local-netatmo.git
cd homebridge-local-netatmo
npm ci
npm test
npm pack
npm install -g ./homebridge-local-netatmo-0.1.0-beta.1.tgz
```

For an isolated installation, build the archive on a development machine and install it in the Homebridge plugin directory using the package manager for that installation. Installing globally on the host will not install a plugin inside a container. For development, use `npm run build` followed by `homebridge -P "$PWD" -U /path/to/test-storage` with a separate test configuration.

## Configure

Use the Homebridge settings form or add this **one object** to the existing `platforms` array in `config.json`.

```json
{
  "platform": "LocalNetatmo",
  "name": "Local Netatmo",
  "baseUrl": "http://127.0.0.1:3000",
  "pollInterval": 30
}
```

| Setting | Meaning |
| --- | --- |
| `baseUrl` | Local-Netatmo HTTP(S) base URL, without `/api/readings`. Loopback works only when the API and Homebridge share a network namespace. |
| `apiToken` | Set this to the adapter's `API_TOKEN` if enabled. Omit the `Bearer` prefix. Required for the adapter's LAN mode. |
| `pollInterval` | Seconds after each completed request before the next poll. Default 30, range 10–3600. |

Keep the API private. Plain HTTP sends the bearer token in clear text. Prefer loopback or HTTPS when crossing networks. Protect the Homebridge configuration and backups. Never paste tokens, setup codes, pairing files or real accessory dumps into issues.

Restart Homebridge. If its bridge is already paired to Apple Home, the sensors should appear there. Otherwise pair the Homebridge bridge using its own setup code. If using a separate child bridge, pair that bridge too.

## Sensors and automations

| Source module | Apple Home services when reported |
| --- | --- |
| Indoor and additional indoor | Temperature, humidity, air quality, CO₂ level and detected state, battery where available |
| Outdoor | Temperature, humidity, battery level, low battery and charging state where available |

The station supplies the CO₂ detected state. The plugin does not invent a ppm threshold. Pressure, noise, wind and rain are unavailable in the source API. Modules reporting only battery information are skipped.

Polling begins at startup and continues while the Home app is closed. A temperature change updates the HomeKit characteristic, so a home hub can evaluate automations. The plugin does not operate a fan itself. For a first test, use a noncritical device, with separate rules for rising above 25 °C and falling below 23 °C. Verify both directions before relying on the automation.

- Local-Netatmo caches reads for 30 seconds by default. Faster polling cannot force a new physical measurement. Changes between polls can be missed.
- An unavailable API, failed reading or missing module causes affected characteristics to report a communication error. The next valid read restores them. There is no substitute zero or automatic fan shutoff.
- The plugin checks the adapter's `readAt` against a two-minute window. Keep both clocks synchronized and the adapter cache TTL below two minutes. This check cannot detect stale physical measurements inside the station.
- Accessory IDs and service IDs preserve associations across restarts and renames. A station reset or module change may alter these IDs. Absent accessories are retained to avoid breaking automations. Remove permanently retired accessories from the Homebridge cache only after checking which rules use them.

## Troubleshooting and testing

| Symptom | Check |
| --- | --- |
| HTTP 401 | Verify `apiToken` against the adapter configuration. |
| HTTP 502 or 503 | Check the adapter's station connectivity and saved pairing. |
| No readings | Check the base URL from inside Homebridge, TLS trust, clock skew and the [API contract](https://github.com/Marcadevx/Local-Netatmo/blob/main/docs/api.md). Redirects are refused. |
| Sensors visible but no automation | Verify the correct bridged sensor, home hub and threshold crossing. Allow for the station update cycle and polling interval. |

Run `npm test` to compile TypeScript and exercise the plugin with the installed Homebridge and synthetic data. For hardware validation, compare indoor and outdoor readings with the API, restart Homebridge and confirm no duplicate accessories, test both temperature crossings, then disconnect and restore the API. Report the Homebridge and Node.js versions and sanitized observations in [Issues](https://github.com/Marcadevx/homebridge-local-netatmo/issues).

MIT licensed. Independent community project.
