import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import sharp from 'sharp';
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';

import { buildDropImgServer } from './server.js';
import { db } from '../db/client.js';
import { images, imageVariants, uploadBatches, user as userTable } from '../db/schema.js';
import { storage } from '../config.js';
import directUpload from '../routes/direct-upload.js';
import batchesRoute from '../routes/batches.js';

async function connect(userId: string) {
  const server = buildDropImgServer({ user: { id: userId, role: 'user' } });
  const client = new Client({ name: 'batch-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

function seedUser(id: string) {
  db.insert(userTable)
    .values({ id, name: id, email: `${id}@test.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
}

test('Upload batches: one batch id links several direct uploads and returns them together', async () => {
  const ownerId = `batch_owner_${Date.now()}`;
  const otherId = `batch_other_${Date.now()}`;
  seedUser(ownerId);
  seedUser(otherId);

  const client = await connect(ownerId);
  const files = ['one.png', 'two.png', 'three.png'];

  const created = await client.callTool({
    name: 'create_upload_batch',
    arguments: { label: 'Hero options', files: files.map((filename) => ({ filename })) },
  });
  assert.ok(!created.isError, 'create_upload_batch should succeed');
  const batch = created.structuredContent as any;
  assert.match(batch.batchId, /^bat_/);
  assert.equal(batch.uploads.length, 3);
  assert.match(batch.pageUrl, new RegExp(`/b/${batch.batchId}$`));

  const app = new Hono();
  app.route('/api/upload/direct', directUpload);
  app.route('/api/batches', batchesRoute);

  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 200, g: 20, b: 20 } } })
    .png()
    .toBuffer();

  for (const upload of batch.uploads) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), upload.filename);
    const res = await app.fetch(new Request(upload.uploadUrl, { method: 'POST', body: form }));
    assert.equal(res.status, 201);
  }

  // A second agent (same account) picks up the whole set from the batch URL.
  const fetched = await client.callTool({ name: 'get_upload_batch', arguments: { batchId: batch.pageUrl } });
  assert.ok(!fetched.isError, 'get_upload_batch should succeed');
  const data = fetched.structuredContent as any;
  assert.equal(data.count, 3);
  assert.equal(data.label, 'Hero options');
  assert.ok(data.items.every((item: any) => item.rawUrl && item.pageUrl && !('deleteToken' in item)));

  // Public JSON endpoint returns the same group without secrets.
  const httpRes = await app.fetch(new Request(`http://localhost/api/batches/${batch.batchId}`));
  assert.equal(httpRes.status, 200);
  const httpJson = (await httpRes.json()) as any;
  assert.equal(httpJson.items.length, 3);
  assert.ok(!JSON.stringify(httpJson).includes('deleteToken'));

  const listed = await client.callTool({ name: 'list_upload_batches', arguments: {} });
  assert.equal((listed.structuredContent as any).batches[0].count, 3);

  // Another user cannot add uploads to this batch.
  const otherClient = await connect(otherId);
  const denied = await otherClient.callTool({
    name: 'request_upload_url',
    arguments: { filename: 'sneaky.png', batchId: batch.batchId },
  });
  assert.ok(denied.isError, 'foreign batch must be rejected');

  // Clean up.
  const rows = await db.query.images.findMany({ where: eq(images.batchId, batch.batchId), with: { variants: true } });
  for (const row of rows) {
    await Promise.allSettled([storage.delete(row.filename), ...row.variants.map((v) => storage.delete(v.storageKey))]);
    db.delete(imageVariants).where(eq(imageVariants.imageId, row.id)).run();
    db.delete(images).where(eq(images.id, row.id)).run();
  }
  db.delete(uploadBatches).where(eq(uploadBatches.id, batch.batchId)).run();
  db.delete(userTable).where(eq(userTable.id, ownerId)).run();
  db.delete(userTable).where(eq(userTable.id, otherId)).run();
});
