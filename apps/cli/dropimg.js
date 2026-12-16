#!/usr/bin/env node

import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';

const defaultBaseUrl = 'https://img.buildwithmatija.com';
const variants = ['original', 'thumbnail', 'card', 'tablet', 'social'];
const imageId = /^[a-z\d_-]+$/i;
const batchId = /^bat_[a-z\d_-]+$/i;
const urlInput = /^[a-z][a-z\d+.-]*:\/\//i;
const uploadUsage = 'dropimg upload <file-or-url>... [--alt <text>] [--label <text>] [--json]';
const downloadUsage = 'dropimg download <url-or-id> -o <file> [--variant <name>]\n'
  + 'dropimg download <batch-id-or-url> -o <directory> [--variant <name>]';
const usage = `${uploadUsage}
${downloadUsage}

Several upload sources are grouped in one batch; download a batch by its id or /b/ page URL.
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

function uploadAuth() {
  const key = process.env.DROPIMG_API_KEY?.trim();
  if (!key?.startsWith('drop_sec_')) {
    throw new Error('Set DROPIMG_API_KEY to a DropImg personal API key.');
  }
  const server = baseUrl();
  if (server.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(server.hostname)) {
    throw new Error('Use HTTPS for uploads to a remote DropImg server.');
  }
  return { key, server };
}

async function rejectAuth(response) {
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new Error(`DropImg rejected DROPIMG_API_KEY (HTTP ${response.status}). Check that the key is active and belongs to this server.`);
  }
}

async function readBatch(url, signal) {
  const response = await request(url, 'Could not reach DropImg', signal, { redirect: 'manual' });
  await requireOk(response, 'Could not read the DropImg batch');
  const batch = await response.json().catch(() => null);
  if (typeof batch?.id !== 'string' || !batchId.test(batch.id) || !Array.isArray(batch.items)) {
    throw new Error('DropImg returned an invalid batch response.');
  }
  return batch;
}

async function uploadOne(source, options, { key, server }, signal, batch) {
  const { bytes, name } = await loadUpload(source, uploadLimit(), signal);
  const type = imageMime(bytes);
  const filename = `${basename(name, extname(name)) || 'image'}.${type.split('/')[1]}`;
  const form = new FormData();
  form.set('file', new Blob([bytes], { type }), filename);
  if (options.alt !== undefined) form.set('altName', options.alt);
  if (batch !== undefined) form.set('batchId', batch);

  const response = await request(new URL('/api/upload', server), 'Could not reach DropImg', signal, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    redirect: 'manual',
  });
  await rejectAuth(response);
  await requireOk(response, 'DropImg upload failed');
  const asset = await response.json().catch(() => null);
  if (typeof asset?.id !== 'string' || !imageId.test(asset.id)) {
    throw new Error('DropImg returned an invalid image response.');
  }
  return { asset, url: httpUrl(asset.directUrl, 'DropImg image URL').href };
}

async function uploadBatch(sources, options, auth, signal) {
  const response = await request(new URL('/api/batches', auth.server), 'Could not reach DropImg', signal, {
    method: 'POST',
    headers: { Authorization: `Bearer ${auth.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(options.label === undefined ? {} : { label: options.label }),
    redirect: 'manual',
  });
  await rejectAuth(response);
  await requireOk(response, 'Could not create a DropImg batch');
  const batch = await response.json().catch(() => null);
  if (typeof batch?.id !== 'string' || !batchId.test(batch.id)) {
    throw new Error('DropImg returned an invalid batch response.');
  }
  const pageUrl = httpUrl(batch.pageUrl, 'DropImg batch page URL').href;

  for (const [index, source] of sources.entries()) {
    try {
      const { url } = await uploadOne(source, options, auth, signal, batch.id);
      if (!options.json) console.log(url);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(`${source}: ${error.message} Batch ${batch.id} holds ${index} of ${sources.length} files.`);
    }
  }

  if (!options.json) {
    console.log(`Batch: ${batch.id}`);
    console.log(`Page: ${pageUrl}`);
    return;
  }
  const apiUrl = new URL(`/api/batches/${batch.id}`, auth.server);
  console.log(JSON.stringify(await readBatch(apiUrl, signal)));
}

async function upload(sources, options, signal) {
  if (sources.length > 1) {
    await uploadBatch(sources, options, uploadAuth(), signal);
    return;
  }
  if (options.label !== undefined) {
    throw new Error('--label names a batch. Pass two or more files to upload a batch.');
  }
  const { asset, url } = await uploadOne(sources[0], options, uploadAuth(), signal);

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

// `target` is the output path, or a function of the response content type
// that returns { output, label } (batch downloads name files by type).
async function save(url, target, signal, mediaTypes = ['image/']) {
  const response = await request(url, 'Could not fetch the image', signal);
  await requireOk(response, 'Image download failed');
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!response.body || !mediaTypes.some((prefix) => type.startsWith(prefix))) {
    await response.body?.cancel();
    throw new Error(`The download URL did not return ${mediaTypes.length > 1 ? 'an image or video' : 'an image'}.`);
  }
  const { output, label } = typeof target === 'function' ? target(type.split(';')[0].trim()) : target;
  let tempDir;
  try {
    tempDir = await mkdtemp(join(dirname(output), '.dropimg-'));
    const tempFile = join(tempDir, 'image');
    await pipeline(response.body, createWriteStream(tempFile), { signal });
    signal.throwIfAborted();
    try {
      await link(tempFile, output);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(`Output file already exists: ${label}`);
      throw error;
    }
  } finally {
    if (!response.bodyUsed) await response.body.cancel();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
  return label;
}

function batchApiUrl(source) {
  if (batchId.test(source)) return new URL(`/api/batches/${source}`, baseUrl());
  if (!urlInput.test(source)) return null;
  const url = httpUrl(source, 'Download source');
  const match = /^\/(?:b|api\/batches)\/(bat_[a-z\d_-]+)\/?$/i.exec(url.pathname);
  return match ? new URL(`/api/batches/${match[1]}`, url) : null;
}

const extensions = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
  'image/avif': '.avif', 'image/svg+xml': '.svg', 'video/mp4': '.mp4', 'video/webm': '.webm',
  'video/quicktime': '.mov',
};

async function downloadBatch(apiUrl, options, signal) {
  const variant = options.variant ?? 'original';
  if (![...variants, 'poster'].includes(variant)) {
    throw new Error(`Unknown variant. Choose from ${[...variants, 'poster'].join(', ')}.`);
  }
  const batch = await readBatch(apiUrl, signal);
  const directory = resolve(options.output);
  await mkdir(directory, { recursive: true });

  for (const item of batch.items) {
    if (typeof item?.id !== 'string' || !imageId.test(item.id)) {
      throw new Error('DropImg returned an invalid batch item.');
    }
    const source = variant === 'original' ? item.rawUrl : item.variants?.[variant]?.url;
    if (!source) {
      console.error(`dropimg: skipped ${item.id}: no ${variant} variant.`);
      continue;
    }
    const url = httpUrl(source, 'DropImg batch item URL');
    const stem = variant === 'original' ? item.id : `${item.id}-${variant}`;
    const label = await save(url, (type) => {
      const name = `${stem}${extensions[type] ?? extname(url.pathname).toLowerCase()}`;
      return { output: join(directory, name), label: join(options.output, name) };
    }, signal, ['image/', 'video/']);
    console.log(label);
  }
}

async function download(source, options, signal) {
  const batchUrl = batchApiUrl(source);
  if (batchUrl) {
    await downloadBatch(batchUrl, options, signal);
    return;
  }
  const url = downloadUrl(source, options.variant);
  await save(url, { output: resolve(options.output), label: options.output }, signal);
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
      options: { help, alt: { type: 'string' }, label: { type: 'string' }, json: { type: 'boolean' } },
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
  const count = command === 'upload' ? positionals.length >= 1 : positionals.length === 1;
  if (!count || positionals.some((value) => !value) || (command === 'download' && !values.output)) {
    throw new Error(`Usage: ${action.usage}`);
  }
  await action.run(command === 'upload' ? positionals : positionals[0], values, signal);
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
