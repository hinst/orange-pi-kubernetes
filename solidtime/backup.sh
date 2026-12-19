#!/bin/bash
set -eu

# Only the backup user should be able to read new dumps.
umask 077
cd /backups

# Keep incomplete dumps out of rotation and clean them up on exit.
tmp=$(mktemp .solidtime-XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT

archive="solidtime-$(date -u +%Y%m%dT%H%M%SZ).dump"

pg_dump \
	--format=custom \
	--file="$tmp"

# Read and decompress the entire dump before giving it its final name.
pg_restore \
	--file=/dev/null \
	"$tmp"

mv -- "$tmp" "$archive"

# Sort UTC timestamps oldest first so we can remove all but the newest four.
export LC_ALL=C
files=(solidtime-????????T??????Z.dump)
keep=4

if (( ${#files[@]} > keep )); then
	rm -- "${files[@]:0:${#files[@]}-keep}"
fi

# Log the remaining archives and their sizes.
ls -lh -- solidtime-????????T??????Z.dump
