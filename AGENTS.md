# DropImg - AI Agent & Developer Guide (`AGENTS.md`)

This document provides context, architecture details, and operational instructions for AI agents (Claude, Codex, ChatGPT, Cursor, Antigravity, etc.) interacting with or developing on **DropImg**.

---

## 1. Project Overview

DropImg is a high-performance image and video hosting service featuring:
- **Hono & Node.js API** (`apps/api`)
- **React + Vite Frontend** (`apps/web`) with Tailwind CSS and Radix UI
- **Storage Layer**: S3-compatible (local Garage S3 cluster in Docker) or local filesystem
- **Database**: SQLite via Drizzle ORM (`data/app.sqlite` and `apps/api/app.sqlite`)
- **Authentication**: Better Auth with email/password, admin roles, and multi-tenant gallery isolation
- **Model Context Protocol (MCP)**: Native MCP server exposing image hosting, retrieval, variants, and AI vision tools

---

## 2. Model Context Protocol (MCP) & OAuth 2.0

DropImg features a built-in MCP server conforming to the modern MCP specification (using `@modelcontextprotocol/server`, `@modelcontextprotocol/hono`, and Better Auth's `mcp` plugin).

### Remote Endpoint
- **Base MCP URL**: `https://img.buildwithmatija.com/api/mcp` (or `http://localhost:3000/api/mcp` in local dev)
- **Transports**: Streamable HTTP / Server-Sent Events (remote) and `stdio` (`npm run mcp:stdio --workspace=@dropimg/api`)

### OAuth 2.0 / OIDC Architecture (For Claude, ChatGPT, Codex)
External AI agents authenticate via standard OAuth 2.0 discovery and authorization code flows:

1. **RFC 9728 Protected Resource Metadata**:
   - `GET /.well-known/oauth-protected-resource`
   - `GET /.well-known/oauth-protected-resource/api/mcp`
   - Returns resource URL, authorization servers, and supported scopes (`openid`, `profile`, `email`, `offline_access`).
2. **RFC 8414 Authorization Server Discovery**:
   - `GET /.well-known/oauth-authorization-server`
   - `GET /.well-known/openid-configuration`
   - Publishes authorization, token, registration, and JWKS endpoints, advertising `authorization_response_iss_parameter_supported: true`.
3. **RFC 7591 Dynamic Client Registration**:
   - `POST /api/auth/mcp/register`
   - External clients (e.g. Claude Desktop) dynamically register with their client name and redirect URIs to obtain a `client_id` and `client_secret`.
4. **RFC 7636 PKCE Authorization Code Grant**:
   - `GET /api/auth/mcp/authorize`
   - Directs user to log in at `/login` (if not already authenticated) and approve access.
5. **RFC 9207 `iss` Protection**:
   - Authorization redirects back to client's `redirect_uri` include the `iss` parameter (`iss=https://img.buildwithmatija.com`).
6. **Token Exchange**:
   - `POST /api/auth/mcp/token`
   - Exchanges code + PKCE verifier for an OAuth Bearer access token.
7. **Unauthenticated Challenge (RFC 9728)**:
   - Requests to `/api/mcp` without valid auth receive `401 Unauthorized` with:
     ```http
     WWW-Authenticate: Bearer error="invalid_token", error_description="Unauthorized: Valid User API Key, OAuth Bearer token, or Session token required", resource_metadata="https://img.buildwithmatija.com/.well-known/oauth-protected-resource/api/mcp"
     ```

### Alternative Authentication Options
- **Personal API Keys**: Permanent keys (`drop_sec_...`) generated via `POST /api/user/api-keys`, passed in `Authorization: Bearer <key>`. Ideal for Cursor or CLI.
- **Session Tokens**: Better Auth cookie/bearer session tokens.
- **Master Tokens**: `ADMIN_TOKEN` or `MCP_API_KEY` for administrative tasks.

---

## 3. MCP Capabilities

### Tools
- **`upload_image`**:
  - Inputs: `imageData` (base64 string / Data URL) or `imageUrl` (public web link), `altName`, `mode` (`upload`, `compress-jpg`, `png-to-jpg`, `strip-metadata`, `remove-background`), `quality` (1-100).
  - Automatically generates responsive variants (`thumbnail`, `card`, `tablet`, `social`).
  - Returns direct raw URL, view page URL, Markdown embed code, responsive `<picture>` tag, and delete token.
  - Automatically saved to the authenticated caller's private gallery (`userId`).
- **`upload_video`**:
  - Inputs: `videoData` (base64 string / Data URL) or `videoUrl` (public web link), `filename`, `altName`, `transcode` (boolean).
  - Automatically probes video dimensions & duration with `ffprobe`, extracts WebP poster frame with `ffmpeg`, and hosts original video.
  - Returns direct stream URL, HTML5 `<video>` embed code, poster image URL, and duration.
  - Automatically saved to the authenticated caller's private gallery (`userId`).
- **`get_image`**:
  - Inputs: `id` (or storage filename), `variant` (`original`, `thumbnail`, `card`, `tablet`, `social`, `poster`), `includeImageData` (boolean).
  - When `includeImageData: true`, returns native MCP base64 image data for multimodal vision models to inspect visually (works with image variants and video poster frames).
- **`list_images`**:
  - Inputs: `limit` (max 100), `offset`.
  - Scoped to the authenticated caller's gallery (or all images for admins).
- **`delete_image`**:
  - Inputs: `id`, optional `deleteToken` (owners do not need a delete token).
  - Removes the image/video and all variants/posters from storage and database.
- **`request_upload_url`** *(Sandbox / Claude Web / Container Direct Upload)*:
  - Inputs: `filename` (optional string), `altName`, `mediaType` (`image` | `video`), `mode`, `quality`, `transcode`, `expiresInMinutes` (default 15).
  - Generates a signed, single-use upload ticket and pre-formatted `curl` command for uploading images or videos.
  - Allows AI agents in sandboxed environments (e.g. Claude Web bash containers) to upload local files directly without passing massive base64 text through LLM context tokens.
- **`claim_upload_ticket`**:
  - Inputs: `ticketId`.
  - Retrieves hosted URLs, markdown embed code, HTML5 `<video>` or `<picture>` markup, and variant/poster details.
- **PDF documents** (`request_upload_url` with `mediaType: "document"` or a `.pdf` filename):
  - Private by default, stored byte-for-byte, validated by `%PDF-` magic bytes, max `MAX_DOCUMENT_UPLOAD_MB` (50).
  - Stored in the separate `documents` table (never in `images`), key `documents/<random>.pdf`; `/raw/` refuses that prefix.
  - `claim_upload_ticket({ ticketId, expiresInHours? })` / **`get_document`** `({ id, expiresInHours? })` return a signed `/d/<id>/<exp>/<sig>/<name>` URL on `DOCUMENT_BASE_URL` (default 7 days, max 30). Expired → 403, deleted → 404.
  - **`list_documents`**, **`delete_document`** (also reachable via `list_images({ mediaType: "document" })` and `delete_image`).
  - Code: `services/documents.ts`, `routes/documents.ts`, document branch in `routes/direct-upload.ts`.

- **Upload batches** (group several files under one key):
  - **`create_upload_batch`** `({ label?, files: [{ filename, altName? }], mode?, quality?, transcode? })` returns a `batchId` (`bat_...`), a batch page `/b/<id>` and one signed `curl` command per file; every upload is linked to the batch.
  - **`get_upload_batch`** `({ batchId, includeImageData? })` returns every asset in the batch (accepts the id or the `/b/<id>` URL). **`list_upload_batches`** lists your batches.
  - `upload_image`, `upload_video` and `request_upload_url` accept an optional `batchId`. PDFs cannot join a batch.
  - HTTP: `POST /api/batches`, `GET /api/batches` (yours), `GET /api/batches/:id` (public by unguessable id, no delete tokens), `POST /api/batches/:id/items` (attach owned assets), and `batchId` form field on `POST /api/upload`. Web UI: select/drop several files to upload them as one batch.
  - Code: `services/batches.ts`, `routes/batches.ts`, `images.batch_id` + `upload_batches` table (migration `0008`).

- **Projects** (owner-defined collections inside one account, e.g. a client or a website):
  - **`create_project`** `({ name })` returns a `projectId` (`prj_...`). **`list_projects`** (with asset counts), **`rename_project`**, **`delete_project`** (deletes the project only; its assets stay in the gallery without a project) and **`move_images_to_project`** `({ projectId, imageIds, remove? })` for uploads made earlier.
  - `upload_image`, `upload_video`, `request_upload_url` and `create_upload_batch` accept an optional `projectId`; a batch created in a project passes it on to every upload added to it. `list_images` accepts `projectId` (or `"none"`). PDFs are not filed under projects yet.
  - A project belongs to one account: other accounts get "not found", and the master/admin tokens (which are not an account) cannot create one. Admins can manage any project.
  - HTTP: `POST /api/projects`, `GET /api/projects`, `PATCH /api/projects/:id`, `DELETE /api/projects/:id`, `POST` and `DELETE /api/projects/:id/items` (`{ imageIds }`), `projectId` form field on `POST /api/upload`, and `?projectId=prj_...|none` on `GET /api/images`. Web UI: a project picker on the uploader (remembered per browser) and a project filter with rename/delete in the gallery.
  - Code: `services/projects.ts`, `routes/projects.ts`, `images.project_id` + `upload_batches.project_id` + `projects` table (migration `0009`). Guest/shared access to a project is not built; it needs a membership table.

### Resources & Prompts
- **Resource `dropimg://images/{id}`**: Direct JSON metadata, variant links, and dimensions.
- **Prompt `embed_image`**: Generates pre-formatted Markdown and responsive HTML `<picture>` or `<video>` snippets with custom alt text.

---

## 4. Development & Testing Commands

### Sharing images between agents with the CLI

Install the `@dropimg/cli` tarball in environments with Node.js 22+. From this repository, build it with `npm pack --workspace=@dropimg/cli` and install it with `npm install -g ./dropimg-cli-0.1.0.tgz`.

Inject a personal key as `DROPIMG_API_KEY` in each uploading agent's environment. Run `dropimg upload ./image.png` or `dropimg upload https://example.com/image.png --json` and pass the resulting image URL to the receiving agent. It can run `dropimg download "$IMAGE_URL" -o ./image.png` without a key. An image ID or DropImg preview URL also works, with `--variant thumbnail` available for smaller downloads. To share several images, run `dropimg upload a.png b.png c.png [--label <text>]`: it creates an upload batch and prints each URL plus the batch ID and `/b/<id>` page. The receiver runs `dropimg download <bat_id or /b/ URL> -o ./dir [--variant thumbnail]` to fetch every item, also without a key.

Use `DROPIMG_BASE_URL` for a self-hosted instance. See the [CLI guide](README.md#cli-for-sharing-images-between-agents) for key setup and limits.

### Repository commands

```bash
# Run CLI tests
npm test --workspace=@dropimg/cli

# Run unit & integration test suite (23 tests covering MCP tools, direct container upload, OAuth discovery, image/video processing)
npm test --workspace=@dropimg/api

# Build all workspaces (TypeScript & Vite)
npm run build

# Start local API dev server
npm run dev --workspace=@dropimg/api

# Run local MCP stdio server
npm run mcp:stdio --workspace=@dropimg/api

# Push database schema changes via Drizzle
DATABASE_URL=file:./data/app.sqlite npm run db:push --workspace=@dropimg/api

# Rebuild and restart production Docker container
docker compose build dropimg && docker compose up -d dropimg
```
