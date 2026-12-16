import { Hono } from 'hono';
import { authMiddleware } from '../lib/middleware.js';
import type { auth } from '../lib/auth.js';
import {
  addImagesToProject,
  createProject,
  deleteProject,
  listProjectsForCaller,
  ProjectError,
  removeImagesFromProject,
  renameProject,
  serializeProject,
  type ProjectCaller,
} from '../services/projects.js';

const projectsRoute = new Hono<{
  Variables: {
    user?: typeof auth.$Infer.Session.user;
    session?: typeof auth.$Infer.Session.session;
  };
}>();

projectsRoute.use('*', authMiddleware);

function callerOf(c: { get(key: 'user'): unknown }): ProjectCaller {
  const user = c.get('user') as { id?: string; role?: string } | undefined;
  return { id: user?.id ?? null, isAdmin: user?.role === 'admin' };
}

function fail(c: { json(body: unknown, status: 400 | 403 | 404): Response }, error: unknown) {
  if (error instanceof ProjectError) {
    return c.json({ error: error.message }, error.statusCode);
  }
  throw error;
}

function idsFrom(body: { imageIds?: unknown }): string[] {
  return Array.isArray(body.imageIds) ? body.imageIds.filter((v): v is string => typeof v === 'string') : [];
}

projectsRoute.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  try {
    return c.json(serializeProject(createProject(callerOf(c), body.name), 0), 201);
  } catch (error) {
    return fail(c, error);
  }
});

projectsRoute.get('/', async (c) => c.json({ projects: await listProjectsForCaller(callerOf(c)) }));

projectsRoute.patch('/:id', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  try {
    const project = await renameProject(c.req.param('id'), callerOf(c), body.name);
    return c.json({ id: project.id, name: project.name, createdAt: project.createdAt });
  } catch (error) {
    return fail(c, error);
  }
});

// Removes the project only; its assets stay in the gallery.
projectsRoute.delete('/:id', async (c) => {
  try {
    await deleteProject(c.req.param('id'), callerOf(c));
    return c.json({ success: true });
  } catch (error) {
    return fail(c, error);
  }
});

projectsRoute.post('/:id/items', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { imageIds?: unknown };
  try {
    return c.json({ success: true, added: await addImagesToProject(c.req.param('id'), idsFrom(body), callerOf(c)) });
  } catch (error) {
    return fail(c, error);
  }
});

projectsRoute.delete('/:id/items', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { imageIds?: unknown };
  try {
    return c.json({ success: true, removed: await removeImagesFromProject(c.req.param('id'), idsFrom(body), callerOf(c)) });
  } catch (error) {
    return fail(c, error);
  }
});

export default projectsRoute;
