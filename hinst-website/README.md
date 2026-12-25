# Personal website

This chart runs the [Go and React website](https://github.com/hinst/hinst-website)
in the `hinst-website` namespace. The [update CronJob](templates/update.yaml)
runs daily at 22:15 cluster time. The [migration Job](templates/migration.yaml)
is suspended until manually resumed.

See [website storage](../hinst-website-storage/README.md) for database and Git
recovery and [deployment](../OPERATIONS.md#deployment) for frontend publication.
