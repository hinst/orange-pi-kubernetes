# Web router

The two website routes share the `compress` middleware. The chart installs
`compress-lightweight` as a local Go plugin via a read-only ConfigMap in
`kube-system`. The plugin source checksum triggers a Traefik rollout when
the code changes. Editing compression settings alone updates the middleware.

## First installation on an existing router

k3s reconciles the Traefik HelmChartConfig asynchronously. Switching the
middleware before the plugin loads can temporarily disable both website routes.
From the repository root, stage the first upgrade with built-in gzip enabled.

```powershell
helmfile -l name=web-router apply --set compression.usePlugin=false
kubectl -n kube-system get deployment traefik -o yaml | Select-String compress-lightweight
```

Once the deployment shows the plugin argument, check that the new pods are
ready and the logs report `Plugins loaded` for `compress-lightweight`.

```powershell
kubectl -n kube-system rollout status deployment/traefik
kubectl -n kube-system logs deployment/traefik | Select-String 'plugin'
```

Activate the plugin with `helmfile -l name=web-router apply`. Set
`compression.usePlugin` to `false` in [values.yaml](values.yaml) and reapply
to switch back to built-in gzip while keeping the plugin mounted.

## Tuning

In [values.yaml](values.yaml), `level` defaults to 1 (fastest). Go gzip also
supports -2 (Huffman only), -1 (Go default), 0 (uncompressed gzip blocks)
and 2 through 9 (increasing compression effort).

The default minimum body size is 1024 bytes. Responses that flush before
reaching the threshold stay uncompressed. The plugin skips range requests,
already encoded content, event streams, gRPC and the configured media types.
Clients must accept gzip explicitly or through a wildcard.

Run `go test ./...` from [compress-lightweight](compress-lightweight/) and
`helm lint web-router` from the repository root.
