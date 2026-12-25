# Orange Pi Kubernetes

This home lab runs a single-node [k3s](https://k3s.io/) cluster on an Orange Pi Zero 2W
(ARM64 Linux). [Helmfile](helmfile.yaml) deploys the charts and their dependencies.

## Charts

| Chart | Purpose |
| --- | --- |
| [web-router](web-router/) | Traefik routing and access controls |
| [hinst-website](hinst-website/README.md) | Personal website |
| [hinst-website-storage](hinst-website-storage/README.md) | Website storage, backups and Git history |
| [web-counter](web-counter/) | Visitor counter |
| [prettier-server](prettier-server/) | Code formatting with Bun |
| [postgre-sql](postgre-sql/README.md) | Shared PostgreSQL server |
| [adminer](adminer/README.md) | Database administration |
| [uptime-kuma](uptime-kuma/) | Uptime monitoring |
| [n8n](n8n/README.md) | Workflow automation and service recovery |
| [solidtime](solidtime/README.md) | Time tracking |
| [dashboard-account](dashboard-account/) | Kubernetes Dashboard service account |
| [shared](shared/README.md) | Database backups and NAS replication |

## Operations

Follow the chart guides for setup, then see [cluster operations](OPERATIONS.md)
for deployment and credential backups. The full deployment also publishes the website frontend.
