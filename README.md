# NitroDisplay

A Vencord user plugin that puts two badges in Discord's left sidebar:

- next to **Nitro** — days left on your subscription, as `40 天`
- next to **商店 / Shop** — your Orbs balance, as `3770 點`

Both refresh on a timer, whenever the window regains focus, and — for Orbs — the
moment the balance changes, so spending or earning Orbs updates the badge right away.

## Requirements

- Node.js 18+ and pnpm (`corepack enable pnpm`)
- Git

Vencord user plugins are compiled into Vencord itself, so installing one means
building Vencord from source. There is no drop-in file format for them.

## Install

```bash
git clone https://github.com/Vendicated/Vencord
cd Vencord
pnpm i

git clone https://github.com/Andy-0614/nitroDisplay src/userplugins/nitroDisplay

pnpm build
pnpm inject
```

`pnpm inject` asks which Discord branch to patch, and needs Discord fully closed
first — quit it from the system tray, not just the window. Then start Discord and
enable **NitroDisplay** under Settings → Vencord → Plugins.

While developing, `pnpm watch` rebuilds on save; `Ctrl+R` in Discord reloads it.

## Updating

```bash
cd Vencord
git pull
git -C src/userplugins/nitroDisplay pull
pnpm build
```

Re-injecting is only needed if Vencord's installer itself changed.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| `showNitro` | on | Badge next to the Nitro entry |
| `showOrbs` | on | Badge next to the Shop entry |
| `nitroFormat` | `40 天` | Also `剩 40 天`, or the expiry date |
| `urgentThreshold` | 7 | Days below which the Nitro badge turns red; 0 disables |
| `inlinePlacement` | off | Sit beside the label instead of hugging the right edge |
| `refreshMinutes` | 15 | Also refetches whenever the window regains focus |

QuickCSS can restyle the badges without a rebuild:

```css
.vc-nd-badge { background: transparent; font-size: 11px; }
.vc-nd-badge.vc-nd-orbs { color: #ffd93d; }
```

## How it works

**Nitro days** come from `GET /users/@me/billing/subscriptions`. Subscriptions whose
`current_period_end` is already past are ignored; an active subscription whose
`items[].plan_id` is a known Nitro plan wins, otherwise the latest future period end
is used. If the account has no `premiumType`, no request is made and no badge appears.

**Orbs** are held internally as a *virtual currency*, which is why nothing named after
Orbs carries the balance. The plugin reads `VirtualCurrencyStore.getCurrentBalance()`
and falls back to `GET /users/@me/virtual-currency/balance`, which responds with
`{ "balance": 3770 }`. It also subscribes to `VIRTUAL_CURRENCY_BALANCE_FETCH_SUCCESS`,
`VIRTUAL_CURRENCY_BALANCE_UPDATE` and `VIRTUAL_CURRENCY_REDEEM_SUCCESS`, so the badge
follows the balance without polling for it.

**Rendering** uses plain DOM nodes appended to the sidebar anchors rather than a webpack
patch, because Discord renames that module often. Links are matched on `href` first
(`/store`, `/nitro`, `/premium` for Nitro; `/shop` for the Shop) and on label text as a
fallback, so the plugin survives class-name churn and a language change. A throttled
`MutationObserver` re-attaches the badges whenever React re-renders over them.

## Troubleshooting

**No Nitro badge.** Expected when the account has no Nitro. Otherwise check the console
for `[NitroDisplay]`. If it is missing only for you, your plan id may not be in
`NITRO_PLAN_IDS` — the latest-future-period fallback should still cover it, so open an
issue with the `plan_id` and it can be added.

**No Orbs badge.** Discord may have moved the balance again. `probes/` holds the console
scripts that located it: paste `probe3.js` into DevTools (Ctrl+Shift+I → Console) and it
writes a JSON report of every virtual-currency store, action type and route it can find.
`probe.js` and `probe2.js` cast a wider net if that turns up empty.

**Nothing in the console.** The ConsoleJanitor plugin can hide warnings; disable it while
debugging.

**Badge in the wrong place.** Turn on `inlinePlacement`, or override
`.vc-nd-badge { margin-left: … }` in QuickCSS.

## Notes

The reports those probe scripts generate contain your own subscription dates and Orbs
balance. `.gitignore` keeps `orbs-probe*.json` out of the repository — do not commit or
share those files.

## License

GPL-3.0-or-later, matching Vencord.
