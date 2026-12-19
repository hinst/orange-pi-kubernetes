#!/bin/bash
set -e  # Exit if a command fails outside a conditional check.
set -u  # Treat references to unset variables as errors.

backupDir="/backups"
backupsToKeep=4

cd "$backupDir"
timestamp=$(date -u +%Y-%m-%d_%H-%M-%S)
backupFile="SolidTime-$timestamp.dump"

# Keep unfinished files out of rotation and clean them up on exit.
tempFile=$(mktemp .SolidTime-XXXXXXXX)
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
backups=(SolidTime-????-??-??_??-??-??.dump)
fileCount=${#backups[@]}

if (( fileCount > backupsToKeep )); then
	backupsToRemove=$((fileCount - backupsToKeep))
	rm -- "${backups[@]:0:backupsToRemove}"
fi

# Log the remaining backups and their sizes.
ls -lh -- SolidTime-????-??-??_??-??-??.dump
