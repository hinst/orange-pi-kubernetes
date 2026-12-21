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

## Database backups

The `solidtime-backup` CronJob runs every Sunday at 03:00 Europe/Berlin,
after both website backups and outside the daylight saving transition hour.
It writes PostgreSQL 19 custom-format dumps to
`/home/orangepi/App/solidtime/backups/SolidTime-YYYY-MM-DD_HH-MM-SS.dump`
on the Pi. Filenames use UTC. Each run reads back the archive with
`pg_restore` before publishing it and keeping the four newest dumps.
Manual runs count toward the same limit.

Check the schedule, recent jobs and logs with

```sh
kubectl -n default get cronjob solidtime-backup
kubectl -n default get jobs --sort-by=.metadata.creationTimestamp
kubectl -n default logs job/<backup-job-name> -c backup
kubectl -n default logs job/<backup-job-name> -c smb
```

For an extra backup, use a unique job name with
`kubectl -n default create job <unique-name> --from=cronjob/solidtime-backup`.
Avoid running it alongside the scheduled job.

To test recovery, use a separate PostgreSQL 19 instance. Create an empty
database owned by the restore user, then run the following against that
instance with the chosen dump available locally.

```sh
pg_restore --exit-on-error --no-owner --no-acl -h <test-host> -U <restore-user> -d <empty-database> <archive.dump>
```

Verify time entry counts and recent dates before using restored data.
For application recovery, preserve the original app and Passport keys
separately. The dumps exclude keys and uploaded files. They share the Pi's
disk with production until copied to the NAS.

### SMB copy

With SMB enabled, the same Job runs `prepare-directory` and `backup` as
init containers. Only after the local dump succeeds does the `smb`
container mount the local directory read-only and copy missing
dumps to `\\192.168.178.1\fritz.nas\VendorC-ProductCode-01\orange-pi-backups\solidtime`.
It compares each copy byte for byte with the local dump and keeps the ten
newest matching UTC filenames. A mismatch fails the job before pruning.
An outage lasting more than four weekly backups can leave gaps on the NAS.
An SMB failure leaves the local dump intact. Kubernetes retries the failed
container in the same Pod. If retries are exhausted, the Job fails.
The NAS stores unencrypted PostgreSQL dumps.

To enable SMB, put the username in `solidtime/smbUsername.txt` and the
password in `solidtime/smbPassword.txt` (Git-ignored, UTF-8 without BOM,
one value per file). The account needs
read, write, rename and delete access in the destination directory.
Deploy Solidtime with the shared `backup-samba` ConfigMap in `default`
by running this command from the repository root.

```powershell
helmfile --kube-context orange-pi -l name=solidtime apply --include-needs
```

Helm reads both files into the `solidtime-backup-smb` Secret and stores
them in release history. Keep both files for future deployments. To rotate
credentials, edit them and redeploy. If both are missing or empty, Helm
omits the SMB Secret, container and script mount. Local backups continue. Providing only one
credential causes rendering to fail.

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
