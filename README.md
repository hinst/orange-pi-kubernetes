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
Secrets (passwords, tokens) are read by Helm from local files, which are excluded from Git.

## Shared Samba backup script

Helmfile passes [shared/backup-samba.sh](shared/backup-samba.sh) to both `hinst-website-storage` and `solidtime`. Each CronJob sets its own filename prefix, extension, retention and NAS directory. Edit the shared script once and run `helmfile apply` to update both ConfigMaps.

When using Helm directly with Samba enabled, add `--set-file sambaBackupScript=shared/backup-samba.sh` from the repository root. For example, to check both charts locally, run

```sh
helm lint hinst-website-storage solidtime --set-file sambaBackupScript=shared/backup-samba.sh
```

## Website database backups

Every Sunday at midnight (cluster time), `hinst-website-backup` creates a PostgreSQL dump and keeps the latest four archives in `/home/orangepi/App/hinst-website-backups`. Each archive contains `dump.sql`.

For Samba replication, put the NAS username and password in the Git-ignored files `hinst-website-storage/smbUsername.txt` and `hinst-website-storage/smbPassword.txt` before deploying. Deploying with neither credential disables replication. Supplying just one credential fails chart rendering.

The Samba step copies missing archives to `//192.168.178.1/fritz.nas/VendorC-ProductCode-01/orange-pi-backups/hinst-website`. It compares all current local archives with the remote bytes before pruning the NAS folder to the newest 10 matching archives. A failed transfer marks the Job failed and leaves local copies available. The next run checks them again.

## Deploy

```bat
node deploy.mjs
```

Builds and pushes the ARM64 website image, runs `helmfile apply`, restarts the deployments that use `latest` images, then rebuilds the static frontend into `hinst.github.io/dynamic` and pushes it if changed.
