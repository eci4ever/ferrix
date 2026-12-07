# Ferrix

**Deploy Docker applications and databases on your own server.**

Ferrix is a self-hosted deployment platform built with Rust, React and Caddy. Manage projects, deployments, domains, backups and team access from one dashboard.

[![Latest release](https://img.shields.io/github/v/release/eci4ever/ferrix?label=release)](https://github.com/eci4ever/ferrix/releases/latest)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)
[![Platform: Linux amd64](https://img.shields.io/badge/platform-Linux%20amd64-2496ED?logo=docker&logoColor=white)](docs/production.md#requirements)
[![Built with Rust](https://img.shields.io/badge/built%20with-Rust-000000?logo=rust&logoColor=white)](Cargo.toml)

[Installation](#installation) · [Documentation](#documentation) · [Releases](https://github.com/eci4ever/ferrix/releases) · [Report an issue](https://github.com/eci4ever/ferrix/issues)

![Ferrix dashboard in dark mode showing workspace navigation, deployment summaries and database and Docker connectivity](docs/images/dashboard.jpg)

*The dashboard of a fresh local workspace. Projects and services appear as you deploy.*

## Features

- **Projects and environments** — organize applications and databases, move services and clone configurations between environments.
- **Application deployments** — deploy Docker images, GitHub repositories or uploaded source archives, with persistent storage, workers, health checks and rollback.
- **Managed databases** — run PostgreSQL, MariaDB, MongoDB and Redis with persistent volumes.
- **Domains and HTTPS** — automatic or custom domains through Caddy, with options for Cloudflare Tunnel and private LAN access.
- **Logs and monitoring** — live service logs, resource usage, deployment history and service terminals.
- **Backups and automation** — scheduled PostgreSQL/MariaDB backups, restore to a new service, S3-compatible storage and scheduled container commands.
- **Teams and API access** — organizations, resource permissions, scoped API keys and two-factor authentication.
- **PHP classroom workflows** — provision student PHP applications with isolated databases on shared MariaDB.

## Installation

Use an Ubuntu/Debian **amd64** VPS with a public IPv4 address, sudo access and inbound ports **80/443** available. With `curl` installed, run:

```sh
curl -fsSL https://raw.githubusercontent.com/eci4ever/ferrix/main/scripts/install.sh | sudo bash
```

The installer uses the **latest stable release**, installs missing prerequisites and Docker when needed, and generates the production configuration and secrets.

1. Press Enter at the domain prompt to use an automatic domain, or enter your own domain pointing to the server.
2. Open the URL displayed by the installer.
3. Register the first account to become the platform administrator, then create a project and deploy a service.

Ferrix controls the host Docker daemon. Use a dedicated server and keep off-host backups of your configuration and service data.

See the [production guide](docs/production.md) for requirements, HTTPS, updates and recovery. Release images are published for **linux/amd64** at [ghcr.io/eci4ever/ferrix](https://github.com/eci4ever/ferrix/pkgs/container/ferrix).

## Documentation

| Guide | What it covers |
| --- | --- |
| [Production](docs/production.md) | Install, configure, update and recover Ferrix |
| [Local development](docs/development.md) | Run the Rust API, frontend and development database |
| [Deployments](docs/deployments.md) | Applications, databases, domains and deployment lifecycle |
| [GitHub deployments](docs/github-deployments.md) | Connect repositories, build Dockerfiles and enable auto-deploy |
| [Application storage](docs/application-storage.md) | Persistent volumes, command arguments and workers |
| [Scheduled backups and S3](docs/scheduled-s3-backups.md) | Database backup schedules and external storage |
| [API keys](docs/api-keys.md) | Give users and agents scoped access to Ferrix |
| [Resource permissions](docs/resource-permissions.md) | Control access to individual services |
| [PHP classroom](docs/php-classroom.md) | Student PHP applications and shared database provisioning |

## Feedback

[Open an issue](https://github.com/eci4ever/ferrix/issues) for a bug or feature request. Include your Ferrix version and steps to reproduce the problem; remove passwords, tokens and private data from logs and screenshots.

## License

Ferrix is licensed under [AGPL-3.0-only](LICENSE).
