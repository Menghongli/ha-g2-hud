# HA-G2 Bridge

Feeds the **HA HUD** app on Even Realities G2 glasses: live HUD pages and the dashboard widget.

## Options

| Option | Meaning |
|---|---|
| `access_key` | Key the phone app and widget use. Leave empty to auto-generate one; it is printed in the add-on **Log**. |
| `timezone` | e.g. `Asia/Shanghai`. Empty = container default (UTC). |
| `power_max` | Full-scale of the power gauge, in watts. |
| `allow_unlock` | Allow unlocking locks from the glasses. Off by default. |

No Home Assistant token is needed: the add-on uses the Supervisor API.

## Choosing entities (optional)

Everything is auto-discovered. To pick entities yourself, create
`/addon_configs/<this add-on>/ha-g2-bridge.json` with an `entities` block, same format as
`config.example.json` in the repository.

## HTTPS

The Even app only talks to HTTPS endpoints in packaged builds. Expose port 8787 through
Cloudflare Tunnel, Tailscale (`tailscale serve`), or your existing reverse proxy.
See `docs/SELF_HOSTING.md` in the repository.
