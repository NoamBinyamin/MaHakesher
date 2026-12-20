# Ma Hakesher — Radio Frequency & Mission Management

A web platform for managing radio devices, frequencies and operational missions across a multi-sector deployment. It replaces disconnected spreadsheets with a single shared source of truth: every device, frequency and mission is visible to the whole team, validated on entry and recorded in a full change history.

![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES2020-F7DF1E?logo=javascript&logoColor=black)
![Dependencies](https://img.shields.io/badge/server%20dependencies-none-success)

![Deployment overview](docs/screenshots/overview.png)

## The Problem

The deployment was previously tracked in local spreadsheets. Hundreds of devices across many sectors and sites had no central view, each device carried both a current and a standby configuration, and mission allocation was done by hand. Frequency conflicts went unnoticed, and there was no record of who changed what.

## Features

- **Deployment overview** — every sector, site and device in one table, with current and standby states side by side, inline editing, one-click state swap, owner color-coding and automatic detection of duplicate frequencies within a site.
- **Mission planning** — define requirements (band, site or sector, frequency, role) and let the system allocate available devices automatically, reporting what could not be fulfilled. Requirements can be imported from Excel.
- **Timeline** — a Gantt view of all missions to spot overlaps and load peaks, with date annotations.
- **Link dictionary** — maps frequencies to operational link names, with autocomplete in every frequency field and bulk Excel import.
- **Site map** — an offline schematic map of sites by UTM coordinates, with an optional calibrated background image.
- **Search & analytics** — live search across all fields, filters by state, mission and status, and a dashboard of device health, mission coverage and per-site utilization.
- **Change history** — every create, update and delete is logged with the user, timestamp and a field-level before/after comparison.
- **Administration** — owners, device types, frequency bands (range and step), users and roles are all managed from the UI.
- **Collaboration** — changes reach all connected users within 10 seconds. Hebrew and English interface, dark mode, JSON backup and one-click rollback.

| Missions | Timeline |
|---|---|
| ![Missions](docs/screenshots/missions.png) | ![Timeline](docs/screenshots/timeline.png) |
| **Analytics** | **History** |
| ![Summary](docs/screenshots/summary.png) | ![History](docs/screenshots/history.png) |

## Architecture

A two-tier monolith: one Python process serves the static frontend and a JSON API. The frontend is a single-page application in plain JavaScript, with no framework and no build step. Data is stored as JSON files next to the server.

```mermaid
flowchart LR
    subgraph Browser["Browser — Vanilla JS SPA"]
        UI["Tabs & modals"] --> API["api.js"]
        Sync["sync.js<br/>polls every 10s"] --> API
    end
    subgraph Server["server.py — Python standard library"]
        Router["Router"] --> Auth["Auth + RBAC"] --> Handlers["Validation & handlers"]
    end
    subgraph Disk
        Data[("data.json · mapping.json")]
        Users[("users.json · sessions.json")]
        Log[("audit.log")]
    end
    API -- "HTTP + JSON" --> Router
    Handlers --> Data
    Handlers --> Log
    Auth --> Users
```

- **No dependencies.** The server uses only the Python standard library and runs anywhere Python is installed, including closed networks.
- **Safe writes.** Every save writes to a temporary file and atomically replaces the original, so a crash cannot corrupt data. Imports take a snapshot first and can be rolled back.
- **Validated input.** The client validates for usability; the server re-validates every write (band range, frequency step) and enforces permissions.
- **Simple sync.** Clients poll a version endpoint and reload only when data has changed.
- **Audit trail.** `audit.log` is an append-only JSON Lines file that powers both the History tab and live-sync notifications.

## Roles & Permissions

| | Admin | User | Viewer |
|---|:---:|:---:|:---:|
| View deployment, analytics and history | ✓ | ✓ | ✓ |
| Create, edit and archive missions | All owners | Own owner | — |
| Allocate, start and end missions | ✓ | — | — |
| Edit deployment, dictionary and configuration | ✓ | — | — |
| Manage users | ✓ | — | — |

Viewers do not need an account. Sessions expire after 8 hours of inactivity, passwords are stored as salted hashes, and login is locked for 5 minutes after 5 failed attempts.

## Getting Started

Requires Python 3.11 or later. No packages to install.

```bash
git clone https://github.com/NoamBinyamin/MaHakesher.git
cd MaHakesher
python3 server.py
```

Open `http://localhost:8000`. Set the `PORT` environment variable to use a different port.

On first run, the server creates an `admin` account and prints its initial password to the console. Change it from **Preferences → Users** after logging in.

For deployment, the repository includes `render.yaml` and a `Procfile`. Data is stored on the local filesystem, so use a host with persistent storage.

## Project Structure

```
server.py              HTTP server, JSON API, auth, validation, audit log
frontend/
├── index.html         App shell
├── app.js             Bootstrapping
├── styles.css
└── js/
    ├── api.js         HTTP client
    ├── sync.js        Live sync
    ├── auth.js        Login and roles
    ├── i18n.js        Hebrew / English strings
    ├── modals/        Editors for radios, sites, sectors, missions, links
    └── tabs/          One module per tab
```

## Roadmap

- Automated tests (pytest and Playwright) in CI
- Migration to SQLite or PostgreSQL with optimistic locking
- Server-Sent Events in place of polling
- Bundled frontend libraries for fully offline use
