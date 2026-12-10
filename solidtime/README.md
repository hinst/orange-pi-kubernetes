# Solidtime

Time tracking: https://docs.solidtime.io/self-hosting/guides/docker
adapted from Docker Compose to Helm for the Orange Pi k3s cluster.

## Components

The official multi-arch image `solidtime/solidtime` (ARM64 supported) runs in
three container modes, like the docker-compose example:

* `solidtime-app` — HTTP server (FrankenPHP/Octane), port 8000, NodePort **30003**
* `solidtime-scheduler` — Laravel scheduler (cron-like tasks)
* `solidtime-queue` — queue worker (async jobs, e.g. emails)

Database: a separate `solidtime` database + user on the shared `postgre-sql`
server, created automatically by the `solidtime-db-init` Job.
Migrations run automatically on app startup (`AUTO_DB_MIGRATE=true`).

Open: http://192.168.178.29:30003

## First-time setup

1. Generate secrets (gitignored local files, never overwritten):

   ```bat
   node solidtime/generate-keys.mjs
   ```

2. Set your email in `values.yaml` → `superAdmins` (for the /admin panel).

3. Deploy: `node deploy.mjs` (or `helmfile apply`).

4. Create your user (registration is off by default):

   ```bat
   kubectl exec deployment/solidtime-scheduler -- php artisan admin:user:create "Firstname Lastname" "you@example.com" --verify-email
   ```

   The command prints a random password. Log in at http://192.168.178.29:30003
   and change it in the user settings. Super admins (see `superAdmins`) can
   also manage users in the /admin panel.

## Notes

* **Single worker**: FrankenPHP is pinned to 1 worker via a ConfigMap override
  of the Octane supervisord config (`templates/configmap-octane.yaml`) — enough
  for one user, saves RAM. Re-check that file when bumping the image version.
* **Email**: `MAIL_MAILER=log` — verification/password-reset emails are written
  to the container logs (`kubectl logs deployment/solidtime-queue`), since there
  is no SMTP server in the homelab. Configure SMTP in `templates/secret.yaml`
  when needed.
* **PDF export**: needs Gotenberg (headless Chromium, heavy on RAM).
  Enable with `gotenberg.enabled: true` in `values.yaml`.
* **Storage**: hostPath `/home/orangepi/App/solidtime/storage` on the Pi,
  prepared automatically by an init container (no manual mkdir/chown needed).
* **Updates**: bump `image` tag in `values.yaml`, then `helmfile apply`.
  Migrations run automatically. https://hub.docker.com/r/solidtime/solidtime/tags
* **Desktop client / browser extension / API tokens**: create OAuth clients
  with `kubectl exec deployment/solidtime-scheduler -- php artisan passport:client ...`
  as described in the official Docker guide (steps 9–11).
* Telemetry is disabled; the update check is kept (shows new versions in /admin).
