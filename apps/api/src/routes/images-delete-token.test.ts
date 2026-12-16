import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';

import { db } from '../db/client.js';
import { images, user as userTable } from '../db/schema.js';
import imagesRoute from './images.js';
import { buildDropImgServer } from '../mcp/server.js';
import { canSeeDeleteToken, withoutDeleteToken } from '../lib/image-assets.js';

function seedImage(id: string, userId: string | null) {
  db.insert(images)
    .values({
      id,
      filename: `${id}.png`,
      mimeType: 'image/png',
      mediaType: 'image',
      size: 10,
      width: 1,
      height: 1,
      deleteToken: `secret-${id}`,
      userId,
      createdAt: new Date(),
    })
    .run();
}

async function mcpClient(context: Parameters<typeof buildDropImgServer>[0]) {
  const server = buildDropImgServer(context);
  const client = new Client({ name: 'token-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

test('Delete tokens: helpers only allow owners and admins', () => {
  assert.equal(canSeeDeleteToken({ userId: 'u1' }, { id: 'u1' }), true);
  assert.equal(canSeeDeleteToken({ userId: 'u1' }, { id: 'u2' }), false);
  assert.equal(canSeeDeleteToken({ userId: null }, { id: 'u2' }), false);
  assert.equal(canSeeDeleteToken({ userId: null }, undefined), false);
  assert.equal(canSeeDeleteToken({ userId: 'u1' }, { id: 'u2', role: 'admin' }), true);
  assert.deepEqual(withoutDeleteToken({ id: 'a', deleteToken: 'x' }), { id: 'a' });
});

test('Delete tokens: public image metadata and MCP reads never expose another caller\'s token', async () => {
  const stamp = Date.now();
  const ownerId = `token_owner_${stamp}`;
  db.insert(userTable)
    .values({ id: ownerId, name: ownerId, email: `${ownerId}@test.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() })
    .run();
  const ownedId = `own${stamp}`.slice(0, 16);
  const anonId = `anon${stamp}`.slice(0, 16);
  seedImage(ownedId, ownerId);
  seedImage(anonId, null);

  try {
    // Public HTTP metadata: no token for anyone.
    const app = new Hono();
    app.route('/api/images', imagesRoute);
    for (const id of [ownedId, anonId]) {
      const res = await app.fetch(new Request(`http://localhost/api/images/${id}`));
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.ok(!body.includes('deleteToken') && !body.includes(`secret-${id}`), `GET /api/images/${id} leaked the delete token`);
    }

    // MCP get_image on an ownerless image by a different user: no token.
    const stranger = await mcpClient({ user: { id: `stranger_${stamp}`, role: 'user' } });
    const strangerRead = await stranger.callTool({ name: 'get_image', arguments: { id: anonId } });
    assert.ok(!strangerRead.isError);
    assert.ok(!JSON.stringify(strangerRead).includes(`secret-${anonId}`), 'get_image leaked the token to a stranger');

    // The owner still gets it.
    const owner = await mcpClient({ user: { id: ownerId, role: 'user' } });
    const ownerRead = await owner.callTool({ name: 'get_image', arguments: { id: ownedId } });
    assert.equal((ownerRead.structuredContent as any).deleteToken, `secret-${ownedId}`);
  } finally {
    db.delete(images).where(eq(images.id, ownedId)).run();
    db.delete(images).where(eq(images.id, anonId)).run();
    db.delete(userTable).where(eq(userTable.id, ownerId)).run();
  }
});
