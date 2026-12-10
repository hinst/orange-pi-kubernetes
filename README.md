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
| `adminer` | Database web UI behind basic auth |
| `dashboard-account` | Service account for the Kubernetes Dashboard |
| `kimai` | [Kimai](https://www.kimai.org/) time tracker (official ARM64 image), LAN-only on NodePort 30003 |
| `kimai-mariadb` | MariaDB 11.8 LTS dedicated to Kimai, tuned for low memory, weekly backups with rotation |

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
    * Default is 100, I set 10
* Calculation: 128 + (8 + 4) * 10 = 248

To sum it up, PostgreSQL should use up to around 250 MB of memory

## Kimai

Self-hosted time tracker in the `kimai` namespace: the `kimai` app (PHP/Apache, official
multi-arch image `kimai/kimai2:2`) plus its own `kimai-mariadb` database. Kimai only supports
MySQL/MariaDB, so it cannot reuse the shared PostgreSQL.

* URL: http://192.168.178.29:30003 (NodePort like uptime-kuma, because Kimai does not support
  serving under a subpath behind the web-router; this also keeps it LAN-only)
* Login: `admin@example.com` (set `ADMINMAIL` in `kimai/templates/deployment.yaml`),
  password in `kimai/adminPassword.txt`
* Secret files (gitignored): `kimai/appSecret.txt`, `kimai/databaseUrl.txt`, `kimai/adminPassword.txt`,
  `kimai-mariadb/rootPassword.txt`, `kimai-mariadb/kimaiPassword.txt`.
  The password inside `databaseUrl.txt` must match `kimaiPassword.txt`.
* Data lives in `/home/orangepi/App/kimai-var` (uploads, invoices, plugins);
  weekly `mariadb-dump` backups (keep 4) in `/home/orangepi/App/kimai-backups`
* Memory: MariaDB is capped at 300Mi (`innodb-buffer-pool-size=64M`, `max-connections=10`,
  `performance-schema=OFF`), Kimai at 512Mi (PHP `memory_limit` default 256M)

One-time setup on the Orange Pi (hostPath directories; MariaDB runs as UID 1000 and the
entrypoint cannot chown when non-root, the Kimai entrypoint chowns its own dir as root):

```bash
mkdir -p /home/orangepi/App/kimai-mariadb /home/orangepi/App/kimai-var /home/orangepi/App/kimai-backups
sudo chown 1000:1000 /home/orangepi/App/kimai-mariadb /home/orangepi/App/kimai-backups
```
