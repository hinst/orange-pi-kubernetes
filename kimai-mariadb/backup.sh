#!/bin/bash
set -ex
backupDir="/data/kimai-backups"
backupsToKeep=4

# Save new backup
cd "$backupDir"
echo "Dumping SQL"
mariadb-dump --host=kimai-mariadb.kimai.svc --port=3306 --user=root \
	--single-transaction --databases kimai --result-file=dump.sql

dateTimeString="$(date +%Y-%m-%d_%H-%M-%S)"
backupFile="$backupDir/backup_$dateTimeString.tar.gz"
echo "Compressing $backupFile"
tar --create --auto-compress --file="$backupFile" dump.sql
rm dump.sql

# Delete old backups
mapfile -t filesToRemove < <(find "$backupDir" -maxdepth 1 -type f | sort | head -n -$backupsToKeep)
for fileToRemove in "${filesToRemove[@]}"
do
	echo "Removing old backup: $fileToRemove"
	rm "$fileToRemove"
done

echo "$(date) Completed"
ls -l -h "$backupDir"
