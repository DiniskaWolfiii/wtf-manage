# WinterFur Manage (WTF Manage)

**WinterFur Manage** is the convention and identity self-service management portal for WinterFur staff and attendees.

* **Frontend & Backend:** Next.js (App Router), Mantine UI v7, TypeScript
* **Identity Backbone:** Keycloak (`identity.winterfur.org`) via OpenID Connect
* **Infrastructure:** Docker (multi-stage standalone build), Kubernetes, ArgoCD GitOps

---

## Features

* **Attendee & Staff Profile:** Manage real name, nickname, contact info, home address with country selector, pronouns, languages, and profile picture synced with Keycloak.
* **Account Security:** Password change, TOTP 2FA configuration status, hardware WebAuthn passkeys.
* **Crew Dashboard:** Volunteer Agreement (NDA) status and viewer modal, quick links to internal tooling, department roles, and FR-managed skills.
* **Portal Administration:** Portal branding, SMTP, and dynamic quick links manager.

---

## Local Development

Local development runs against an isolated Docker Compose stack (Keycloak `winterfur-dev`, MySQL 8, local RustFS S3) with no connection to Test or Production. See [dev/README.md](dev/README.md) for the full guide.

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Start local dev infrastructure (Keycloak, MySQL, S3):**
   ```bash
   docker compose -f docker-compose.dev.yml up -d
   ```

3. **Copy local dev environment variables:**
   ```bash
   cp .env.dev.example .env.local
   ```

4. **Start development server:**
   ```bash
   npm run dev
   ```

Open [http://localhost:3000](http://localhost:3000) in your browser and sign in with `admin` / `admin`.

---

## Production Build & Docker

### Standalone Production Build
```bash
npm run build
npm run start
```

### Build Docker Container
```bash
docker build -t ghcr.io/diniskawolfiii/wtf-manage:latest .
```

---
