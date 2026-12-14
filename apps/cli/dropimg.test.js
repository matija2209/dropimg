import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./dropimg.js', import.meta.url));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=',
  'base64',
);
const key = 'drop_sec_cli_test';

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function workspace(t) {
  const path = await mkdtemp(join(tmpdir(), 'dropimg-cli-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function run(args, cwd, config) {
  const env = { ...process.env };
  for (const name of ['DROPIMG_API_KEY', 'DROPIMG_BASE_URL', 'DROPIMG_MAX_UPLOAD_MB']) {
    delete env[name];
  }
  return exec(process.execPath, [cli, ...args], { cwd, env: { ...env, ...config }, timeout: 5000 });
}

function sendPng(res) {
  res.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
}

test('uploads local and remote images and shares safe output with a separate agent', async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, 'local.png'), png);
  const publicRequests = [];
  const cdn = await listen(t, (req, res) => {
    publicRequests.push(req.headers.authorization);
    sendPng(res);
  });
  const uploads = [];
  const app = await listen(t, async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/upload') {
      try {
        const form = await new Response(Readable.toWeb(req), { headers: req.headers }).formData();
        const file = form.get('file');
        uploads.push({
          authorization: req.headers.authorization,
          bytes: Buffer.from(await file.arrayBuffer()),
          name: file.name,
          mime: file.type,
          alt: form.get('altName'),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          id: 'asset123',
          directUrl: `${cdn}/api/images/asset123/file/original`,
          pageUrl: `${app}/i/asset123`,
          variants: { thumbnail: { url: `${cdn}/api/images/asset123/file/thumbnail` } },
          deleteToken: 'delete-secret',
          deleteUrl: `${app}/api/images/asset123?token=delete-secret`,
        }));
      } catch {
        res.writeHead(400).end();
      }
      return;
    }
    if (/^\/api\/images\/asset123\/file\/(original|thumbnail)$/.test(req.url)) {
      publicRequests.push(req.headers.authorization);
      sendPng(res);
      return;
    }
    res.writeHead(404).end();
  });
  const uploader = { DROPIMG_BASE_URL: app, DROPIMG_API_KEY: key };
  const receiver = { DROPIMG_BASE_URL: app };
  const directUrl = `${cdn}/api/images/asset123/file/original`;

  const local = await run(['upload', './local.png'], cwd, uploader);
  assert.equal(local.stdout, `${directUrl}\n`);
  assert.equal(local.stderr, '');

  const remote = await run(['upload', `${cdn}/original.mp4`, '--alt', 'Project image', '--json'], cwd, uploader);
  const asset = JSON.parse(remote.stdout);
  assert.deepEqual(asset, {
    id: 'asset123',
    url: directUrl,
    pageUrl: `${app}/i/asset123`,
    variants: { thumbnail: `${cdn}/api/images/asset123/file/thumbnail` },
  });
  assert.deepEqual(uploads, [
    { authorization: `Bearer ${key}`, bytes: png, name: 'local.png', mime: 'image/png', alt: null },
    { authorization: `Bearer ${key}`, bytes: png, name: 'original.png', mime: 'image/png', alt: 'Project image' },
  ]);

  const cases = [
    { source: asset.url, output: 'direct.png', config: uploader },
    { source: asset.pageUrl, output: 'preview.png', config: {} },
    { source: asset.id, output: 'original.png', config: receiver },
    { source: asset.id, output: 'thumb.png', config: receiver, options: ['--variant', 'thumbnail'] },
  ];
  await Promise.all(cases.map(async ({ source, output, config, options = [] }) => {
    const result = await run(['download', source, '-o', output, ...options], cwd, config);
    assert.equal(result.stdout, `${output}\n`);
    assert.deepEqual(await readFile(join(cwd, output)), png);
  }));
  assert.deepEqual(publicRequests, Array(5).fill(undefined));
});

test('reports invalid uploads without leaking a key or forwarding it on redirect', async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, 'local.png'), png);
  await writeFile(join(cwd, 'bad.png'), 'Not a PNG');
  let redirectRequests = 0;
  const source = await listen(t, (req, res) => {
    if (req.url === '/oversized') {
      res.writeHead(200).end(Buffer.alloc(1025));
      return;
    }
    redirectRequests++;
    res.writeHead(400).end();
  });
  const app = await listen(t, (req, res) => {
    req.resume();
    if (req.headers.authorization === `Bearer ${key}`) {
      res.writeHead(307, { Location: `${source}/redirect` }).end();
      return;
    }
    res.writeHead(401).end();
  });
  const config = { DROPIMG_BASE_URL: app, DROPIMG_API_KEY: key };
  await assert.rejects(run(['upload', 'local.png'], cwd, {}), /Set DROPIMG_API_KEY/);
  await assert.rejects(run(['upload', 'bad.png'], cwd, config), /Unsupported image/);
  await assert.rejects(run(['upload', `${source}/oversized`], cwd, {
    ...config,
    DROPIMG_MAX_UPLOAD_MB: '0.0009765625',
  }), /upload limit/);
  await assert.rejects(run(['upload', 'local.png'], cwd, {
    ...config,
    DROPIMG_API_KEY: 'drop_sec_revoked',
  }), (error) => {
    assert.match(error.stderr, /rejected DROPIMG_API_KEY \(HTTP 401\)/);
    assert.ok(!error.stderr.includes('drop_sec_revoked'));
    assert.equal(error.stdout, '');
    return true;
  });
  await assert.rejects(run(['upload', 'local.png'], cwd, config), /HTTP 307/);
  assert.equal(redirectRequests, 0);
});

test('failed and concurrent downloads leave destinations intact', async (t) => {
  const cwd = await workspace(t);
  const app = await listen(t, (req, res) => {
    if (req.url === '/truncated') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length + 100 });
      res.write(png);
      setTimeout(() => res.destroy(), 20);
      return;
    }
    if (req.url === '/image') {
      sendPng(res);
      return;
    }
    res.writeHead(404).end();
  });

  await assert.rejects(run(['download', `${app}/truncated`, '-o', 'broken.png'], cwd));
  await assert.rejects(run(['download', 'asset123', '--variant', 'social', '-o', 'missing.png'], cwd, {
    DROPIMG_BASE_URL: app,
  }), /HTTP 404/);
  assert.deepEqual(await readdir(cwd), []);

  await writeFile(join(cwd, 'existing.png'), 'keep this');
  await assert.rejects(run(['download', `${app}/image`, '-o', 'existing.png'], cwd), /already exists/);
  assert.equal(await readFile(join(cwd, 'existing.png'), 'utf8'), 'keep this');

  const args = ['download', `${app}/image`, '-o', 'shared.png'];
  const concurrent = await Promise.allSettled([run(args, cwd), run(args, cwd)]);
  assert.equal(concurrent.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.match(concurrent.find(({ status }) => status === 'rejected').reason.stderr, /already exists/);
  assert.deepEqual(await readFile(join(cwd, 'shared.png')), png);
  assert.deepEqual((await readdir(cwd)).sort(), ['existing.png', 'shared.png']);
});
