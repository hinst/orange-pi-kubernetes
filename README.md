# Orange Pi Kubernetes

My home lab: a single-node [k3s](https://k3s.io/) cluster on an Orange Pi Zero 2W (ARM64, Linux).
All services are packaged as Helm charts and deployed together with [Helmfile](helmfile.yaml).

## Services

| Chart | What it runs |
|---|---|
| `web-router` | Traefik IngressRoutes with middlewares: rate limiting, compression, basic auth |
| `hinst-website` | My personal website ([source](https://github.com/hinst/hinst-website), Go + React), a daily update CronJob, a manual migration Job |
| `hinst-website-storage` | Persistent volumes, weekly `pg_dump` backups with rotation, Git history of the website data, Gitweb UI |
| `postgre-sql` | PostgreSQL 18, tuned for low memory (see below) |
| `web-counter` | Small visitor counter service |
| `prettier-server` | Code formatting service (Bun.js) |
| `uptime-kuma` | Uptime monitoring |
| `n8n` | Workflow automation: homelab auto-recovery watchdog (Uptime Kuma alerts + optional auto-restart, see below) |
| `solidtime` | Time tracking ([solidtime](https://solidtime.io), app + scheduler + queue worker, own database on the shared PostgreSQL) |
| `adminer` | Database web UI behind basic auth |
| `dashboard-account` | Service account for the Kubernetes Dashboard |

Custom images are built for ARM64 and pushed to a local Docker registry (`192.168.178.29:5000`).
Secrets (passwords, tokens) are read by Helm from local files, which are excluded from Git.

## Deploy

```bat
node deploy.mjs
```

Builds and pushes the ARM64 website image, runs `helmfile apply`, restarts the deployments that use `latest` images, then rebuilds the static frontend into `hinst.github.io/dynamic` and pushes it if changed.

## PostgreSQL memory

https://stackoverflow.com/questions/28844170/how-to-limit-the-memory-that-is-available-for-postgresql-server
* Total memory = shared_buffers + (temp_buffers + work_mem) × max_connections

Values:
* shared_buffers = 128 MB
* temp_buffers = 8 MB
* work_mem = 4 MB
* max_connections = 10
* Calculation: 128 + (8 + 4) * 10 = 248

To sum it up, PostgreSQL should use up to around 250 MB of memory

## n8n watchdog

n8n runs at http://192.168.178.29:30004/ (LAN-only NodePort, n8n owner login).
SQLite on a hostPath PV, single replica, `Recreate` strategy. Production webhooks
(`/webhook/...`) are served by n8n directly on the same port.

The **homelab auto-recovery watchdog** workflow (`n8n/workflows/auto-recovery-watchdog.json`):
Uptime Kuma webhook → Telegram alert on down/recovered → optionally rollout-restarts the
failing Deployment via the Kubernetes API (least-privilege ServiceAccount `n8n-restart`,
only `patch deployments` in `default` + `hinst-website`, only mapped monitor names).
Auto-restart is gated by `autoRestartEnabled` in `n8n/values.yaml`.

Local secret files (gitignored): `encryptionKey.txt`, `ownerPassword.txt`,
`telegramBotToken.txt`, `telegramBotChatId.txt`.

```bat
node n8n/setup.mjs
```

Idempotent: generates missing secrets, creates the owner account, stores the Kubernetes
restart token and Telegram bot token as n8n Credentials, imports/updates the workflow and
activates it. Re-run after changing the token files or the workflow JSON.

Wire Uptime Kuma (adds a Webhook notification to all monitors):

```bat
set KUMA_PASSWORD=...
node n8n/wire-uptime-kuma.mjs
```

n8n 2.x notes (why the chart looks the way it does):
* Exposed via LAN-only NodePort `30004` instead of Traefik: basic auth in front of
  n8n breaks the editor's WebSocket push connection (browsers don't send cached
  basic-auth credentials on WS upgrades), and the SSE fallback fails n8n's origin
  check when the browser omits `Sec-Fetch-Site`. Direct access keeps the default
  WebSocket backend (and collaboration) working.
* `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` is required for the workflow's `$env` switches.
* `N8N_RUNNERS_GRANT_TOKEN_TTL=120`: on this slow ARM board the task runner needs more
  than the default 30 s to start.
* Activation publishes a version (`POST /rest/workflows/<id>/activate` with `versionId`)
  and is refused while any node lacks a credential.

To upgrade n8n: check https://hub.docker.com/r/n8nio/n8n/tags for the latest release,
verify `linux/arm64` (`docker manifest inspect n8nio/n8n:<tag>`), bump `n8n/values.yaml`
and `Chart.yaml` appVersion, deploy, then re-run `node n8n/setup.mjs`.
