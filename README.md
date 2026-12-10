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
* max_connections = 20
    * Default is 100, I set 20 (hinst-website + adminer + solidtime app/scheduler/queue)
* Calculation: 128 + (8 + 4) * 20 = 368

To sum it up, PostgreSQL should use up to around 400 MB of memory
