# Adminer

[Traefik](../web-router/templates/ingressroute-web.yaml) protects `/adminer` with basic auth.
For the Adminer login plugin, put the password in `adminer/login.password.txt`.
Helm supplies it through the `adminer-login` Secret. When migrating from the
hardcoded password, rebuild the image using the [full deployment](../OPERATIONS.md#deployment).
