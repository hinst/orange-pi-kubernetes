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
`postgres.password.txt` and original `encryptionKey.password.txt` in this chart directory.
Keep secure copies of both files separately from database backups.
Restore the original key before deploying on a new machine.
Use PostgreSQL backups for recovery after cutover. The disconnected SQLite
directory at `/home/orangepi/App/n8n` only contains pre-migration state.

## PostgreSQL backups

The `default/n8n-backup` CronJob runs every Sunday at 04:00 Europe/Berlin.
It dumps only the `n8n` database in PostgreSQL custom format. Filenames
use UTC. The job reads the entire archive before publishing it locally.
The shared `backup-samba` script verifies each local dump byte-for-byte
on the NAS before pruning remote copies.

| Location | Copies | Directory |
| --- | ---: | --- |
| Orange Pi | 4 | `/home/orangepi/App/n8n-backups` |
| FRITZ!NAS | 30 | `fritz.nas/VendorC-ProductCode-01/orange-pi-backups/n8n` |

Manual runs count toward retention. Avoid overlapping them with other
n8n backups. To run and check a backup from PowerShell:

```powershell
$job = "n8n-backup-$(Get-Date -Format yyyyMMddHHmmss)"
kubectl -n default create job --from=cronjob/n8n-backup $job
kubectl -n default wait --for=condition=complete job/$job --timeout=16m
kubectl -n default logs job/$job -c backup
kubectl -n default logs job/$job -c smb
```

For a restore test, copy a completed dump to a machine with PostgreSQL 19
client tools. Connect to an isolated test server with the `n8n` login
already provisioned and an empty `n8n_restore` database owned by that login.
Set `PGHOST` to the test server and run:

```sh
pg_restore --exit-on-error -U n8n -d n8n_restore /path/to/backup.dump
psql -U n8n -d n8n_restore -c 'SELECT count(*) FROM workflow_entity'
```

For recovery, stop n8n before switching to a restored database. Use the
database name configured in the Deployment and restore the original
encryption key before starting n8n. Check workflows and credentials before
re-enabling automation. Restrict access to both backup directories because
the dump itself is unencrypted and may include sensitive execution data.

## Homelab auto-recovery watchdog

The workflow (`setup/workflows/auto-recovery-watchdog.json`):
Uptime Kuma webhook → Telegram alert on down/recovered → optionally rollout-restarts the
failing Deployment via the Kubernetes API (least-privilege ServiceAccount `n8n-restart`,
only `patch deployments` in `default` + `hinst-website`, only mapped monitor names).
Auto-restart is gated by `autoRestartEnabled` in `values.yaml`.

Local configuration and credentials (gitignored): `postgres.password.txt`, `encryptionKey.password.txt`, `telegramBotChatId.key-file.txt`,
`setup/owner.password.txt`, `setup/telegramBotToken.password.txt`.

## Setup

On a fresh installation, create the owner account in the n8n editor using
`admin@homelab.local`. Save its password in `setup/owner.password.txt`.
Supply the Telegram chat ID before deploying Helm and the bot token before
the first workflow import. An existing Telegram credential can be reused
without a local bot token.

Once n8n is ready, run from the repository root with Node.js 22+ and
`kubectl` pointed at the intended cluster. No npm install is needed.

```bat
node n8n/setup/setup.mjs
```

The script updates the Kubernetes restart credential and any supplied
Telegram token, then imports and publishes the watchdog. It replaces the
workflow with the same name, so export editor changes to the JSON file
before running it. Run it again when the workflow or tokens change.

In Uptime Kuma, configure a Webhook notification with the default JSON
payload sent to `http://192.168.178.29:30004/webhook/uptime-kuma` and
enable it on the desired monitors. Existing notifications can stay in place.

## Upgrading n8n

Check https://hub.docker.com/r/n8nio/n8n/tags for the latest release,
verify `linux/arm64` (`docker manifest inspect n8nio/n8n:<tag>`), bump `values.yaml`
and `Chart.yaml` appVersion, deploy, then verify the watchdog is active.
