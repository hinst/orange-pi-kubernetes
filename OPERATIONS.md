# Cluster operations

Run commands from the repository root. Git ignores `*.password.txt` and
`*.key-file.txt`. Prepare the local files described in the [chart guides](README.md#charts),
including the required [NAS credentials](shared/README.md#setup).

## Deployment

Run `helmfile apply` to apply the charts in dependency order.
For a full deployment, run `node deploy.mjs`. The [script](deploy.mjs) expects
`hinst-website` (including `frontend`), `hinst.github.io`, `prettier-server`
and `web-counter` checked out alongside this repository.

1. Build and push four ARM64 images to the local registry at `192.168.178.29:5000`.
2. Apply the charts and wait for [PostgreSQL](postgre-sql/README.md#restarts) readiness.
3. Restart the website, Web Counter, Adminer and Prettier Server in order,
   waiting for each rollout. Fresh pods pull `:latest` even if the tag is unchanged.
4. Rebuild the static frontend in `hinst.github.io/dynamic`, commit and push any changes.

Helm can replace pods when their templates change. After a Secret-only update,
restart any pods that read the changed values through environment variables.

## Credential backups

On Windows, run `node backup-keys.mjs` from the repository root after changing credentials.
The script saves an unencrypted ZIP in `B:\Storage\Keys\Orange-Pi` with the original relative paths
of all `*.password.txt` and `*.key-file.txt` files outside Git metadata and dependency directories.
After verification, it keeps the eight newest ZIPs named like `2026-12-25T16-14-49.123Z.zip`.
Reserve this filename format for credential backups in that folder.
Restrict access to the backup folder. Anyone who can read the ZIP can read the credentials.
