# PostgreSQL

PostgreSQL 19, tuned for low memory on the Orange Pi.

## Restarts

The [deployment script](../deploy.mjs) waits for PostgreSQL readiness.
To refresh the `postgres:19` image manually, restart the Deployment during
maintenance. The pod uses `imagePullPolicy: Always`. A restart briefly
interrupts all database clients, including Solidtime and the n8n watchdog.

```bat
kubectl rollout restart deployment/postgre-sql --namespace=default
kubectl rollout status deployment/postgre-sql --namespace=default --timeout=300s
```

## Upgrade measurements

| Time (Europe/Berlin) | Server | Pod age | Working set (`kubectl top pod`) | Cgroup usage (`memory.current`) |
| --- | --- | --- | --- | --- |
| 2026-12-19 17:40 | 18.6 | 5d 1h | 116 MiB | 137,887,744 bytes |
| 2026-12-19 17:49 | 19.0 | 2m 44s | 140 MiB | 170,684,416 bytes |

These are individual samples for the database pod with a 300 MiB limit.
Cgroup usage includes inactive file cache. Compare working sets under similar
load after the database cache has warmed up. The 19.0 sample followed a
statistics refresh and two application database dump checks.

The upgrade used `pg_upgrade --copy`. On the Pi, the pre-upgrade files are
under `/home/orangepi/App/postgre-sql/18/docker` and the compressed
`pg_dumpall` backup is in `/home/orangepi/App/postgre-sql/backup-18-20261219/`.
Both are on the same disk as the active cluster. Neither contains writes
made after the upgrade. Switching directly back to 18 would lose those writes.

## Memory tuning

The [Deployment](templates/deployment.yaml) limits PostgreSQL to 10 connections
and 300 MiB of memory. Using [this rough estimate](https://stackoverflow.com/questions/28844170/how-to-limit-the-memory-that-is-available-for-postgresql-server)
with 128 MB of shared buffers, 8 MB of temporary buffers and 4 MB of work memory
gives `128 + (8 + 4) × 10 = 248 MB`. Actual usage depends on the workload.
