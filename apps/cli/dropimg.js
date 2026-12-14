#!/usr/bin/env node

import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdtemp, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';

const defaultBaseUrl = 'https://img.buildwithmatija.com';
const variants = ['original', 'thumbnail', 'card', 'tablet', 'social'];
const imageId = /^[a-z\d_-]+$/i;
const urlInput = /^[a-z][a-z\d+.-]*:\/\//i;
const uploadUsage = 'dropimg upload <file-or-url> [--alt <text>] [--json]';
const downloadUsage = 'dropimg download <url-or-id> -o <file> [--variant <name>]';
const usage = `${uploadUsage}
${downloadUsage}

Variants: ${variants.join(', ')}
Upload authentication: DROPIMG_API_KEY
Server override: DROPIMG_BASE_URL (default ${defaultBaseUrl})
Upload limit: DROPIMG_MAX_UPLOAD_MB (default 20 MiB)`;

function httpUrl(value, label) {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${label} must be an HTTP(S) URL without credentials.`);
  }
  return url;
}

function baseUrl() {
  const url = httpUrl(process.env.DROPIMG_BASE_URL || defaultBaseUrl, 'DROPIMG_BASE_URL');
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('DROPIMG_BASE_URL must be a server origin.');
  }
  return url;
}

function uploadLimit() {
  const megabytes = Number(process.env.DROPIMG_MAX_UPLOAD_MB ?? 20);
  const bytes = Math.floor(megabytes * 1024 * 1024);
  if (!Number.isSafeInteger(bytes) || bytes < 1) {
    throw new Error('Set DROPIMG_MAX_UPLOAD_MB to a positive size in MiB.');
  }
  return bytes;
}

async function request(url, description, signal, options) {
  try {
    return await fetch(url, {
      ...options,
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    });
  } catch (error) {
    signal.throwIfAborted();
    const reason = error.name === 'TimeoutError' ? 'request timed out' : 'connection failed';
    throw new Error(`${description}: ${reason}.`);
  }
}

async function requireOk(response, description) {
  if (response.ok) return;
  await response.body?.cancel();
  throw new Error(`${description} (HTTP ${response.status}).`);
}

async function readUpload(body, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > limit) {
      throw new Error(`Image exceeds the ${limit / (1024 * 1024)} MiB upload limit.`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function imageMime(bytes) {
  const signature = bytes.toString('hex', 0, 8);
  if (signature === '89504e470d0a1a0a') return 'image/png';
  if (signature.startsWith('ffd8ff')) return 'image/jpeg';
  const gifHeader = bytes.toString('ascii', 0, 6);
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  throw new Error('Unsupported image. Use PNG, JPEG, WebP, or GIF.');
}

async function loadUpload(source, limit, signal) {
  if (urlInput.test(source)) {
    const url = httpUrl(source, 'Image source');
    const response = await request(url, 'Could not fetch the source image', signal);
    await requireOk(response, 'Could not fetch the source image');
    if (!response.body) throw new Error('The source URL returned an empty response.');
    const name = basename(new URL(response.url).pathname);
    return { bytes: await readUpload(response.body, limit), name };
  }

  const file = await stat(source);
  if (!file.isFile()) throw new Error('The upload source must be a regular file.');
  if (file.size > limit) {
    throw new Error(`Image exceeds the ${limit / (1024 * 1024)} MiB upload limit.`);
  }
  return {
    bytes: await readUpload(createReadStream(source, { signal }), limit),
    name: basename(source),
  };
}

async function upload(source, options, signal) {
  const key = process.env.DROPIMG_API_KEY?.trim();
  if (!key?.startsWith('drop_sec_')) {
    throw new Error('Set DROPIMG_API_KEY to a DropImg personal API key.');
  }
  const server = baseUrl();
  if (server.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(server.hostname)) {
    throw new Error('Use HTTPS for uploads to a remote DropImg server.');
  }

  const { bytes, name } = await loadUpload(source, uploadLimit(), signal);
  const type = imageMime(bytes);
  const filename = `${basename(name, extname(name)) || 'image'}.${type.split('/')[1]}`;
  const form = new FormData();
  form.set('file', new Blob([bytes], { type }), filename);
  if (options.alt !== undefined) form.set('altName', options.alt);

  const response = await request(new URL('/api/upload', server), 'Could not reach DropImg', signal, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    redirect: 'manual',
  });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new Error(`DropImg rejected DROPIMG_API_KEY (HTTP ${response.status}). Check that the key is active and belongs to this server.`);
  }
  await requireOk(response, 'DropImg upload failed');
  const asset = await response.json().catch(() => null);
  if (typeof asset?.id !== 'string' || !imageId.test(asset.id)) {
    throw new Error('DropImg returned an invalid image response.');
  }
  const url = httpUrl(asset.directUrl, 'DropImg image URL').href;

  if (!options.json) {
    console.log(url);
    return;
  }
  const variantUrls = {};
  for (const variant of variants.slice(1)) {
    const variantUrl = asset.variants?.[variant]?.url;
    if (variantUrl) variantUrls[variant] = httpUrl(variantUrl, 'DropImg variant URL').href;
  }
  console.log(JSON.stringify({
    id: asset.id,
    url,
    pageUrl: httpUrl(asset.pageUrl, 'DropImg preview URL').href,
    variants: variantUrls,
  }));
}

function downloadUrl(source, variant) {
  if (variant !== undefined && !variants.includes(variant)) {
    throw new Error(`Unknown variant. Choose from ${variants.join(', ')}.`);
  }
  const filePath = (id) => `/api/images/${id}/file/${variant ?? 'original'}`;
  if (imageId.test(source)) return new URL(filePath(source), baseUrl());

  const url = httpUrl(source, 'Download source');
  const preview = /^\/i\/([a-z\d_-]+)\/?$/i.exec(url.pathname);
  if (preview) return new URL(filePath(preview[1]), url);
  if (variant) throw new Error('Use an image ID or preview URL with --variant.');
  return url;
}

async function download(source, options, signal) {
  const url = downloadUrl(source, options.variant);
  const output = resolve(options.output);
  const tempDir = await mkdtemp(join(dirname(output), '.dropimg-'));
  try {
    const response = await request(url, 'Could not fetch the image', signal);
    await requireOk(response, 'Image download failed');
    if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('image/')) {
      await response.body?.cancel();
      throw new Error('The download URL did not return an image.');
    }
    const tempFile = join(tempDir, 'image');
    await pipeline(response.body, createWriteStream(tempFile), { signal });
    signal.throwIfAborted();
    try {
      await link(tempFile, output);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(`Output file already exists: ${options.output}`);
      throw error;
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  console.log(options.output);
}

async function main([command, ...args], signal) {
  if (command === undefined || command === '--help' || command === '-h') {
    console.log(usage);
    return;
  }
  const help = { type: 'boolean', short: 'h' };
  const commands = {
    upload: {
      run: upload,
      usage: uploadUsage,
      options: { help, alt: { type: 'string' }, json: { type: 'boolean' } },
    },
    download: {
      run: download,
      usage: downloadUsage,
      options: { help, output: { type: 'string', short: 'o' }, variant: { type: 'string' } },
    },
  };
  if (!Object.hasOwn(commands, command)) throw new Error('Unknown command. Run dropimg --help.');
  const action = commands[command];
  const { positionals, values } = parseArgs({ args, options: action.options, allowPositionals: true });
  if (values.help) {
    console.log(action.usage);
    return;
  }
  if (positionals.length !== 1 || !positionals[0] || (command === 'download' && !values.output)) {
    throw new Error(`Usage: ${action.usage}`);
  }
  await action.run(positionals[0], values, signal);
}

const interruption = new AbortController();
const interrupt = () => interruption.abort(new Error('Interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  await main(process.argv.slice(2), interruption.signal);
} catch (error) {
  const message = interruption.signal.reason?.message ?? error.message;
  console.error(`dropimg: ${message}`);
  process.exitCode = 1;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
