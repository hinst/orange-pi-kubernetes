# n8n

Workflow automation for the homelab: the auto-recovery watchdog (Uptime Kuma alerts + optional auto-restart).

n8n runs at http://192.168.178.29:30004/ (LAN-only NodePort, n8n owner login).
One replica uses the `Recreate` strategy. Production webhooks
(`/webhook/...`) are served by n8n directly on the same port.

## Storage and recovery

The shared `postgre-sql` service hosts the `n8n` database, owned by the
`n8n` login. Its connection pool is limited to two connections. Workflows,
encrypted credentials, executions and binary data live in PostgreSQL.
The pod uses an ephemeral `emptyDir` for `/home/node/.n8n`. Local logs
and files installed there disappear when Kubernetes replaces the pod.
The watchdog is unavailable while PostgreSQL is down.

Before deploying, provision the database and login and supply the matching
`postgresPassword.txt` and original `encryptionKey.txt` in this chart directory.
Keep secure copies of both files separately from database backups.
Restore the original key before running setup on a new machine.
Use PostgreSQL backups for recovery after cutover. The disconnected SQLite
directory at `/home/orangepi/App/n8n` only contains pre-migration state.

## Homelab auto-recovery watchdog

The workflow (`setup/workflows/auto-recovery-watchdog.json`):
Uptime Kuma webhook → Telegram alert on down/recovered → optionally rollout-restarts the
failing Deployment via the Kubernetes API (least-privilege ServiceAccount `n8n-restart`,
only `patch deployments` in `default` + `hinst-website`, only mapped monitor names).
Auto-restart is gated by `autoRestartEnabled` in `values.yaml`.

Local secret files (gitignored): `encryptionKey.txt`, `telegramBotChatId.txt`,
`setup/ownerPassword.txt`, `setup/telegramBotToken.txt`.

## Setup

Run from the repository root:

```bat
node n8n/setup/setup.mjs
```

Idempotent: generates missing secrets, creates the owner account, stores the Kubernetes
restart token and Telegram bot token as n8n Credentials, imports/updates the workflow and
activates it. Re-run after changing the token files or the workflow JSON.

Wire Uptime Kuma (adds a Webhook notification to all monitors):

```bat
set KUMA_PASSWORD=...
node n8n/setup/wire-uptime-kuma.mjs
```

## Upgrading n8n

Check https://hub.docker.com/r/n8nio/n8n/tags for the latest release,
verify `linux/arm64` (`docker manifest inspect n8nio/n8n:<tag>`), bump `values.yaml`
and `Chart.yaml` appVersion, deploy, then re-run `node n8n/setup/setup.mjs`.
