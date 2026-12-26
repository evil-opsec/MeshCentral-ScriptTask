# ScriptTask for MeshCentral (extended)

Run and schedule PowerShell, BAT and Bash scripts on your devices. Based on
[ryanblenis/MeshCentral-ScriptTask](https://github.com/ryanblenis/MeshCentral-ScriptTask) (Apache-2.0).

## What's new in 0.1.0
- UI that follows MeshCentral's classic and modern interfaces, including dark mode.
- Opens from a device's **Plugins** tab and from **My Server > Plugins**.
- Schedules target device groups, tags, devices or all devices. Membership is checked at every run.
- Intervals such as `15m`, `6h`, `12hr`, `1d 12h`; set times of day on chosen weekdays; once per device.
- **OS bundles**: one item that runs a different file on Windows, Linux/BSD and macOS.
- Run now on many devices, pause/resume schedules, cancel pending jobs, show full output.
- Permission checks (see below).

## Install
**Manual (no GitHub needed):** copy this folder to `meshcentral-data/plugins/scripttask`, add the
following to `settings` in `config.json`, and restart MeshCentral:

    "plugins": { "enabled": true, "list": ["scripttask"] }

**From the UI:** push this folder to your own GitHub repository, replace `YOUR_GITHUB_USER` in
`config.json`, then use **My Server > Plugins > Download plugin** with the raw URL of `config.json`.

## Upgrading from the original plugin
Back up your data first (`meshcentral-data/plugin-scripttask.db`, or the `plugin_scripttask`
MongoDB collection). Scripts, variables and history are kept. Old per-device schedules are converted
automatically; delete and recreate them if you want one schedule per group or tag.
Refresh the browser after upgrading. Agents pick up the new module when they reconnect.

## Permissions
- Running and scheduling needs **Remote Commands** rights on the device.
- A schedule runs with its owner's rights. Only the owner or a site administrator can change it.
- Changing the script library or global/script variables needs site administrator, or the
  **Edit script library** permission (My Server > Plugins > Permissions).

## Notes
- All library users can see all scripts; do not put secrets in them.
- "At set times" uses the time zone of the browser that saved the schedule.
- Finished jobs are deleted after 90 days.

## Tests
    node --test test/schedule.test.js
