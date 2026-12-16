import { Hono } from 'hono';
import { authMiddleware } from '../lib/middleware.js';
import type { auth } from '../lib/auth.js';
import {
  attachImagesToBatch,
  BatchError,
  buildBatchUrls,
  createBatch,
  getBatchWithImages,
  listBatchesForCaller,
  serializeBatch,
} from '../services/batches.js';
import { ProjectError, resolveProjectForUpload } from '../services/projects.js';

const batchesRoute = new Hono<{
  Variables: {
    user?: typeof auth.$Infer.Session.user;
    session?: typeof auth.$Infer.Session.session;
  };
}>();

// Create an empty batch; pass its id as `batchId` on each upload.
batchesRoute.post('/', authMiddleware, async (c) => {
  const user = c.get('user') as { id?: string; role?: string } | undefined;
  const body = (await c.req.json().catch(() => ({}))) as { label?: unknown; projectId?: unknown };
  const caller = { id: user?.id ?? null, isAdmin: user?.role === 'admin' };
  try {
    // Optional: every upload in the batch lands in this project.
    const projectId = await resolveProjectForUpload(body.projectId, caller);
    const batch = createBatch(caller, typeof body.label === 'string' ? body.label : null, projectId);
    return c.json({ ...batch, count: 0, ...buildBatchUrls(batch.id) }, 201);
  } catch (error) {
    if (error instanceof ProjectError) {
      return c.json({ error: error.message }, error.statusCode);
    }
    throw error;
  }
});

// The caller's batches, newest first.
batchesRoute.get('/', authMiddleware, async (c) => {
  const user = c.get('user') as { id?: string; role?: string } | undefined;
  const limit = Math.min(Math.max(Number.parseInt(c.req.query('limit') || '20', 10) || 20, 1), 100);
  const offset = Math.max(Number.parseInt(c.req.query('offset') || '0', 10) || 0, 0);
  const batches = await listBatchesForCaller(
    { id: user?.id ?? null, isAdmin: user?.role === 'admin' },
    { limit, offset }
  );
  return c.json({ batches, limit, offset });
});

// Add already-uploaded assets (e.g. chunked videos) to a batch.
batchesRoute.post('/:id/items', authMiddleware, async (c) => {
  const user = c.get('user') as { id?: string; role?: string } | undefined;
  const body = (await c.req.json().catch(() => ({}))) as { imageIds?: unknown };
  const imageIds = Array.isArray(body.imageIds) ? body.imageIds.filter((v): v is string => typeof v === 'string') : [];
  try {
    const added = await attachImagesToBatch(c.req.param('id'), imageIds, {
      id: user?.id ?? null,
      isAdmin: user?.role === 'admin',
    });
    return c.json({ success: true, added });
  } catch (error) {
    if (error instanceof BatchError) {
      return c.json({ error: error.message }, error.statusCode);
    }
    throw error;
  }
});

// Anyone with the (unguessable) batch id can read it, like an image URL.
batchesRoute.get('/:id', async (c) => {
  const found = await getBatchWithImages(c.req.param('id'));
  if (!found) {
    return c.json({ error: 'Batch not found' }, 404);
  }
  return c.json(serializeBatch(found.batch, found.items));
});

export default batchesRoute;
