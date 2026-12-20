# Ma Hakesher — Radio Frequency & Mission Management

A web platform for managing radio devices, frequencies and operational missions across a multi-sector deployment. It replaces disconnected spreadsheets with one shared source of truth: every device, frequency assignment and mission is visible to the whole team, validated on entry and recorded in a full change history.

![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES2020-F7DF1E?logo=javascript&logoColor=black)
![Dependencies](https://img.shields.io/badge/server%20dependencies-none-success)

![Deployment overview](docs/screenshots/overview.png)

---

## Table of Contents

- [The Problem](#the-problem)
- [Screenshots](#screenshots)
- [Features](#features)
- [Architecture](#architecture)
- [Data Model](#data-model)
- [Mission Lifecycle](#mission-lifecycle)
- [Roles & Permissions](#roles--permissions)
- [Getting Started](#getting-started)
- [Deployment](#deployment)
- [Project Structure](#project-structure)
- [Data Storage & Backup](#data-storage--backup)
- [Roadmap](#roadmap)

---

## The Problem

Managing radio frequencies across a large deployment is complex and unforgiving of mistakes. Before this system, the deployment was tracked in local spreadsheets, which led to:

| Challenge | Impact |
|---|---|
| **No central view** | Hundreds of devices spread across many sectors and sites, with no single place to see the full picture. |
| **Two states per device** | Every device carries both a *current* and a *standby* configuration, doubling the tracking effort. |
| **Manual mission allocation** | Each mission needs specific devices on specific frequencies. Finding free, compatible devices by hand is slow and error-prone. |
| **Frequency conflicts** | Duplicate frequencies at the same site went unnoticed until they caused interference. |
| **No accountability** | There was no record of who changed what and when, so configuration changes left no trace. |

Ma Hakesher addresses each of these with a centralized, validated and audited interface that all users share in near real time.

---

## Screenshots

> Shown in the English interface with demo data.

| Mission management | Mission timeline |
|---|---|
| ![Missions](docs/screenshots/missions.png) | ![Timeline](docs/screenshots/timeline.png) |
| **Summary & analytics** | **Change history** |
| ![Summary](docs/screenshots/summary.png) | ![History](docs/screenshots/history.png) |

---

## Features

### Deployment Overview
The main screen shows every sector, site and device in a single table, with the current and standby configuration side by side.

- **Inline editing:** double-click any editable cell (frequency, owner, mission, role, status, notes). Press Enter to save or Escape to cancel.
- **Conflict detection:** frequencies repeated within the same site are highlighted automatically.
- **Frequency / link view:** toggle between raw frequency values and their operational link names.
- **State swap:** one click swaps a device's current and standby configurations.
- **Owner color-coding:** each owner has its own color, applied to rows, tags, charts and missions.

### Mission Planning & Automatic Allocation
- Define a mission as a list of requirements: frequency band, site or sector, frequency and role.
- **Automatic allocation:** the system searches the current deployment for available, compatible devices and reports exactly what was allocated and what could not be fulfilled.
- **Excel import** of mission requirements, which saves manual entry and reduces errors.
- Detects **surplus devices** (more allocated than required) and flags **owner mismatches** between a mission and its frequencies.
- **Live allocation tracking** shows how many devices each mission holds and where shortages exist.

### Timeline
A Gantt view of all missions on one time axis. Bar length shows duration and color shows the owner, so overlaps and load peaks are visible at a glance. Users can add annotations directly on the timeline.

### Link Dictionary
- Maps numeric frequencies to operational link names.
- **Autocomplete:** type a link name in any frequency field and the matching frequency is suggested.
- **Bulk Excel import** of hundreds of links, with automatic band detection and owner validation.

### Owner Frequencies
A focused view per owner. Their frequencies are grouped by band, and each frequency shows the missions and roles it is assigned to.

### Site Map
A schematic, fully offline map that plots sites by their UTM coordinates. It supports pan and zoom, placing a site by clicking the map, and an optional custom background image calibrated with two reference points.

### Search & Analytics
- **Live search** across frequency, owner, mission, device type and notes at the same time, with actions available directly from the results.
- **Filters** by allocation state (current / standby), mission and device status.
- **Dashboard:** totals, a device health chart, mission coverage, per-band utilization and a per-site and per-sector utilization table.

### Change History
Every create, update and delete is recorded with the user, a timestamp and a field-level before/after comparison. The history can be filtered by entity type.

### Configuration from the UI
Admins manage everything from the interface, with no config files to edit:

- **Owners** with light-mode and dark-mode colors
- **Device types** and the frequency band each one belongs to
- **Frequency bands** with range, decimal precision and step size, used to validate every frequency field
- **Users**, roles, owner assignment and password resets
- **Map background** image and its calibration

### Everyday Usability
- Live sync between users within 10 seconds, with a notification naming who made the change
- Hebrew and English interface
- Dark and light themes
- Full JSON backup export and import, with one-click rollback
- Keyboard shortcuts and a built-in "What's New" changelog

---

## Architecture

The system is a two-tier monolith. One Python process serves both the static frontend and a JSON API. The frontend is a single-page application written in plain JavaScript, with no framework and no build step. Data is stored as JSON files on disk next to the server.

```mermaid
flowchart LR
    subgraph Browser["Browser (Vanilla JS SPA)"]
        UI["Tabs & modals"] --> State["appState<br/>(in-memory data)"]
        UI --> API["api.js<br/>apiCall()"]
        Sync["sync.js<br/>polls every 10s"] --> API
    end

    subgraph Server["server.py (Python standard library)"]
        Router["HTTP router<br/>GET / POST / DELETE"] --> Auth["Session auth<br/>+ RBAC"]
        Auth --> Valid["Validation"]
        Valid --> Handlers["Handlers"]
        Handlers --> Audit["Audit logger"]
        Handlers --> Writer["Atomic JSON writer"]
    end

    subgraph Storage["Disk"]
        Data[("data.json")]
        Links[("mapping.json")]
        Users[("users.json<br/>sessions.json")]
        Log[("audit.log")]
    end

    API -- "HTTP + JSON<br/>X-Auth-Token" --> Router
    Writer --> Data
    Writer --> Links
    Auth --> Users
    Audit --> Log
```

### Key design decisions

| Decision | Rationale |
|---|---|
| **No server-side dependencies** | The server uses only the Python standard library (`http.server`, `json`, `hashlib`). It runs anywhere Python is installed, including closed networks. |
| **No frontend build step** | Plain HTML, CSS and JavaScript. Users only need a browser and nothing is installed on workstations. |
| **File-based storage** | The dataset is small, readable by humans and easy to back up or move. Every write is atomic (write to a temp file, then `os.replace`), so a crash cannot leave a half-written file. |
| **Single-threaded server** | Requests are handled one at a time, which removes race conditions in the read-modify-write cycle without explicit locking. |
| **Polling-based sync** | Clients poll `/api/version` every 10 seconds and reload only when the data has changed. This is simple, works behind any proxy and fits the expected scale. |
| **Defense in depth for input** | The client validates for usability (band range and frequency step). The server re-validates every write and enforces permissions. |

### API overview

All endpoints live under `/api` and exchange JSON. After login, the client sends its session token in the `X-Auth-Token` header.

| Area | Endpoints |
|---|---|
| Auth | `POST /login`, `POST /logout`, `GET /me`, `GET /ping` |
| Deployment | `/sectors`, `/sites`, `/radios`, `/hierarchy`, `/batch/update_radios`, `/batch/clear_site` |
| Missions | `/planned_missions`, `/planned_missions/:id/{start,end,archive,…}`, `/archived_missions`, `/timeline_annotations` |
| Dictionary | `/links` |
| Configuration | `/config`, `/config/owners`, `/config/devices`, `/config/map_background` |
| Administration | `/users`, `/audit`, `/export`, `/import`, `/rollback_import`, `/version` |

Status codes: `200`/`201` success, `400` invalid input, `401` not authenticated, `403` forbidden, `404` not found, `429` login temporarily locked.

---

## Data Model

```mermaid
erDiagram
    SECTOR ||--o{ SITE : contains
    SITE ||--o{ RADIO : hosts
    DEVICE_TYPE ||--o{ RADIO : "typed as"
    FREQUENCY_BAND ||--o{ DEVICE_TYPE : "operates in"
    OWNER ||--o{ RADIO : owns
    PLANNED_MISSION ||--o{ RADIO : allocates
    OWNER ||--o{ LINK : owns

    RADIO {
        string frequency "current state"
        string owner
        string mission_name
        string role
        string standby_frequency "standby state"
        string status "Usable / faulty"
    }
    SITE {
        string name
        string coordinates "UTM"
    }
    PLANNED_MISSION {
        list requirements "band, site/sector, frequency, role"
        datetime time_start
        datetime time_end
        string status
    }
    LINK {
        string link_name
        float frequency
    }
```

Each device belongs to a three-level geographic hierarchy: **Sector → Site → Radio**. A device's type determines its frequency band, and the band's range and step size are used to validate every frequency entered for it.

---

## Mission Lifecycle

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Planning: define requirements
    Planning --> Allocated: auto-allocate devices
    Allocated --> Standby: place on standby
    Standby --> Active: activate
    Allocated --> Active: start
    Active --> Ended: end mission (devices released)
    Ended --> Archived
    Archived --> Planning: restore
```

---

## Roles & Permissions

Each user account is either an **admin** or a **user** tied to a specific owner. Read access is available without logging in (view mode).

| Capability | Admin | User | Viewer (no login) |
|---|:---:|:---:|:---:|
| View deployment, analytics and history | ✓ | ✓ | ✓ |
| Create, edit and archive missions | All owners | Own owner only | — |
| Allocate, start and end missions | ✓ | — | — |
| Add timeline annotations | ✓ | ✓ | — |
| Edit devices, sites and sectors | ✓ | — | — |
| Manage the link dictionary | ✓ | — | — |
| Configure owners, device types and bands | ✓ | — | — |
| Manage users and reset passwords | ✓ | — | — |
| Import / restore backups | ✓ | — | — |

**Security measures**
- Passwords are stored as salted SHA-256 hashes and compared in constant time.
- Sessions expire after 8 hours of inactivity and survive server restarts.
- Login is locked for 5 minutes after 5 failed attempts per IP and username.
- Static file serving is protected against path traversal.

---

## Getting Started

### Requirements
- Python 3.11 or later
- A modern web browser

No `pip install` is needed. The server has no third-party dependencies.

### Run locally

```bash
git clone https://github.com/NoamBinyamin/MaHakesher.git
cd MaHakesher
python3 server.py
```

Open `http://localhost:8000`. Other machines on the same network can connect through the host's IP address.

### First login

On first run, if `users.json` does not exist, the server creates a default admin account and prints its credentials to the console:

```
username: admin
password: admin123
```

**Change this password immediately** from the Users section in Preferences. To create a password hash manually, run:

```bash
python3 hash_password.py
```

### Configuration

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8000` | Port the server listens on (binds to `0.0.0.0`) |

---

## Deployment

The repository includes a `render.yaml` and a `Procfile` for deployment on [Render](https://render.com) or any similar Python host. The start command is `python3 server.py`.

> **Note:** All data is stored on the local filesystem. On hosts with an ephemeral filesystem, attach a persistent disk or schedule regular exports, or data will be lost when the service restarts.

---

## Project Structure

```
MaHakesher/
├── server.py               # HTTP server, JSON API, auth, validation, audit log
├── hash_password.py        # Helper to generate a password hash
├── render.yaml, Procfile   # Deployment configuration
│
├── data.json               # Configuration + operational data   (runtime)
├── mapping.json            # Link dictionary                    (runtime)
├── users.json              # User accounts                      (runtime)
├── sessions.json           # Active sessions                    (runtime)
├── audit.log               # Change history, JSON Lines         (runtime)
│
└── frontend/
    ├── index.html          # App shell and markup
    ├── app.js              # Bootstrapping and global wiring
    ├── styles.css
    ├── changelog.json      # "What's New" entries
    ├── presentation-he.html# Product presentation (Hebrew)
    ├── assets/             # Static images (world map)
    └── js/
        ├── api.js          # Single HTTP client, error translation
        ├── sync.js         # Polling-based live sync
        ├── auth.js         # Login, roles, user management
        ├── state.js        # Global appState
        ├── i18n.js         # Hebrew / English strings
        ├── validators.js   # Frequency range and step validation
        ├── utm.js          # UTM coordinate parsing
        ├── inline-editor.js
        ├── modals/         # Radio, site, sector, mission, link editors
        └── tabs/           # Overview, missions, timeline, links, owner
                            # frequencies, map, search, summary, history,
                            # preferences
```

---

## Data Storage & Backup

| File | Contents | Format |
|---|---|---|
| `data.json` | Bands, device types, owners, sectors, sites, radios, missions, timeline annotations | JSON |
| `mapping.json` | Link name ↔ frequency dictionary | JSON |
| `users.json` | Usernames, roles, owner assignment, password hashes | JSON |
| `sessions.json` | Active session tokens | JSON |
| `audit.log` | One entry per change: action, entity, before/after, user, timestamp | JSON Lines (append-only) |
| `data_pre_import.json` | Automatic snapshot taken before every import, used for rollback | JSON |

- **Export:** download a full JSON backup from Preferences.
- **Import:** restoring a backup validates its structure, reports broken references as warnings and saves a pre-import snapshot first.
- **Rollback:** one click restores the snapshot taken before the last import.
- **Schema migration:** older data files are upgraded automatically on server start.

---

## Roadmap

- Automated test suite (pytest for the API, Playwright for end-to-end flows) running in CI
- Migrate storage to SQLite or PostgreSQL, with optimistic locking for concurrent edits
- Replace polling with Server-Sent Events or WebSockets
- Stronger password hashing (scrypt or argon2) and authentication on read endpoints
- Bundle Chart.js and SheetJS locally (they currently load from a CDN) for fully offline operation
- Scheduled automatic backups
