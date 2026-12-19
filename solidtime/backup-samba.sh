#!/bin/sh
# Verify every local SolidTime dump on SMB before pruning older remote backups.
set -e  # Exit if a command fails outside a conditional check.
set -u  # Treat references to unset variables as errors.
set -o pipefail  # Fail a pipeline if any command in it fails.

# Sort filenames consistently and configure rclone's "nas" remote through
# environment variables. /dev/null keeps rclone from reading a saved config.
export LC_ALL=C RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_NAS_TYPE=smb

# Fail if the password is missing or empty. Pass it through standard input
# to keep it out of command arguments. rclone's obscured value is reversible.
RCLONE_CONFIG_NAS_PASS=$(printf '%s\n' "${SMB_PASSWORD:?Missing SMB password}" | rclone obscure -)
unset SMB_PASSWORD
export RCLONE_CONFIG_NAS_PASS

cd /backups
remote="nas:$SMB_PATH"
# Only complete names like SolidTime-2026-12-19_00-46-21.dump qualify for rotation.
pattern='^SolidTime-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}[.]dump$'

# Cache the remote filenames in a temporary file and remove it on exit.
inventory=$(mktemp)
trap 'rm -f "$inventory"' EXIT

list_dumps() {
    # sed -E enables extended regex syntax. With -n, only matches print (p).
    # Fixed-width UTC timestamps sort oldest first.
    rclone lsf --files-only "$remote" | sed -En "/$pattern/p" | sort
}

rclone mkdir "$remote"
list_dumps > "$inventory"

count=0
for file in SolidTime-????-??-??_??-??-??.dump; do
    # Skip an unmatched glob. Each ? can match any character, so check the digits too.
    [ -f "$file" ] || continue
    printf '%s\n' "$file" | grep -Eq "$pattern" || continue
    count=$((count + 1))
    # grep -Fxq quietly checks for a literal filename on a whole line.
    if grep -Fxq "$file" "$inventory"; then
        # cmp reads the remote bytes from stdin (-). A mismatch stops the
        # script before it can overwrite the existing backup or prune others.
        rclone cat "$remote/$file" | cmp "$file" -
    else
        # Always replace any leftover partial upload. Rename it only after
        # the remote copy matches the local dump byte for byte.
        staging="$remote/$file.partial"
        rclone copyto --ignore-times "$file" "$staging"
        rclone cat "$staging" | cmp "$file" -
        rclone moveto "$staging" "$remote/$file"
    fi
    echo "Verified $file"
done

# An empty local directory could mean the backup volume is unavailable.
# Leave the remote backups untouched in that case.
[ "$count" -gt 0 ] || { echo "No local Solidtime dumps found" >&2; exit 1; }

# Refresh the list after uploads. Keep the 10 newest dumps on SMB independently
# of local retention. Each line in the inventory represents one remote dump.
list_dumps > "$inventory"
excess=$(( $(wc -l < "$inventory") - 10 ))
while IFS= read -r file && [ "$excess" -gt 0 ]; do
    # deletefile removes only this single remote file.
    rclone deletefile "$remote/$file"
    echo "Removed $file"
    excess=$((excess - 1))
done < "$inventory"
