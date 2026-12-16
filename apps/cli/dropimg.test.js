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

test('uploads several files as one batch and downloads the batch into a directory', async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, 'a.png'), png);
  await writeFile(join(cwd, 'b.png'), png);
  const id = 'bat_TestBatch_1';
  const batches = [];
  const uploads = [];
  const publicRequests = [];
  const app = await listen(t, async (req, res) => {
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(body));
    if (req.method === 'POST' && req.url === '/api/batches') {
      let body = '';
      for await (const chunk of req) body += chunk;
      batches.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
      json(201, { id, label: 'Run', count: 0, pageUrl: `${app}/b/${id}`, apiUrl: `${app}/api/batches/${id}` });
      return;
    }
    if (req.method === 'POST' && req.url === '/api/upload') {
      const form = await new Response(Readable.toWeb(req), { headers: req.headers }).formData();
      const n = uploads.push({ name: form.get('file').name, batchId: form.get('batchId') });
      json(200, { id: `asset${n}`, directUrl: `${app}/raw/asset${n}.png`, pageUrl: `${app}/i/asset${n}` });
      return;
    }
    publicRequests.push(req.headers.authorization);
    if (req.url === `/api/batches/${id}`) {
      json(200, {
        id, label: 'Run', count: 3, pageUrl: `${app}/b/${id}`, apiUrl: `${app}/api/batches/${id}`,
        items: [
          ...uploads.map((_, i) => ({
            id: `asset${i + 1}`, mediaType: 'image', mimeType: 'image/png',
            rawUrl: `${app}/raw/asset${i + 1}.png`, pageUrl: `${app}/i/asset${i + 1}`,
            variants: { thumbnail: { url: `${app}/api/images/asset${i + 1}/file/thumbnail` } },
          })),
          {
            id: 'clip1', mediaType: 'video', mimeType: 'video/mp4', rawUrl: `${app}/raw/clip1.mp4`,
            variants: { poster: { url: `${app}/api/images/clip1/file/poster` } },
          },
        ],
      });
      return;
    }
    if (req.url === '/raw/clip1.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' }).end('video bytes');
      return;
    }
    if (req.url.startsWith('/raw/') || req.url.endsWith('/thumbnail')) {
      sendPng(res);
      return;
    }
    res.writeHead(404).end();
  });
  const uploader = { DROPIMG_BASE_URL: app, DROPIMG_API_KEY: key };

  const plain = await run(['upload', 'a.png', 'b.png', '--label', 'Run'], cwd, uploader);
  assert.equal(plain.stdout, [
    `${app}/raw/asset1.png`,
    `${app}/raw/asset2.png`,
    `Batch: ${id}`,
    `Page: ${app}/b/${id}`,
    '',
  ].join('\n'));
  assert.deepEqual(batches, [{ authorization: `Bearer ${key}`, body: { label: 'Run' } }]);
  assert.deepEqual(uploads, [{ name: 'a.png', batchId: id }, { name: 'b.png', batchId: id }]);

  const json = JSON.parse((await run(['upload', 'a.png', 'b.png', '--json'], cwd, uploader)).stdout);
  assert.equal(json.id, id);
  assert.equal(json.items.length, 5);
  assert.deepEqual(batches[1].body, {});

  const byId = await run(['download', id, '-o', 'out'], cwd, { DROPIMG_BASE_URL: app });
  assert.deepEqual(byId.stdout.trim().split('\n').sort(),
    ['asset1.png', 'asset2.png', 'asset3.png', 'asset4.png', 'clip1.mp4'].map((f) => join('out', f)));
  assert.deepEqual(await readFile(join(cwd, 'out', 'asset1.png')), png);
  assert.equal(await readFile(join(cwd, 'out', 'clip1.mp4'), 'utf8'), 'video bytes');

  const byPage = await run(['download', `${app}/b/${id}`, '-o', 'thumbs', '--variant', 'thumbnail'], cwd);
  assert.equal(byPage.stdout.trim().split('\n').length, 4);
  assert.match(byPage.stderr, /skipped clip1: no thumbnail variant/);
  assert.deepEqual(await readFile(join(cwd, 'thumbs', 'asset1-thumbnail.png')), png);
  assert.ok(publicRequests.every((authorization) => authorization === undefined));

  await assert.rejects(run(['download', id, '-o', 'out'], cwd, { DROPIMG_BASE_URL: app }), /already exists/);
  await assert.rejects(run(['upload', 'a.png', '--label', 'x'], cwd, uploader), /--label names a batch/);
  await assert.rejects(run(['download', 'bat_missing', '-o', 'none'], cwd, { DROPIMG_BASE_URL: app }), /HTTP 404/);
});

test('reports which file failed in a batch upload', async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, 'a.png'), png);
  await writeFile(join(cwd, 'bad.png'), 'Not a PNG');
  const app = await listen(t, async (req, res) => {
    req.resume();
    const body = req.url === '/api/batches'
      ? { id: 'bat_x', pageUrl: 'http://127.0.0.1/b/bat_x' }
      : { id: 'asset1', directUrl: 'http://127.0.0.1/raw/asset1.png' };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await assert.rejects(run(['upload', 'a.png', 'bad.png'], cwd, { DROPIMG_BASE_URL: app, DROPIMG_API_KEY: key }),
    (error) => {
      assert.match(error.stderr, /bad\.png: Unsupported image.*Batch bat_x holds 1 of 2 files/);
      assert.equal(error.stdout, 'http://127.0.0.1/raw/asset1.png\n');
      return true;
    });
});
