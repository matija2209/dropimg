# DropImg

<div align="center">

![DropImg Header](https://img.buildwithmatija.com/api/images/l2lqr2ap/file/original)

**A lightweight, clean, and Docker-first self-hosted image hosting application.**

[![MIT License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/matija2209/dropimg.svg)](https://github.com/matija2209/dropimg/stargazers)
[![GitHub issues](https://img.shields.io/github/issues/matija2209/dropimg.svg)](https://github.com/matija2209/dropimg/issues)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D%2024-brightgreen.svg)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-blue.svg)](https://www.docker.com/)

[Quick Start](#quick-start) • [CLI](#cli-for-sharing-images-between-agents) • [Features](#features) • [Roadmap](ROADMAP.md) • [Architecture](#architecture) • [Development](#development) • [Contributing](#contributing)

</div>

---

**DropImg** is built for simplicity and speed. It allows you to drag, drop, or paste images to get instant public URLs for sharing. It follows a modern "single app" architecture, combining a React frontend with a Hono backend, backed by SQLite for metadata and S3-compatible storage (Garage) for files.

## Roadmap

We have an ambitious plan to evolve DropImg into a production-ready image platform. Key future features include:
- **AI Image Naming:** SEO-friendly name generation using LLMs.
- **Rate Limiting:** IP and endpoint-based usage controls.
- **BullMQ Background Jobs:** Asynchronous processing for long-running AI tasks.
- **Privileged Access:** Super admin controls and operation monitoring.

Check out the full [**ROADMAP.md**](ROADMAP.md) for details on our phases and priorities.

---

## Quick Start

DropImg is designed to be deployed with **zero local dependencies**. You do NOT need Node.js, npm, or a database installed on your VPS. Docker handles everything.

### Prerequisites
- A Linux VPS (Ubuntu/Debian recommended)
- `git` and `curl` installed

### One-Click Installation
```bash
git clone https://github.com/matija2209/dropimg.git
cd dropimg
./install.sh
```

### What the script does:
1. **Docker Check:** Automatically installs Docker and Docker Compose if they aren't found.
2. **Interactive Configuration:** Prompts you for App Name, Port, Public URL, Admin Token, and optional background-removal API access.
3. **Authentication Choice:** You can choose between a private setup (User Auth + Admin Access) or a Public Mode (No mandatory login).
4. **Storage Provisioning:** Initializes **Garage S3**, creates the `dropimg` bucket, and generates access keys.
5. **Environment Setup:** Creates a `.env` file with all your settings.
6. **Launch:** Starts all containers in the background.

Once finished, your app will be live at the URL you configured!

### Public Mode (No Authentication)
During installation, you can choose to disable authentication. In **Public Mode**:
- Anyone can upload images without an account.
- The gallery is shared and shows all images uploaded anonymously.
- Administrative tasks (like deletion) can still be performed using the `ADMIN_TOKEN`.

### Uninstallation
To remove the application and stop all services:
```bash
./uninstall.sh
```

**CLI Options:**
- `./uninstall.sh --yes`: Non-interactive, deletes **everything** (containers, data, and config).
- `./uninstall.sh --keep-data`: Non-interactive, stops services but **preserves** all files.

### Updating
To update DropImg to the latest version while preserving your data:

1. **Pull the latest changes:**
   ```bash
   git pull origin main
   ```
2. **Rebuild and restart:**
   ```bash
   docker compose up --build -d
   ```

*Note: Database migrations are applied automatically by the API service on startup. Your existing S3 credentials and database will be preserved.*

---

## CLI for sharing images between agents

The `dropimg` command works in any agent environment with Node.js 22+ and network access to DropImg. Build the package from the repository root, then install the resulting tarball in each agent environment.

```bash
npm pack --workspace=@dropimg/cli
npm install -g ./dropimg-cli-0.1.0.tgz
```

Create a separate personal API key for each uploading agent and inject it as the `DROPIMG_API_KEY` environment variable through that agent's secret configuration. Generate a key from **Admin → API Keys & Agent Access** or use the [API key endpoint](docs/mcp.md#generating-a-personal-api-key). Each key can be revoked independently.

```bash
# Agent A uploads a local image and shares the URL printed to stdout.
dropimg upload ./diagram.png

# Agent B saves that image in its own workspace using the shared URL.
dropimg download "$IMAGE_URL" -o ./diagram.png
```

The uploader also accepts public image URLs. Use `--json` when you need the image ID, preview URL, or variant URLs in addition to the direct URL.

```bash
dropimg upload https://example.com/photo.jpg --alt "Project photo" --json
dropimg download "$IMAGE_ID" --variant thumbnail -o ./thumb.webp
```

Pass several files or URLs to upload them as one batch, so another agent gets every image from a single link. The command prints each image URL, then the batch ID and batch page. `--label` names the batch, and `--json` prints the batch with every item from `GET /api/batches/:id`.

```bash
# Agent A uploads three screenshots as one batch.
dropimg upload ./a.png ./b.png ./c.png --label "Checkout screenshots"

# Agent B saves every image in the batch, by batch ID or batch page URL, into a directory.
dropimg download "$BATCH_ID" -o ./screenshots
dropimg download https://img.buildwithmatija.com/b/bat_xxxxxxxxxxxx --variant thumbnail -o ./thumbs
```

Batch downloads need no API key. The directory is created if missing, files are named `<image id>.<ext>` (`<image id>-<variant>.<ext>` with `--variant`), items without the requested variant are skipped with a warning, and an existing file stops the download. If an upload in a batch fails, the command names the file and how many files the batch already holds.

Images are uploaded to `https://img.buildwithmatija.com` by default. Set `DROPIMG_BASE_URL` to the origin of your DropImg instance for uploads and downloads by ID. PNG, JPEG, WebP, and GIF uploads default to a 20 MiB limit. Set `DROPIMG_MAX_UPLOAD_MB` to match a different server limit.

Anyone with the image URL can download it without an API key. The download destination's parent directory must exist. If the destination file already exists, the command preserves it and reports an error.

## Features

- **Multi-User Support:** Built-in authentication with support for both Admin and Regular users.
- **Private Galleries:** Every user has their own private gallery. You only see what you upload.
- **Admin Dashboard:** Privileged access to view and manage all images across the entire platform.
- **Instant Upload:** Support for Drag & Drop and Clipboard Paste.
- **Built-in Image Tools:** Compress JPGs, convert PNGs to JPG, strip metadata, or remove backgrounds directly from the uploader.
- **Modern Stack:** React 19, Vite 8, Hono, and Tailwind CSS 4.
- **S3-Compatible Storage:** Built-in integration with [Garage](https://garagehq.deuxfleurs.fr/).
- **SQLite + Drizzle:** Zero-config metadata storage with automatic migrations and ownership tracking.
- **Proxied Serving:** Clean URLs (`/raw/:id`) and private S3 bucket support. Direct URLs remain public for easy sharing.
- **CDN Delivery:** Set `CDN_URL` and raw media URLs, embeds and responsive `<picture>` markup are served from your CDN host.
- **Private PDF Documents:** Upload PDFs that stay private and are shared through expiring signed links, served from the CDN host.
- **Model Context Protocol (MCP) Server:** Native MCP support for Claude Desktop, Cursor, and remote AI tools to upload, retrieve, list, and embed images. See [MCP Documentation](docs/mcp.md).

---

## S3 Ecosystem Integration

DropImg is built from the ground up to be **S3-native**. Because it uses the standard S3 protocol, it can seamlessly integrate into your existing workflow or share storage with other applications:

- **Shared Storage:** You can point DropImg to the same bucket used by other S3-aware systems. For example, it works perfectly alongside **Payload CMS** using the [`@payloadcms/storage-s3`](https://www.npmjs.com/package/@payloadcms/storage-s3) adapter.
- **Provider Agnostic:** Use any S3-compatible provider including AWS S3, Cloudflare R2, Backblaze B2, Minio, or the built-in Garage S3.
- **Standard Tooling:** Manage your assets directly using industry-standard tools like `aws-cli`, `rclone`, or Cyberduck.

### **Example: Connecting Payload CMS**
Because DropImg and Payload use the same S3 environment variables, integration is a breeze:

```typescript
import { s3Storage } from '@payloadcms/storage-s3'

export default buildConfig({
  plugins: [
    s3Storage({
      collections: {
        'media': true,
      },
      bucket: process.env.S3_BUCKET,
      config: {
        endpoint: process.env.S3_ENDPOINT,
        credentials: {
          accessKeyId: process.env.S3_ACCESS_KEY_ID,
          secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
        },
        region: process.env.S3_REGION,
        forcePathStyle: true,
      },
    }),
  ],
})
```

---

## Authentication & User Roles (Optional)

DropImg uses **Better Auth** for secure, session-based authentication. This can be enabled or disabled during installation.

### **How it Works (Bootstrapping)**
DropImg is designed for "zero-touch" configuration:
1.  **The First User is Admin:** The very first person to sign up on a new installation is automatically granted the `admin` role. No manual database updates are required.
2.  **Subsequent Signups:** All users who register after the first one are assigned the `user` role.
3.  **Data Isolation:** Regular users can CRUD their own images but cannot see or delete images belonging to others.
4.  **Admin Powers:** Admins have a dedicated dashboard to monitor and manage all assets on the platform.

### **Environment Variables**
If you are configuring manually, add these to your `.env`:
| Variable | Description |
|----------|-------------|
| `BETTER_AUTH_SECRET` | 32+ character random string (generated by `install.sh`) |
| `BETTER_AUTH_URL` | The public URL of your app (e.g., `https://img.example.com`) |

---

## Tech Stack

<details>
<summary>Click to expand</summary>

| Category | Technology |
|----------|------------|
| **Frontend** | ![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB) ![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white) ![TailwindCSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=flat-square&logo=tailwind-css&logoColor=white) |
| **Backend** | ![Hono](https://img.shields.io/badge/Hono-E36002?style=flat-square&logo=hono&logoColor=white) ![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=node.js&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat-square&logo=typescript&logoColor=white) |
| **Database** | ![SQLite](https://img.shields.io/badge/SQLite-07405E?style=flat-square&logo=sqlite&logoColor=white) ![Drizzle](https://img.shields.io/badge/Drizzle_ORM-C5F74F?style=flat-square&logo=drizzle&logoColor=black) |
| **Storage** | ![Garage](https://img.shields.io/badge/Garage_S3-FF9900?style=flat-square&logo=amazons3&logoColor=white) |
| **DevOps** | ![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white) ![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?style=flat-square&logo=cloudflare&logoColor=white) |

</details>

---

## Architecture

```mermaid
graph TD
    User([User]) -->|Browser| Web[React / Vite Frontend]
    Web -->|API Requests| API[Hono API / Node.js]
    API -->|Background removal proxy| Photoroom[Photoroom API]
    API -->|Metadata| DB[(SQLite DB)]
    API -->|Object Storage| S3[(Garage S3 / Local Disk)]
```

---

## Project Structure

```text
.
├── apps/
│   ├── api/          # Hono Backend (TypeScript)
│   └── web/          # React Frontend (Vite + Tailwind 4)
├── docker/
│   └── garage/       # Garage S3 configuration & templates
├── scripts/          # Helper scripts for installation and config
├── install.sh        # Main installation script
├── uninstall.sh      # Uninstallation script
└── docker-compose.yml # Orchestrates API, Web, and Garage
```

---

## Configuration

Environment variables can be managed in `docker-compose.yml` or a `.env` file.

### General Settings
| Variable | Description | Default |
|----------|-------------|---------|
| `APP_NAME` | Name of the application (API) | `DropImg` |
| `VITE_APP_NAME` | Name shown in the UI | `DropImg` |
| `PORT` | Internal API port | `3000` |
| `APP_URL` | Full URL of the application | `http://localhost:12312` |
| `STORAGE_DRIVER` | `local` or `s3` | `s3` |
| `PUBLIC_BASE_URL` | Public URL used to build asset links when no CDN is set | `http://localhost:3000` |
| `CDN_URL` | CDN host (e.g. a Bunny.net Pull Zone) used for raw media URLs, embeds and documents. Falls back to `PUBLIC_BASE_URL` | `` |
| `MAX_UPLOAD_MB` | Max file size in megabytes | `20` |
| `MAX_DOCUMENT_UPLOAD_MB` | Max PDF document size in megabytes | `50` |
| `DOCUMENT_BASE_URL` | Host that serves PDF documents. Falls back to `CDN_URL`; must not be the app's own domain in production | `` |
| `PUBLIC_MODE` | If `true`, disables mandatory authentication (Backend) | `false` |
| `VITE_PUBLIC_MODE` | If `true`, hides auth UI elements (Frontend) | `false` |
| `ADMIN_TOKEN` | Token for administrative tasks | `change-me` |
| `PHOTOROOM_API_KEY` | Enables `Remove Background` mode through the Photoroom API | `` |
| `PHOTOROOM_API_URL` | Override for the Photoroom remove-background endpoint | `https://sdk.photoroom.com/v1/segment` |
| `PHOTOROOM_OUTPUT_FORMAT` | Output format requested from Photoroom (`png` or `webp`) | `png` |

### Background Removal

DropImg now supports a `Remove Background` upload mode. The browser still only handles file selection and preview, while the Hono backend proxies the source image to Photoroom, keeps the API key server-side, and stores the cutout result as the hosted primary asset.

```text
Browser upload
  -> Hono /api/upload (mode=remove-background)
  -> Photoroom remove-background API
  -> DropImg storage + responsive variants
```

This mode currently accepts PNG, JPG, and WEBP uploads. Set `PHOTOROOM_API_KEY` before using it; otherwise the backend will reject the request as unconfigured.

If you use `./install.sh`, the installer now asks whether to enable the Photoroom integration and only requests the API key when you opt in.

---

## Development

### Prerequisites
- Node 24+
- Docker (for Garage)

### Local Setup
1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Run Backend:**
   ```bash
   cd apps/api
   npm run dev
   ```

3. **Run Frontend:**
   ```bash
   cd apps/web
   npm run dev
   ```

---

## Contributing

Contributions are welcome! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## Security

For security vulnerabilities, please refer to our [Security Policy](SECURITY.md).

## License

This project is licensed under the [MIT License](LICENSE).
