#!/bin/bash
set -e  # Exit if a command fails outside a conditional check.
set -u  # Treat references to unset variables as errors.

backupDir="/backups"
backupsToKeep=4

cd "$backupDir"
timestamp=$(date -u +%Y-%m-%d_%H-%M-%S)
backupFile="$timestamp.dump"

# Keep unfinished files out of rotation and clean them up on exit.
tempFile=$(mktemp ".backup.XXXXXXXX")
trap 'rm -f -- "$tempFile"' EXIT

echo "Creating $backupFile"
pg_dump \
	--format=custom \
	--file="$tempFile"

# Read and decompress the entire dump before publishing it.
pg_restore --file=/dev/null "$tempFile"
mv -- "$tempFile" "$backupFile"

# Sort timestamped filenames oldest first, regardless of the system locale.
export LC_ALL=C
backups=()
for file in ????-??-??_??-??-??.dump; do
	if [[ -f "$file" && "$file" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}\.dump$ ]]; then
		backups+=("$file")
	fi
done
fileCount=${#backups[@]}

if (( fileCount > backupsToKeep )); then
	backupsToRemove=$((fileCount - backupsToKeep))
	rm -- "${backups[@]:0:backupsToRemove}"
	backups=("${backups[@]:backupsToRemove}")
fi

# Log the remaining backups and their sizes.
ls -lh -- "${backups[@]}"
