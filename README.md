# Uptime Detective

<img src="client/public/uptime-detective.png" width="64" height="64" alt="Uptime Detective logo">

A self-hosted uptime monitoring system built with Vue 3 and Express.js. Monitor your services via HTTP, ICMP, DNS, TLS, TCP, and heartbeat checks with real-time dashboards, alerting, and public status pages.

![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)
![Node](https://img.shields.io/badge/node-24-green.svg)
![TypeScript](https://img.shields.io/badge/typescript-5.7-blue.svg)
![License](https://img.shields.io/badge/license-MIT-blue.svg)

## Features

- **6 Monitor Types** — HTTP(S), ICMP Ping, DNS, TLS/SSL, TCP Port, Heartbeat (push)
- **Real-time Dashboard** — Live status updates via WebSocket (Socket.IO)
- **Response Time Charts** — Chart.js graphs with selectable timeframes (1h, 6h, 24h, 7d, 30d)
- **Incident Tracking** — Auto-created on downtime, auto-resolved on recovery
- **Confirmation Thresholds** — Per-monitor failure/recovery thresholds prevent single-error alert flapping
- **Public Status Pages** — Customizable pages with 90-day uptime bars
- **Notifications** — Webhook, Email (SMTP), Slack, Discord, Telegram
- **Telegram Bot Control** — Two-way bot: status, add/edit/remove/pause/resume monitors, mutes, allow list, and the dashboard as a Telegram Mini App
- **Maintenance Windows** — Suppress alerts during planned downtime
- **Dark Mode** — System preference detection + manual toggle
- **REST API** — Token-authenticated CRUD for all resources
- **Docker Ready** — Single container, multi-stage build, hardened security

## Quick Start

### Development

```bash
git clone <repo-url> uptime-detective
cd uptime-detective
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:5173 and enter the setup code from the server startup output to create your admin account. Set `SETUP_TOKEN` to supply your own code.

Optional: control the instance from Telegram by adding a bot token in **Settings → Telegram Bot** (or `TELEGRAM_BOT_TOKEN`). See [Telegram Bot](docs/telegram.md).

### Docker (Production)

```bash
JWT_SECRET=$(openssl rand -base64 32) docker compose up --build -d
```

Open http://localhost:3300. For first-run setup, use the code from `docker compose logs uptime-detective` or your configured `SETUP_TOKEN`.

## Architecture

```mermaid
graph LR
    subgraph Client
        A[Vue 3 SPA<br/>Dashboard]
        B[Public Status<br/>Pages]
    end

    subgraph Server["Express.js API"]
        C[Interval Scheduler]
        D[Check Engine<br/>HTTP / ICMP / DNS / TLS / TCP]
        E[Notifiers<br/>Webhook / Email / Slack / Discord / Telegram]
        F[(SQLite<br/>WAL mode)]
        C --> D
        D --> F
        D --> E
    end

    A <-->|WebSocket + REST| Server
    B -->|REST| Server
```

## Documentation

| Document | Description |
|----------|-------------|
| [Architecture](docs/architecture.md) | System design, tech stack, check engine flow, status transitions |
| [API Reference](docs/api.md) | Full REST API documentation with examples |
| [Monitors](docs/monitors.md) | Monitor types, configuration, heartbeat usage |
| [Notifications](docs/notifications.md) | Notification channels, triggers, maintenance windows |
| [Telegram Bot](docs/telegram.md) | Bot setup, commands, allow list, mutes, Mini App |
| [Configuration](docs/configuration.md) | Environment variables, security settings |
| [Deployment](docs/deployment.md) | Docker, reverse proxy, systemd, backups |
| [Development](docs/development.md) | Local setup, project structure, scripts |
| [Database](docs/database.md) | Schema, migrations, data retention, size estimates |

## License

MIT
