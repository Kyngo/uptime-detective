# Telegram bot logo

Logo concepts for the Uptime Detective Telegram bot. All assets are generated
programmatically with [Pillow](https://python-pillow.org/) (`generate_logos.py`);
no AI image-generation model is involved, and every asset is reproducible.

## Recommended: A · Pulse Lens

A magnifying glass (detective) with a heartbeat line inside the lens (uptime),
in the dashboard brand blue with the emerald "up" status colour.

| File | Use |
|------|-----|
| `logo-a-pulse-lens-512.png` | **Bot profile photo** (BotFather) |
| `logo-a-pulse-lens-1024.png` | Master / store listings |
| `logo-a-pulse-lens-256.png`, `-128.png`, `-64.png` | Small avatars, docs, README |
| `logo-a-pulse-lens.svg` | Editable vector source |

Alternatives: `logo-b-shield-pulse` (shield = reliability) and
`logo-c-minimal-light` (light background variant of A).

## Set it as the bot profile photo

1. Open Telegram and start a chat with [@BotFather](https://t.me/BotFather).
2. Send `/mybots`, pick your Uptime Detective bot, then **Edit Bot → Edit Botpic**
   (`/setuserpic`).
3. Send `logo-a-pulse-lens-512.png`.

Telegram displays bot avatars as a circle; the handle length and margins are
tuned so nothing important is cut by the circular crop (see
`preview-circle-crop.png`).

## Design details

- Canvas: 1024 × 1024 px, square; the mark stays inside a 512 px radius circle.
- Palette: brand blue `#338dff` / `#1b6df5` (dashboard `primary`), deep navy
  `#0a101f` → `#142757`, status emerald `#34d399` / `#10b981`.
- No text: an icon-only mark stays legible at 48–64 px in the chat list.
- The same image can be reused as the bot's **Main Mini App** icon in BotFather.

## Regenerate / tweak

```bash
cd branding/telegram-bot
python3 generate_logos.py   # requires Pillow
```

Geometry, colours and preview sheets live in `generate_logos.py`; edit the
constants there (or the `.svg` files) to produce new variants.
