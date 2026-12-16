import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import sharp from 'sharp';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';

import { buildDropImgServer } from './server.js';
import { db } from '../db/client.js';
import { apiKeys, images, imageVariants, projects, uploadBatches, user as userTable } from '../db/schema.js';
import { config, storage } from '../config.js';
import { generateApiKey } from '../lib/mcp-auth.js';
import directUpload from '../routes/direct-upload.js';
import batchesRoute from '../routes/batches.js';
import projectsRoute from '../routes/projects.js';
import imagesRoute from '../routes/images.js';

async function connect(userId: string) {
  const server = buildDropImgServer({ user: { id: userId, role: 'user' } });
  const client = new Client({ name: 'project-test-client', version: '1.0.0' });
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

async function removeImages(rows: Array<{ id: string; filename: string; variants: Array<{ storageKey: string }> }>) {
  for (const row of rows) {
    await Promise.allSettled([storage.delete(row.filename), ...row.variants.map((v) => storage.delete(v.storageKey))]);
    db.delete(imageVariants).where(eq(imageVariants.imageId, row.id)).run();
    db.delete(images).where(eq(images.id, row.id)).run();
  }
}

test('Projects: uploads are filed under a project, scoped to its owner, and survive project deletion', async () => {
  const ownerId = `proj_owner_${Date.now()}`;
  const otherId = `proj_other_${Date.now()}`;
  seedUser(ownerId);
  seedUser(otherId);

  const owner = await connect(ownerId);
  const other = await connect(otherId);

  const made = await owner.callTool({ name: 'create_project', arguments: { name: '  Acme website  ' } });
  assert.ok(!made.isError, 'create_project should succeed');
  const project = made.structuredContent as any;
  assert.match(project.id, /^prj_/);
  assert.equal(project.name, 'Acme website');

  const empty = await owner.callTool({ name: 'create_project', arguments: { name: 'Side project' } });
  const sideProject = empty.structuredContent as any;

  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 90, b: 200 } } })
    .png()
    .toBuffer();
  const app = new Hono();
  app.route('/api/upload/direct', directUpload);

  async function uploadWithTicket(client: Client, args: Record<string, unknown>) {
    const res = await client.callTool({ name: 'request_upload_url', arguments: { filename: 'a.png', ...args } });
    if (res.isError) return { res };
    const info = res.structuredContent as any;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'a.png');
    const upload = await app.fetch(new Request(info.uploadUrl, { method: 'POST', body: form }));
    return { res, upload, info };
  }

  // Upload into the project, and one outside any project.
  const inProject = await uploadWithTicket(owner, { projectId: project.id });
  assert.equal(inProject.upload?.status, 201);
  assert.equal((inProject.info as any).projectId, project.id);
  const loose = await uploadWithTicket(owner, {});
  assert.equal(loose.upload?.status, 201);

  const inProjectId = ((await inProject.upload!.json()) as any).id as string;
  const looseId = ((await loose.upload!.json()) as any).id as string;

  const stored = await db.query.images.findFirst({ where: eq(images.id, inProjectId) });
  assert.equal(stored?.projectId, project.id);

  // list_images filters by project, and "none" finds the rest.
  const filtered = await owner.callTool({ name: 'list_images', arguments: { projectId: project.id } });
  assert.deepEqual((filtered.structuredContent as any).images.map((i: any) => i.id), [inProjectId]);
  const unfiled = await owner.callTool({ name: 'list_images', arguments: { projectId: 'none' } });
  assert.ok((unfiled.structuredContent as any).images.some((i: any) => i.id === looseId));
  assert.ok(!(unfiled.structuredContent as any).images.some((i: any) => i.id === inProjectId));

  // list_projects shows counts, and only the caller's own projects.
  const listed = await owner.callTool({ name: 'list_projects', arguments: {} });
  const counts = Object.fromEntries((listed.structuredContent as any).projects.map((p: any) => [p.id, p.count]));
  assert.equal(counts[project.id], 1);
  assert.equal(counts[sideProject.id], 0);
  const otherList = await other.callTool({ name: 'list_projects', arguments: {} });
  assert.equal((otherList.structuredContent as any).count, 0);

  // Another account cannot see, use, rename or delete the project.
  assert.ok((await uploadWithTicket(other, { projectId: project.id })).res.isError, 'foreign project must be rejected');
  assert.ok((await other.callTool({ name: 'rename_project', arguments: { projectId: project.id, name: 'Mine now' } })).isError);
  assert.ok((await other.callTool({ name: 'delete_project', arguments: { projectId: project.id } })).isError);
  assert.ok((await other.callTool({ name: 'move_images_to_project', arguments: { projectId: project.id, imageIds: [inProjectId] } })).isError);

  // A batch created in a project passes it on to every upload; a different project conflicts.
  const batchRes = await owner.callTool({
    name: 'create_upload_batch',
    arguments: { label: 'Hero', projectId: project.id, files: [{ filename: 'b.png' }] },
  });
  assert.ok(!batchRes.isError);
  const batch = batchRes.structuredContent as any;
  assert.equal(batch.projectId, project.id);
  const batchUpload = new FormData();
  batchUpload.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'b.png');
  const batchPost = await app.fetch(new Request(batch.uploads[0].uploadUrl, { method: 'POST', body: batchUpload }));
  assert.equal(batchPost.status, 201);
  const batchedId = ((await batchPost.json()) as any).id as string;
  assert.equal((await db.query.images.findFirst({ where: eq(images.id, batchedId) }))?.projectId, project.id);

  const conflict = await owner.callTool({
    name: 'request_upload_url',
    arguments: { filename: 'c.png', batchId: batch.batchId, projectId: sideProject.id },
  });
  assert.ok(conflict.isError, 'batch and upload in different projects must conflict');

  // Move an existing upload in, then out.
  const moved = await owner.callTool({
    name: 'move_images_to_project',
    arguments: { projectId: sideProject.id, imageIds: [looseId] },
  });
  assert.ok(!moved.isError);
  assert.equal((await db.query.images.findFirst({ where: eq(images.id, looseId) }))?.projectId, sideProject.id);
  await owner.callTool({
    name: 'move_images_to_project',
    arguments: { projectId: sideProject.id, imageIds: [looseId], remove: true },
  });
  assert.equal((await db.query.images.findFirst({ where: eq(images.id, looseId) }))?.projectId, null);

  // Deleting a project keeps its assets and batches.
  const deleted = await owner.callTool({ name: 'delete_project', arguments: { projectId: project.id } });
  assert.ok(!deleted.isError);
  const survivor = await db.query.images.findFirst({ where: eq(images.id, inProjectId) });
  assert.ok(survivor, 'asset must survive project deletion');
  assert.equal(survivor?.projectId, null);
  assert.equal((await db.query.uploadBatches.findFirst({ where: eq(uploadBatches.id, batch.batchId) }))?.projectId, null);

  // Clean up.
  const rows = await db.query.images.findMany({
    where: inArray(images.id, [inProjectId, looseId, batchedId]),
    with: { variants: true },
  });
  await removeImages(rows);
  db.delete(uploadBatches).where(eq(uploadBatches.id, batch.batchId)).run();
  db.delete(projects).where(eq(projects.userId, ownerId)).run();
  db.delete(userTable).where(eq(userTable.id, ownerId)).run();
  db.delete(userTable).where(eq(userTable.id, otherId)).run();
});

test('Projects HTTP API: create, list, rename, filter the gallery, delete; master token has no account', async () => {
  const ownerId = `proj_http_${Date.now()}`;
  const otherId = `proj_http_other_${Date.now()}`;
  seedUser(ownerId);
  seedUser(otherId);

  const makeKey = (userId: string, name: string) => {
    const { key, keyHash, keyPrefix } = generateApiKey();
    db.insert(apiKeys).values({ id: `key_${name}_${Date.now()}`, userId, name, keyHash, keyPrefix, createdAt: new Date() }).run();
    return key;
  };
  const ownerKey = makeKey(ownerId, 'owner');
  const otherKey = makeKey(otherId, 'other');

  const app = new Hono();
  app.route('/api/projects', projectsRoute);
  app.route('/api/images', imagesRoute);
  app.route('/api/batches', batchesRoute);

  const call = (key: string, method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );

  // The master token is not an account, so it cannot own a project.
  assert.equal((await call(config.adminToken, 'POST', '/api/projects', { name: 'Nope' })).status, 403);
  assert.equal((await call('', 'POST', '/api/projects', { name: 'Nope' })).status, 401);

  assert.equal((await call(ownerKey, 'POST', '/api/projects', { name: '   ' })).status, 400);
  const created = await call(ownerKey, 'POST', '/api/projects', { name: 'Docs site' });
  assert.equal(created.status, 201);
  const project = (await created.json()) as any;
  assert.match(project.id, /^prj_/);

  const listed = (await (await call(ownerKey, 'GET', '/api/projects')).json()) as any;
  assert.deepEqual(listed.projects.map((p: any) => p.name), ['Docs site']);
  assert.deepEqual(((await (await call(otherKey, 'GET', '/api/projects')).json()) as any).projects, []);

  const renamed = await call(ownerKey, 'PATCH', `/api/projects/${project.id}`, { name: 'Docs' });
  assert.equal(renamed.status, 200);
  assert.equal(((await renamed.json()) as any).name, 'Docs');
  assert.equal((await call(otherKey, 'PATCH', `/api/projects/${project.id}`, { name: 'Hijack' })).status, 404);
  assert.equal((await call(otherKey, 'DELETE', `/api/projects/${project.id}`)).status, 404);

  // A batch started in a project; a foreign project is refused.
  const batch = await call(ownerKey, 'POST', '/api/batches', { label: 'Shots', projectId: project.id });
  assert.equal(batch.status, 201);
  assert.equal(((await batch.json()) as any).projectId, project.id);
  assert.equal((await call(otherKey, 'POST', '/api/batches', { projectId: project.id })).status, 404);

  // Gallery filter by project.
  const imageId = `proj_img_${Date.now()}`;
  db.insert(images)
    .values({
      id: imageId, filename: `${imageId}.png`, mimeType: 'image/png', size: 1, deleteToken: 'tok', userId: ownerId,
      createdAt: new Date(),
    })
    .run();
  const add = await call(ownerKey, 'POST', `/api/projects/${project.id}/items`, { imageIds: [imageId] });
  assert.equal(add.status, 200);
  assert.equal((await call(otherKey, 'POST', `/api/projects/${project.id}/items`, { imageIds: [imageId] })).status, 404);

  const inProject = (await (await call(ownerKey, 'GET', `/api/images?projectId=${project.id}`)).json()) as any[];
  assert.deepEqual(inProject.map((i) => i.id), [imageId]);
  assert.equal(inProject[0].projectId, project.id);
  const outside = (await (await call(ownerKey, 'GET', '/api/images?projectId=none')).json()) as any[];
  assert.ok(!outside.some((i) => i.id === imageId));

  assert.equal((await call(ownerKey, 'DELETE', `/api/projects/${project.id}/items`, { imageIds: [imageId] })).status, 200);
  assert.equal((await db.query.images.findFirst({ where: eq(images.id, imageId) }))?.projectId, null);

  assert.equal((await call(ownerKey, 'DELETE', `/api/projects/${project.id}`)).status, 200);
  assert.equal((await db.query.projects.findFirst({ where: eq(projects.id, project.id) })), undefined);

  db.delete(images).where(eq(images.id, imageId)).run();
  db.delete(uploadBatches).where(eq(uploadBatches.userId, ownerId)).run();
  db.delete(userTable).where(eq(userTable.id, ownerId)).run();
  db.delete(userTable).where(eq(userTable.id, otherId)).run();
});
