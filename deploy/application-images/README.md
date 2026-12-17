# Patched Application starter image

The new Application form suggests a maintained Nginx image instead of the mutable
upstream `nginx:alpine` tag. The registry reference is pinned in
`apps/web/src/application-defaults.ts`. Users can replace it with their own image.
The API still requires an explicit image reference; no server-side rewrite or
fallback is added to configuration saves, deployment, rollback or source builds.

Existing application images, credentials, volumes, domains and snapshots remain
unchanged. GitHub/upload Dockerfiles are not rewritten. Saving or redeploying an
existing application retains its chosen image. Every image still passes Ferrix's
normal deployment scan; publication does not grant a scan exemption.

## Published image

```text
ghcr.io/eci4ever/ferrix-application-nginx@sha256:8f2b587962186bac2f0d2b50e064cec503e2879d96747b2e44b2ec94093c855e
```

Package: `ghcr.io/eci4ever/ferrix-application-nginx`, version tag `effd603364fd`.
Supported platform: **linux/amd64**.

[Publication and scan evidence](https://github.com/eci4ever/ferrix/actions/runs/50011533055).
This publication recorded no vulnerabilities. Future vulnerability database
updates can change the result, so deployment-time scanning remains mandatory.

The Dockerfile pins the official upstream image digest and upgrades Alpine
packages without deleting package inventories or adding vulnerability ignores.
It preserves the official entrypoint, port 80, `/usr/share/nginx/html` web root,
configuration paths and SIGQUIT stop signal.

## When the scan blocks a deployment

Check **Deployments → Image scan** for the installed and fixed package versions.
For a starter service still using `nginx:alpine`, review the pinned image above,
save it in Configuration and redeploy. Keep custom images and source builds on
their own update path. If the pin itself is blocked, rebuild with updated packages,
scan and publish a new digest, then update both the web default and the standalone
client in `scripts/agents/deploy-image.py`. Verify the form and deployment gate
against a disposable local database with Docker running.

```sh
python3 scripts/agents/test_deploy_image.py
python3 scripts/tests/services-ui.py default-image-live.spec.ts
```

## Build and verify

```sh
docker build --platform linux/amd64 -f deploy/application-images/Dockerfile \
  --target nginx -t ferrix-patched/nginx:local .
python3 scripts/tests/application-images.py --image ferrix-patched/nginx:local
```

The test uses uniquely named containers with no published ports or external
network. It checks the default page, a mounted HTML/JavaScript site, JavaScript
content type, restart and graceful stop, then removes only its fixtures.

The **Application images** workflow builds amd64, scans with the same fixable
HIGH/CRITICAL gate used by Ferrix, runs these checks, then publishes the tested
image without rebuilding. Trigger it with a `nginx-images-*` tag, or manually
once the workflow exists on the default branch. The commit-derived version tag
is not intentionally overwritten. Confirm anonymous access before updating the
form's default digest. Publication does not release or upgrade Ferrix itself.
