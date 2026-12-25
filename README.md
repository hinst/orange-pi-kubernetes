# Orange Pi Kubernetes

My home lab: a single-node [k3s](https://k3s.io/) cluster on an Orange Pi Zero 2W (ARM64, Linux).
All services are packaged as Helm charts and deployed together with [Helmfile](helmfile.yaml).

## Services

| Chart | What it runs |
|---|---|
| `web-router` | Traefik IngressRoutes with middlewares: rate limiting, compression, basic auth |
| `hinst-website` | My personal website ([source](https://github.com/hinst/hinst-website), Go + React), a daily update CronJob, a manual migration Job |
| `hinst-website-storage` | Persistent volumes, weekly `pg_dump` backups with rotation, Git history of the website data, Gitweb UI |
| [`postgre-sql`](postgre-sql/README.md) | PostgreSQL 19, tuned for low memory |
| `web-counter` | Small visitor counter service |
| `prettier-server` | Code formatting service (Bun.js) |
| `uptime-kuma` | Uptime monitoring |
| [`n8n`](n8n/README.md) | Workflow automation: homelab auto-recovery watchdog (Uptime Kuma alerts + optional auto-restart) |
| `solidtime` | Time tracking ([solidtime](https://solidtime.io), app + scheduler + queue worker, own database on the shared PostgreSQL) |
| `adminer` | Database web UI behind basic auth |
| `dashboard-account` | Service account for the Kubernetes Dashboard |

Details for individual services live in their chart directories (e.g. [n8n](n8n/README.md), [postgre-sql](postgre-sql/README.md)).

Custom images are built for ARM64 and pushed to a local Docker registry (`192.168.178.29:5000`).
Git ignores `.password.txt` and `.key-file.txt` files throughout the repository. On an existing checkout, rename the Telegram chat ID file to `n8n/telegramBotChatId.key-file.txt` and the Passport public key to `solidtime/passportPublicKey.key-file.txt` before running setup scripts. Preserve the original contents and encoding.

Put the Adminer plugin password in `adminer/login.password.txt`. Helm supplies it through the `adminer-login` Secret. Rebuild the Adminer image when migrating from the hardcoded password.

## Credential backups

On Windows, run `node backup-keys.mjs` from the repository root after changing credentials.
The script saves an unencrypted ZIP in `B:\Storage\Keys\Orange-Pi` with the original relative paths
of all `*.password.txt` and `*.key-file.txt` files outside Git metadata and dependency directories.
After verification, it keeps the eight newest ZIPs named like `2026-12-25T16-14-49.123Z.zip`.
Reserve this filename format for credential backups in that folder.
Restrict access to the backup folder. Anyone who can read the ZIP can read the credentials.

## Shared backup scripts

The [shared chart](shared/Chart.yaml) packages [backup-postgres.sh](shared/backup-postgres.sh) and [backup-samba.sh](shared/backup-samba.sh) in the `backup-samba` ConfigMap. Helmfile installs it in `default` for Solidtime and n8n and in `hinst-website` for the two website backup jobs.

Solidtime, n8n and hinst-website use the PostgreSQL script to verify each custom-format dump and keep the latest four locally. All four jobs use UTC filenames of the form `YYYY-MM-DD_HH-MM-SS.dump` for databases or `YYYY-MM-DD_HH-MM-SS.bundle` for Git history. Each job sets its own NAS directory and remote retention.

All four backups require Samba replication. Put the NAS username and password in the Git-ignored files `shared/smbUsername.password.txt` and `shared/smb.password.txt`. The shared chart creates a separate `backup-samba` Secret in each namespace. Helm fails to render the chart if either file is missing or empty.

Run `helmfile apply` to deploy the charts in dependency order. When selecting a single application, use `--include-needs` to include its ConfigMap and Secret. To update the script or rotate credentials in both namespaces after the initial deployment, run `helmfile -l name=backup-samba apply --suppress-secrets`.

To check the charts locally, run

```sh
helm lint shared hinst-website-storage solidtime
```

## Website database backups

Every Sunday at midnight (cluster time), `hinst-website-backup` creates a PostgreSQL custom-format dump named `YYYY-MM-DD_HH-MM-SS.dump` and keeps the latest four dumps in `/home/orangepi/App/hinst-website-backups`.

The Samba step copies missing dumps to `//192.168.178.1/fritz.nas/VendorC-ProductCode-01/orange-pi-backups/hinst-website`. It compares all current local dumps with the remote bytes before pruning the NAS folder to the newest 10 matching dumps. A failed transfer marks the Job failed and leaves local copies available. The next run checks them again. Both local and NAS rotation leave legacy `.tar.gz` archives untouched.

To test a restore, create an empty test database and run `pg_restore --exit-on-error --dbname=TEST_DATABASE YYYY-MM-DD_HH-MM-SS.dump` with the actual database and file names. The old SQL backups included cleanup commands. For custom dumps, add `--clean --if-exists` only when you intend to drop and replace existing objects.

## Website Git history backups

Every Sunday at 01:00 (cluster time), `hinst-website-history-backup` exports the website data and commits changes to the local Git repository.

The next init container creates and verifies a standalone Git bundle with `git bundle create --all`. It includes all branches, tags and reachable history. Uncommitted files, repository configuration and hooks are excluded.

The final container uses rclone to upload and verify the bundle. It retains the newest 10 timestamped `YYYY-MM-DD_HH-MM-SS.bundle` files in `orange-pi-backups/hinst-website-history`, including any older bundles matching that pattern. Existing `.tar.gz` archives are left untouched. If replication fails, rerun the job to create a fresh bundle.

To restore, copy a bundle from the NAS to a local file named `history.bundle` and run the following in a fresh directory.

```sh
git clone history.bundle restored-history
git -C restored-history fsck --full
git -C restored-history log -1
```

## Deploy

```bat
node deploy.mjs
```

Builds and pushes four ARM64 images, runs `helmfile apply`, and waits for PostgreSQL readiness. The script restarts the website and Web Counter first, then Adminer and Prettier Server. Each new pod pulls `:latest` even when the tag is unchanged. The script then rebuilds the static frontend into `hinst.github.io/dynamic` and pushes it if changed.

After the application rollouts and before publishing the frontend, Docker Buildx checks the registry digest for the PostgreSQL pod's image tag (`postgres:19`). If it differs from the running image ID, the script restarts PostgreSQL with `imagePullPolicy: Always`, waits for readiness, and verifies the new digest. The comparison uses the full image index, so a change for another architecture can also trigger a restart. A failed check stops frontend publication.

Helm can also replace pods when their templates change. A Secret update alone does not refresh environment variables in running pods. PostgreSQL restarts briefly interrupt all database clients, including Solidtime. To restart PostgreSQL manually, run these commands during maintenance.

```bat
kubectl rollout restart deployment/postgre-sql --namespace=default
kubectl rollout status deployment/postgre-sql --namespace=default --timeout=300s
```
