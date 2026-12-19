# WinterFur Manage — Local Development Setup Guide

This guide sets up a **fully isolated local Development environment** (`Prod / Test / Dev` 3-system landscape) using Docker Compose.

No connection to the Test Keycloak realm (`winterfur-test`), Test MySQL database, or Test R2 bucket is needed. The application runs with identical production code — configured exclusively via `.env.local`.

---

## Architecture (Local Dev Stack)

`docker-compose.dev.yml` starts the following services, bound strictly to `127.0.0.1`:

| Service | Local URL / Address | Purpose |
| --- | --- | --- |
| **Next.js App** | `http://localhost:3000` | Portal (`npm run dev`) |
| **Keycloak 26** | `http://localhost:8080` | Local IdP with realm `winterfur-dev` |
| **MySQL 8.4** | `127.0.0.1:3306` | Hosts `wtf_manage` (app) and `keycloak` (IdP) databases |
| **RustFS (S3)** | `http://localhost:9000` (API) / `http://localhost:9001` (Console) | Local S3 bucket `wtf-manage-avatars` for avatar uploads |

> **Fresh-Prod Parity:** The `wtf_manage` database starts empty. All tables (`portal_settings`, `departments`, `crew_assignments`, `crew_profiles`, `crew_lifecycle_events`, `skills`, `crew_skills`, `audit_logs`) are created automatically by the application on first use. Keycloak imports `dev/keycloak/realm-dev.json` once on initial boot with a single admin user in `/winterfur-admin`.

---

## Prerequisites

- **Node.js 22+** & npm
- **Docker Desktop** (or Docker Engine with `docker compose`)
- Free local ports on `127.0.0.1`: `3000`, `3306`, `8080`, `9000`, `9001`

---

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Start the local infrastructure stack

```bash
docker compose -f docker-compose.dev.yml up -d
```

Wait until all containers report `healthy` (Keycloak takes ~60–90 s on first boot while initializing its MySQL schema and importing `winterfur-dev`; subsequent restarts take ~10 s):

```bash
docker compose -f docker-compose.dev.yml ps
```

### 3. Create `.env.local` from the dev template

**PowerShell (Windows):**
```powershell
Copy-Item .env.dev.example .env.local
```

**macOS / Linux:**
```bash
cp .env.dev.example .env.local
```

> If you previously had a `.env.local` pointing at the Test environment, back it up or replace it so local development stays strictly isolated.

### 4. Start the Next.js development server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in with the local dev admin account.

---

## Local Credentials (Dev-Only)

| System | URL | Username | Password |
| --- | --- | --- | --- |
| **Portal Login** (`winterfur-dev`) | `http://localhost:3000` | `admin` | `admin` |
| **Keycloak Admin Console** (`master`) | `http://localhost:8080` | `admin` | `admin` |
| **RustFS Console** | `http://localhost:9001` | `wtfdev` | `wtfdevsecret` |
| **MySQL (`wtf_manage`)** | `127.0.0.1:3306` | `wtf_manage_dev` | `wtf_manage_dev` |

---

## Adding Test Users & Groups

Because this setup mirrors a fresh production installation:

1. Open the **Keycloak Admin Console** at [http://localhost:8080](http://localhost:8080) and switch to the **`winterfur-dev`** realm (top-left dropdown).
2. Create additional groups (e.g. `wtf-crew`, department groups) and test users as needed.
3. In the Portal under **`/admin`**, configure the **Crew Onboarding Group**, **Permission Mappings**, and **Department-to-Keycloak Mappings** just like in Production.

---

## Stopping & Resetting

### Stop containers (keep all data)
```bash
docker compose -f docker-compose.dev.yml down
```
All Keycloak users/groups, MySQL tables/rows, and uploaded avatars are persisted in Docker volumes (`wtf_dev_mysql_data`, `wtf_dev_s3_data`).

### Full reset back to clean "Fresh-Prod" state
```bash
docker compose -f docker-compose.dev.yml down -v
docker compose -f docker-compose.dev.yml up -d
```
This removes the local Docker volumes so MySQL, Keycloak (`realm-dev.json`), and the S3 bucket re-initialize cleanly from scratch.
