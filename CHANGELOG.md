# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Projects: named collections of one account's images and videos. Upload with a `projectId`, filter the gallery and `list_images` by project, and manage them through `/api/projects`, the MCP project tools and the web UI. Deleting a project keeps its assets. Migration `0009_projects`.

## [1.0.0] - 2026-05-03

### Added
- Initial release of DropImg.
- Hono backend with SQLite/Drizzle.
- React/Vite frontend with Tailwind 4.
- Docker-first installation and uninstallation scripts.
- Garage S3 integration.
- Professional repository structure (Badges, CI/CD, Templates, Community files).
