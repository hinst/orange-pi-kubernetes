#!/bin/sh
# shellcheck shell=busybox
# The rclone container runs this script with BusyBox sh.
# Verify every local dump on SMB before pruning older remote backups.
set -e  # Exit if a command fails outside a conditional check.
set -u  # Treat references to unset variables as errors.
set -o pipefail  # Fail a pipeline if any command in it fails.

export LC_ALL=C  # Sort fixed-width UTC timestamps oldest first.
# Only allow literal filename components in the glob and rotation pattern.
case "$BACKUP_PREFIX" in
    ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9_-]*) echo "Invalid BACKUP_PREFIX" >&2; exit 1 ;;
esac
case "$BACKUP_EXTENSION" in
    *[!a-zA-Z0-9.]*|*..*) echo "Invalid BACKUP_EXTENSION" >&2; exit 1 ;;
    .[a-zA-Z0-9]*) ;;
    *) echo "Invalid BACKUP_EXTENSION" >&2; exit 1 ;;
esac
case "$BACKUPS_TO_KEEP" in
    ''|0*|*[!0-9]*) echo "Invalid BACKUPS_TO_KEEP" >&2; exit 1 ;;
esac
timestampPattern='[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}'
extensionPattern=$(printf '%s\n' "$BACKUP_EXTENSION" | sed 's/[.]/[.]/g')
dumpPattern="^${BACKUP_PREFIX}${timestampPattern}${extensionPattern}$"

configure_smb() {
    # Configure rclone's "nas" remote without reading a saved config.
    export RCLONE_CONFIG=/dev/null
    export RCLONE_CONFIG_NAS_TYPE=smb

    # Require a nonempty password and keep it out of command arguments.
    # Assign before exporting so a failure in rclone obscure stops the script.
    RCLONE_CONFIG_NAS_PASS=$(printf '%s\n' "${SMB_PASSWORD:?Missing SMB password}" | rclone obscure -)
    unset SMB_PASSWORD
    export RCLONE_CONFIG_NAS_PASS

    remote="nas:$SMB_PATH"
    rclone mkdir "$remote"
}

list_remote_dumps() {
    # sed prints only matching names and succeeds even when the remote is empty.
    rclone lsf --files-only "$remote" | sed -En "/$dumpPattern/p" | sort
}

is_local_dump() {
    local file="$1"
    # An unmatched shell glob leaves the literal pattern in the loop.
    [ -f "$file" ] && printf '%s\n' "$file" | grep -Eq "$dumpPattern"
}

remote_has_dump() {
    local file="$1"
    local inventory="$2"
    # Match the entire filename literally.
    printf '%s\n' "$inventory" | grep -Fx "$file" > /dev/null
}

verify_copy() {
    local file="$1"
    local remotePath="$2"
    # cmp reads the remote bytes from stdin (-). Any mismatch stops the script.
    rclone cat "$remotePath" | cmp "$file" -
}

upload_new_dump() {
    local file="$1"
    local staging="$remote/$file.partial"

    # Replace any interrupted upload. Publish only after verifying every byte.
    rclone copyto --ignore-times "$file" "$staging"
    verify_copy "$file" "$staging"
    rclone moveto "$staging" "$remote/$file"
}

sync_local_dumps() {
    local file inventory
    local verifiedCount=0

    # Cache one listing for all remote_has_dump checks.
    inventory=$(list_remote_dumps)
    for file in "$BACKUP_PREFIX"????-??-??_??-??-??"$BACKUP_EXTENSION"; do
        if ! is_local_dump "$file"; then
            continue
        fi

        if remote_has_dump "$file" "$inventory"; then
            # Never overwrite an existing backup, even if its contents differ.
            verify_copy "$file" "$remote/$file"
        else
            upload_new_dump "$file"
        fi
        echo "Verified $file"
        verifiedCount=$((verifiedCount + 1))
    done

    # An empty directory could mean the backup volume is unavailable.
    if [ "$verifiedCount" -eq 0 ]; then
        echo "No local backups found for $BACKUP_PREFIX" >&2
        exit 1
    fi
}

prune_remote_dumps() {
    local inventory
    inventory=$(list_remote_dumps)

    # Use this function's arguments as a queue, oldest first. Splitting is
    # safe because dumpPattern excludes whitespace and wildcard characters.
    # shellcheck disable=SC2086
    set -- $inventory
    # $# is the queue length, $1 is the oldest dump, and shift removes it.
    while [ "$#" -gt "$BACKUPS_TO_KEEP" ]; do
        rclone deletefile "$remote/$1"
        echo "Removed $1"
        shift
    done
}

cd /backups
configure_smb
sync_local_dumps
prune_remote_dumps
