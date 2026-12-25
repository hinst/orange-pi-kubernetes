# Website storage

This chart provides persistent volumes for the website and Web Counter,
a Git repository for website data and a [Gitweb viewer](GitWeb.md).
Both Sunday jobs run in the `hinst-website` namespace and require
[shared NAS replication](../shared/README.md). Times below use the cluster clock.

## Database backups

At midnight, `hinst-website-backup` saves a dump in
`/home/orangepi/App/hinst-website-backups`. The NAS keeps the newest 10 dumps
in the `hinst-website` subdirectory.

To test a restore, create an empty test database and run `pg_restore --exit-on-error --dbname=TEST_DATABASE YYYY-MM-DD_HH-MM-SS.dump` with the actual database and file names. The old SQL backups included cleanup commands. For custom dumps, add `--clean --if-exists` only when you intend to drop and replace existing objects.

## Git history backups

At 01:00, `hinst-website-history-backup` exports website data and commits
changes to the local repository. The next init container creates and verifies
a standalone bundle with `git bundle create --all`. It includes all branches,
tags and reachable history. It excludes uncommitted files, configuration and hooks.

The NAS keeps the newest 10 bundles in `hinst-website-history`.
If replication fails, rerun the job to create a fresh bundle.

To restore, copy a bundle from the NAS to a local file named `history.bundle` and run the following in a fresh directory.

```sh
git clone history.bundle restored-history
git -C restored-history fsck --full
git -C restored-history log -1
```
