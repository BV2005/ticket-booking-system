# Deployment guide: Oracle Cloud VM + Vercel + Brevo

This app has three moving parts that need to run somewhere: a static frontend, a persistent
backend API + WebSocket server, and a persistent background worker. Postgres and Redis are also
required.

## Why not all on Vercel

Vercel is serverless — it can't hold a persistent Socket.io connection, run the long-lived
BullMQ worker, or keep the Redis keyspace-notification listener open that this app relies on
for instant seat-hold expiry. Vercel is used for the **frontend only**. Everything else needs a
platform that runs a normal, always-on Node process.

## What's actually running

| Component | Where |
| --- | --- |
| Frontend (static Vite build) | Vercel |
| API + WebSocket server | Oracle Cloud "Always Free" VM, as the `ticket-api` systemd service |
| Background worker (BullMQ, waitlist matching, hold-expiry sweep) | same VM, `ticket-worker` systemd service |
| Postgres | same VM, local install |
| Redis | same VM, local install |
| HTTPS | Caddy on the VM, automatic Let's Encrypt cert via a free `nip.io` DNS-to-IP hostname |
| Outbound email (QR ticket, waitlist offers) | Brevo SMTP relay |

Both `ticket-api` and `ticket-worker` run the TypeScript source directly via `npx tsx` (no
build/`dist` step) and read config from `/home/ubuntu/.env` on the VM
(`EnvironmentFile=` in each systemd unit) — never a committed `.env` file.

## 1. Provisioning the VM (one-time)

1. Create an Oracle Cloud "Always Free" compute instance (Ubuntu).
2. Install: Node.js 20, PostgreSQL, Redis, Caddy.
3. Create the database, run migrations (`npx tsx src/db/migrate.ts`), create an admin account
   (`npx tsx src/scripts/createAdmin.ts -- --name ... --email ... --password ...`).
4. Add a swap file if the instance's RAM is small (the free-tier AMD micro shape has 1GB).
5. Point Caddy at a `<ip>.nip.io` hostname (or a real domain, if you have one) for a free,
   automatic, browser-trusted HTTPS certificate:
   ```
   your-ip.nip.io {
     reverse_proxy localhost:3000
   }
   ```
6. Open ports 80/443 in **both** the VM's own firewall (`iptables`/`ufw`) and the cloud-level
   Security List for its subnet — both are required, one isn't enough.
7. Create the two systemd services (`ticket-api`, `ticket-worker`) shown in `deploy-vm.yml`'s
   comments — `User=ubuntu`, `EnvironmentFile=/home/ubuntu/.env`, `ExecStart=/usr/bin/npx tsx
   src/server.ts` (or `src/jobs/worker.ts`), `Restart=always`.
8. Add a cron job hitting `/health` every few minutes — Oracle reclaims "Always Free" instances
   that sit near-idle (low CPU/network/memory) for 7 straight days.

Required values in `/home/ubuntu/.env` on the VM (same variables as `.env.example` at the repo
root):

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | local Postgres connection string |
| `REDIS_URL` | `redis://localhost:6379` |
| `JWT_SECRET` | a random string, 32+ characters (enforced by `assertRuntimeConfig()`) |
| `FRONTEND_ORIGIN` | your Vercel URL, e.g. `https://your-app.vercel.app` |
| `HOLD_TTL_SECONDS` | `300` (or your preference) |
| `OFFER_TTL_SECONDS` | `600` (or your preference) |
| `SMTP_HOST` | `smtp-relay.brevo.com` |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | your Brevo SMTP login |
| `SMTP_PASS` | your Brevo SMTP key |
| `SMTP_FROM` | the email address you verified as a sender in Brevo |

## 2. Continuous deployment — every push to `main` redeploys automatically

**Backend → the VM**, via `.github/workflows/deploy-vm.yml`: on every push to `main`, GitHub
Actions rsyncs `backend/src` (plus `package.json`/`tsconfig.json`) to the VM, runs `npm install`,
runs pending migrations, and restarts both systemd services. Two repository secrets are required
(Settings → Secrets and variables → Actions):

| Secret | Value |
| --- | --- |
| `ORACLE_VM_SSH_KEY` | the VM's private SSH key, full contents |
| `ORACLE_VM_HOST` | the VM's IP address or hostname |

**Frontend → Vercel**: connect the Vercel project to this GitHub repository (Vercel dashboard →
Project → Settings → Git, or `vercel git connect` from `frontend/`) so every push to `main`
triggers a Vercel build automatically — no GitHub Actions step needed for this half.

**Root Directory must be set to `frontend`** (Project → Settings → General → Root Directory).
This repo is a pnpm workspace (`pnpm-workspace.yaml` at the repo root), so once a Vercel project
is Git-connected, Vercel installs from the true repo root regardless of this setting — but it
still needs Root Directory set correctly to know where to actually *run the build command*
(`frontend/`, not the repo root). Deploying via `vercel --prod` run from inside `frontend/`
works fine without this setting because the CLI just deploys whatever directory you're in; it's
specifically the Git-integration path that needs it. Symptom if it's missing: every Git-triggered
build fails with `vite: command not found`, while manual CLI deploys keep working — which is
exactly what happened the first time this was wired up here.

Set these as **Vercel Environment Variables** (Project Settings → Environment Variables) for the
Production environment:
- `VITE_API_URL` = `https://<your-vm-hostname>/api`
- `VITE_SOCKET_URL` = `https://<your-vm-hostname>`

These are baked in at **build time** by Vite, so set them before the first deploy that should use
them.

## 3. Real SMTP (Brevo)

1. Create a free Brevo account, verify one sender email address (Settings → Senders — just a
   click-through confirmation link, no domain/DNS needed), then grab the SMTP login + key from
   Settings → SMTP & API → SMTP.
2. Use the `SMTP_*` values from the table above in `/home/ubuntu/.env` on the VM — mail is
   actually sent from the worker, via `backend/src/modules/notifications/service.ts`.
3. No code changes are needed — the nodemailer transport already reads these from `process.env`.
4. `SMTP_FROM` must exactly match the address you verified in step 1, or sends will fail.

QR codes are emailed as a real MIME attachment (`cid:` reference), not a `data:` URI — several
major email clients, including Gmail, silently strip `data:`-URI images from delivered mail.

Local development is unaffected — keep the root `.env`'s `SMTP_*` pointed at a fake SMTP catcher
(`SMTP_HOST=localhost`, `SMTP_PORT=1025`, run `npx maildev` locally) if you don't want to send
real email while developing, or point it at the same Brevo credentials to test real delivery.

## Verification checklist

- [ ] Open the Vercel URL, register an account, confirm the seat map loads (proves the API is
      reachable) and seat clicks update instantly (proves the WebSocket connection works).
- [ ] Publish an event as an organiser, book a seat as a customer, confirm the booking appears
      in the organiser's revenue table live.
- [ ] Confirm a booking and check the confirmation email actually arrives with the QR code
      attached — Brevo's dashboard shows a delivery log per message if it doesn't.
- [ ] Push a commit to `main` and confirm both the GitHub Actions run (Actions tab) and the
      Vercel deployment (Vercel dashboard) complete successfully.
