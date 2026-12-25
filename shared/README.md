# Shared backups

[Helmfile](../helmfile.yaml) installs the `backup-samba` ConfigMap and Secret
in `default` for [n8n](../n8n/README.md) and [Solidtime](../solidtime/README.md),
and in `hinst-website` for both [website backups](../hinst-website-storage/README.md).
Each chart documents its schedule, NAS subdirectory, remote retention and restore steps.

## Setup

All four jobs require Samba replication. From the repository root, create
two Git-ignored files with one value each, encoded as UTF-8 without a BOM.

| File | Value |
| --- | --- |
| `shared/smbUsername.password.txt` | NAS username |
| `shared/smb.password.txt` | NAS password |

The account needs read, write, rename and delete access in each destination.
Helm fails to render the chart if either value is missing or empty.
Helm stores the credentials in release history.

Use the [cluster deployment](../OPERATIONS.md#deployment) to install both releases.
When deploying one application, include its dependencies, as in this example.

```sh
helmfile --kube-context orange-pi -l name=solidtime apply --include-needs
```

After changing scripts or rotating credentials, update both namespaces with
`helmfile -l name=backup-samba apply --suppress-secrets`.
To check the charts locally, run `helm lint shared hinst-website-storage solidtime n8n`.

## Verification and retention

[backup-postgres.sh](backup-postgres.sh) reads each custom-format dump back
with `pg_restore` before publishing it locally. It keeps the four newest dumps
on the Pi, including manual runs. Restrict access to local and remote copies.
The dumps are unencrypted and may contain sensitive data.

[backup-samba.sh](backup-samba.sh) uses rclone to copy missing files to
`//192.168.178.1/fritz.nas/VendorC-ProductCode-01/orange-pi-backups/`.
It verifies every current local file byte for byte against the NAS before
pruning older remote copies. Rotation matches UTC names of the form
`YYYY-MM-DD_HH-MM-SS.dump` or `YYYY-MM-DD_HH-MM-SS.bundle` and leaves
legacy `.tar.gz` files untouched.

A failed transfer or mismatch prevents remote pruning. Local database dumps
remain available for the next run to retry. An outage lasting more than four
database backups can leave gaps on the NAS.

## Manual database backups

For n8n or Solidtime, set `$cron` to `n8n-backup` or `solidtime-backup`
in PowerShell. Check for active jobs and avoid overlapping the scheduled run.

```powershell
$cron = 'n8n-backup'
kubectl -n default get cronjob $cron
kubectl -n default get jobs --sort-by=.metadata.creationTimestamp
```

Once the previous job has finished, start a new one and check both containers.

```powershell
$job = "$cron-$(Get-Date -Format yyyyMMddHHmmss)"
kubectl -n default create job --from=cronjob/$cron $job
kubectl -n default wait --for=condition=complete job/$job --timeout=16m
kubectl -n default logs job/$job -c backup
kubectl -n default logs job/$job -c smb
```

Both jobs use `restartPolicy: OnFailure`. Kubernetes retries a failed SMB
container in the same pod until the job reaches its retry or time limit.
