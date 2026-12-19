#!/bin/sh
set -eu
set -o pipefail
export LC_ALL=C RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_NAS_TYPE=smb
RCLONE_CONFIG_NAS_PASS=$(printf '%s\n' "${SMB_PASSWORD:?Missing SMB password}" | rclone obscure -)
unset SMB_PASSWORD
export RCLONE_CONFIG_NAS_PASS

cd /backups
remote="nas:$SMB_PATH"
pattern='^SolidTime-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}[.]dump$'
inventory=$(mktemp)
trap 'rm -f "$inventory"' EXIT

list_dumps() {
    rclone lsf --files-only "$remote" | sed -En "/$pattern/p" | sort
}

rclone mkdir "$remote"
list_dumps > "$inventory"
count=0
for file in SolidTime-????-??-??_??-??-??.dump; do
    [ -f "$file" ] || continue
    printf '%s\n' "$file" | grep -Eq "$pattern" || continue
    count=$((count + 1))
    if grep -Fxq "$file" "$inventory"; then
        rclone cat "$remote/$file" | cmp "$file" -
    else
        # A failed upload must never enter rotation under its final name.
        staging="$remote/$file.partial"
        rclone copyto --ignore-times "$file" "$staging"
        rclone cat "$staging" | cmp "$file" -
        rclone moveto "$staging" "$remote/$file"
    fi
    echo "Verified $file"
done
[ "$count" -gt 0 ] || { echo "No local Solidtime dumps found" >&2; exit 1; }

# UTC filenames sort chronologically. Never mirror local deletions to SMB.
list_dumps > "$inventory"
excess=$(( $(wc -l < "$inventory") - 10 ))
while IFS= read -r file && [ "$excess" -gt 0 ]; do
    rclone deletefile "$remote/$file"
    echo "Removed $file"
    excess=$((excess - 1))
done < "$inventory"
