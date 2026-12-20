#!/bin/sh
set -e
cd /history

if [ ! -d .git ]; then
  echo "Initializing new repository..."
  git init
  git config user.name "backup-bot"
  git config user.email "hinstance@yandex.ru"
fi

TIMESTAMP="$(date +%Y-%m-%d\ %H-%M-%S)"
echo "Committing: Automated backup at $TIMESTAMP"

git add -A
if git diff --cached --quiet; then
  echo "No changes to commit — skipping."
else
  git commit --message="Automated backup at $TIMESTAMP"
fi

echo "Running git gc"
git gc

echo "$(date) Completed successfully"
ls -la /history/

echo "Latest commits"
git log --oneline -5
