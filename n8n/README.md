# n8n

Workflow automation for the homelab includes the auto-recovery watchdog and personal job alerts.

n8n runs at http://192.168.178.29:30004/ (LAN-only NodePort, n8n owner login).
One replica uses the `Recreate` strategy. Production webhooks
(`/webhook/...`) are served by n8n directly on the same port.

## Memory usage

| Time (Europe/Berlin) | n8n version | Pod age | Working set (`kubectl top pod`) | Cgroup usage (`memory.current`) |
|---|---|---|---|---|
| 2026-12-25 18:24 | 2.50.20 | 7m 46s | 506 MiB | 611,377,152 bytes |
| 2026-12-25 18:38 | 3.7.6 | 4m 06s | 459 MiB | 607,277,056 bytes |
| 2026-12-25 18:52 | 3.7.6 internal | 18m | 451 MiB | 548,024,320 bytes |
| 2026-12-25 18:56 | 3.7.6 external | 2m 16s | 470 MiB (393 server + 77 runners) | 685,355,008 bytes |
| 2026-12-25 18:57 | 3.7.6 external | 2m 56s | 387 MiB (338 server + 49 runners) | 544,575,488 bytes |

These snapshots cover the n8n pod only. The server limit is 1 GiB.
Cgroup usage includes inactive file cache. PostgreSQL runs in a separate pod.
The external samples sum both containers during JavaScript activity and
after the JavaScript runner exited on idle timeout, respectively. Pod ages
and workloads differ, so the difference does not measure steady-state overhead.

## External task runners

The `runners` sidecar connects to the n8n broker at `127.0.0.1:5679`
inside the pod. No additional Service is needed. It has a separate 384 MiB
limit, a read-only root filesystem and a writable temporary directory.
The launcher starts language runtimes on demand. Check both container logs
and a successful workflow execution through a Code node after upgrades.

Generate `runner.password.txt` once from the repository root before deployment.
The file is ignored by Git. Both containers use this shared token from the
n8n Secret. Replacing the token and applying the chart restarts both together.

```sh
node -e "require('fs').writeFileSync('n8n/runner.password.txt',require('crypto').randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})"
```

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
Use PostgreSQL backups for recovery after cutover.

## PostgreSQL backups

The `default/n8n-backup` CronJob runs every Sunday at 04:00 Europe/Berlin.
It saves the `n8n` database in `/home/orangepi/App/n8n-backups` on the Pi.
The NAS keeps the newest 30 dumps in the `n8n` subdirectory.
See [shared backups](../shared/README.md#verification-and-retention) for
verification, local retention and manual runs.

For a restore test, copy a completed dump to a machine with PostgreSQL 19
client tools. Connect to an isolated test server with the `n8n` login
already provisioned and an empty `n8n_restore` database owned by that login.
The dump includes grants to `n8n_jobs`. On a fresh test server, create that
role first as a database administrator with `CREATE ROLE n8n_jobs NOLOGIN`.
For production recovery, provision the login and password as described below.
Set `PGHOST` to the test server and run

```sh
pg_restore --exit-on-error -U n8n -d n8n_restore /path/to/backup.dump
psql -U n8n -d n8n_restore -c 'SELECT count(*) FROM workflow_entity'
```

For recovery, stop n8n before switching to a restored database. Use the
database name configured in the Deployment and restore the original
encryption key before starting n8n. Check workflows and credentials before
re-enabling automation.

## Homelab auto-recovery watchdog

The workflow (`setup/workflows/auto-recovery-watchdog.json`):
Uptime Kuma webhook → Telegram alert on down/recovered → optionally rollout-restarts the
failing Deployment via the Kubernetes API (least-privilege ServiceAccount `n8n-restart`,
only `patch deployments` in `default` + `hinst-website`, only mapped monitor names).
Auto-restart is gated by `autoRestartEnabled` in `values.yaml`.

## Setup

Before deploying, configure [NAS credentials](../shared/README.md#setup)
and put the Telegram chat ID in `telegramBotUptimeChatId.key-file.txt` in this chart
directory. On an existing checkout, rename the original chat ID file without
changing its contents or encoding.

On a fresh installation, create the owner account in the n8n editor using
`admin@homelab.local`. Save its password in `setup/owner.password.txt`.
For the first workflow import, put the bot token in
`setup/telegramBotUptimeToken.password.txt` or reuse an existing Telegram credential.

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

## Arbeitnow job alerts

Open **Personal → Data Tables → Job matches** in [n8n](http://192.168.178.29:30004/).
Filter by `action` or sort by `score`. Scores of 50–100 trigger a Jobs bot
notification. Scores of 0–49 are archived silently. Both appear here.
The action is the routing decision. Delivery confirmations live in the queue.
Publication times retain the site's original value.

Run from the repository root with the Orange Pi kubectl context. Supply
`n8n/telegramBotJobsChatId.key-file.txt`, `n8n/setup/telegramBotJobsToken.password.txt`,
`n8n/setup/job-search-profile.key-file.json` and the owner password. Back up
the local profile and the generated `n8n/setup/jobsPostgres.password.txt` privately.
The latter must match the cluster's n8n_jobs login on subsequent installations.
The profile is embedded in the installed evaluation workflow. Keep exports private.

```powershell
node --test n8n/setup/jobs.test.mjs
node n8n/setup/setup.mjs --jobs --stage
node n8n/setup/setup.mjs --jobs
```

Stage on first installation to run discovery, evaluation and review with the
delivery workflow unpublished. Pending notifications will send on activation.
Run the last command alone to publish updates after editing the profile or workflow
builders. These commands leave the watchdog alone. Setup requires local PostgreSQL
pod access to create the limited login and install `setup/jobs.sql`.

- **Discovery** scans HTML every five minutes. It records the initial page silently.
  Later scans follow pagination back to the last regular listings. A URL primary
  key prevents repeats. Obvious unrelated roles skip evaluation.
- **Evaluation** claims one job at a time and calls Ollama on 192.168.178.26:11434.
  Keep that host awake with `inkling-2-mini` available. Evaluation disables reasoning
  and requests an 8,192-token context. The Ollama request can wait up to 30 minutes,
  including time queued behind another model. The worker holds a 32-minute lease
  to allow time for fetching the vacancy and saving the result. Failed jobs retry.
- **Review table** copies scored rows into the Data Table by URL.
- **Telegram** checks the outbox every minute. A missing confirmation goes to
  manual review to avoid sending duplicates. Persistent problems trigger a
  warning at most every six hours.

All four use the existing n8n PostgreSQL database. The job_alerts schema
provides atomic claims and retries. The Data Table is maintained through n8n.
Both are included in database backups. For recovery on a new cluster, recreate
the n8n_jobs login with its saved password before restoring grants.

To pause alerts, unpublish **Jobs · Telegram** in n8n. To stop all processing,
unpublish all four Jobs workflows. Leave the database intact to retain history.
To roll back workflow changes, publish the previous version of the builders with
`--jobs`. Check Telegram history before requeuing any row in `review`.
Check queue health from PowerShell with

```powershell
kubectl exec deploy/postgre-sql -- psql -U n8n -d n8n -c 'SELECT last_ok, failures, worker_until FROM job_alerts.scan; SELECT state, count(*), min(seen) FROM job_alerts.vacancy GROUP BY state;'
```

## Upgrading n8n

Check [published images](https://hub.docker.com/r/n8nio/n8n/tags) and verify
`linux/arm64` with `docker manifest inspect n8nio/n8n:<tag>`. Before a major
upgrade, review the migration report on the old version, run a
[manual backup](../shared/README.md#manual-database-backups), test the restore
and confirm the original encryption key is available.

Verify the matching `n8nio/runners:<tag>` supports ARM64 too.
Update `appVersion` in `Chart.yaml` to change both images together. Allow
extra time for image downloads and database migrations on the Pi.

```sh
helm lint n8n
helmfile --kube-context orange-pi -l name=n8n diff --suppress-secrets
helmfile --kube-context orange-pi -l name=n8n apply --suppress-secrets --wait --timeout 900
kubectl --context orange-pi -n default rollout status deployment/n8n
```

Check `/healthz/readiness`, the watchdog webhook registration and the next
scheduled job executions. Preserve unpublished edits when checking workflows.
If a migration makes the database incompatible with the old version, use
the pre-upgrade dump and original key when reverting.
