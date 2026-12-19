#!/bin/bash
set -e  # Exit if a command fails outside a conditional check.
set -u  # Treat references to unset variables as errors.

backupDir="/data/hinst-website-backups"
backupsToKeep=4

cd "$backupDir"
timestamp=$(date -u +%Y-%m-%d_%H-%M-%S)
backupFile="backup_$timestamp.tar.gz"

# Keep unfinished files out of rotation and clean them up on exit.
tempDir=$(mktemp -d .hinst-website-XXXXXXXX)
cleanup() {
	rm -f -- "$tempDir/dump.sql" "$tempDir/$backupFile"
	rmdir -- "$tempDir"
}
trap cleanup EXIT

echo "Creating $backupFile"
pg_dump \
	--dbname=hinst-website \
	--host=postgre-sql.default.svc \
	--port=5432 \
	--username=hinst_website \
	--clean --if-exists \
	--file="$tempDir/dump.sql"

# Keep dump.sql at the archive root and verify it before publishing.
tar --create --gzip --file="$tempDir/$backupFile" --directory="$tempDir" dump.sql
tar --compare --gzip --file="$tempDir/$backupFile" --directory="$tempDir" dump.sql
mv -- "$tempDir/$backupFile" "$backupFile"

# Sort timestamped filenames oldest first, regardless of the system locale.
export LC_ALL=C
backups=(backup_????-??-??_??-??-??.tar.gz)
fileCount=${#backups[@]}

if (( fileCount > backupsToKeep )); then
	backupsToRemove=$((fileCount - backupsToKeep))
	rm -- "${backups[@]:0:backupsToRemove}"
fi

# Log the remaining backups and their sizes.
ls -lh -- backup_????-??-??_??-??-??.tar.gz
