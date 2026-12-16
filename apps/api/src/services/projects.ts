import crypto from 'node:crypto';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { images, projects, uploadBatches, type Project } from '../db/schema.js';

export const MAX_PROJECT_NAME_LENGTH = 120;
export const MAX_PROJECT_MOVE_FILES = 100;

export class ProjectError extends Error {
  constructor(message: string, readonly statusCode: 400 | 403 | 404 = 400) {
    super(message);
    this.name = 'ProjectError';
  }
}

export type ProjectCaller = { id: string | null; isAdmin: boolean };

export function newProjectId(): string {
  return `prj_${crypto.randomBytes(9).toString('base64url')}`;
}

function cleanName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().slice(0, MAX_PROJECT_NAME_LENGTH) : '';
  if (!name) {
    throw new ProjectError('A project needs a name.');
  }
  return name;
}

function canManage(project: Project, caller: ProjectCaller): boolean {
  return caller.isAdmin || (caller.id !== null && project.userId === caller.id);
}

async function findProject(projectId: string): Promise<Project> {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!project) {
    throw new ProjectError(`Project not found: ${projectId}`, 404);
  }
  return project;
}

/** Loads a project the caller may manage (owner or admin). */
export async function getManagedProject(projectId: string, caller: ProjectCaller): Promise<Project> {
  const project = await findProject(projectId);
  if (!canManage(project, caller)) {
    // Same answer as a missing project, so ids of other accounts' projects are not confirmed.
    throw new ProjectError(`Project not found: ${projectId}`, 404);
  }
  return project;
}

export function createProject(caller: ProjectCaller, rawName: unknown): Project {
  if (!caller.id) {
    throw new ProjectError('Projects belong to a signed-in account. Sign in or use a personal API key.', 403);
  }
  const project: Project = {
    id: newProjectId(),
    userId: caller.id,
    name: cleanName(rawName),
    createdAt: new Date(),
  };
  db.insert(projects).values(project).run();
  return project;
}

export async function renameProject(projectId: string, caller: ProjectCaller, rawName: unknown): Promise<Project> {
  const project = await getManagedProject(projectId, caller);
  const name = cleanName(rawName);
  db.update(projects).set({ name }).where(eq(projects.id, project.id)).run();
  return { ...project, name };
}

/** Deletes the project only. Its assets stay in the gallery, just without a project. */
export async function deleteProject(projectId: string, caller: ProjectCaller): Promise<void> {
  const project = await getManagedProject(projectId, caller);
  db.transaction((tx) => {
    tx.update(images).set({ projectId: null }).where(eq(images.projectId, project.id)).run();
    tx.update(uploadBatches).set({ projectId: null }).where(eq(uploadBatches.projectId, project.id)).run();
    tx.delete(projects).where(eq(projects.id, project.id)).run();
  });
}

export async function listProjectsForCaller(caller: ProjectCaller) {
  if (!caller.id && !caller.isAdmin) {
    return [];
  }
  const rows = await db.query.projects.findMany({
    where: caller.isAdmin ? undefined : eq(projects.userId, caller.id as string),
    orderBy: [desc(projects.createdAt)],
  });
  if (rows.length === 0) {
    return [];
  }
  const counts = await db
    .select({ projectId: images.projectId, total: count() })
    .from(images)
    .where(inArray(images.projectId, rows.map((row) => row.id)))
    .groupBy(images.projectId);
  const countById = new Map(counts.map((row) => [row.projectId, row.total]));
  return rows.map((project) => serializeProject(project, countById.get(project.id) ?? 0));
}

export function serializeProject(project: Project, assetCount: number) {
  return {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    count: assetCount,
  };
}

/**
 * Checks that the caller may put an upload in a project and returns the project id to store.
 * With no project given, an upload into a batch inherits the batch's project.
 */
export async function resolveProjectForUpload(
  rawProjectId: unknown,
  caller: ProjectCaller,
  batchId?: string | null
): Promise<string | null> {
  const requested = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
  const batch = batchId
    ? await db.query.uploadBatches.findFirst({ where: eq(uploadBatches.id, batchId) })
    : undefined;

  if (!requested) {
    return batch?.projectId ?? null;
  }

  const project = await getManagedProject(requested, caller);
  if (batch?.projectId && batch.projectId !== project.id) {
    throw new ProjectError('That batch belongs to a different project.');
  }
  return project.id;
}

function cleanIds(imageIds: string[]): string[] {
  const ids = [...new Set(imageIds.filter((id) => typeof id === 'string' && id))].slice(0, MAX_PROJECT_MOVE_FILES);
  if (ids.length === 0) {
    throw new ProjectError('Pass imageIds: a list of asset ids.');
  }
  return ids;
}

async function loadMovableImages(ids: string[], caller: ProjectCaller) {
  const rows = await db.query.images.findMany({ where: inArray(images.id, ids) });
  const allowed = rows.filter((row) => caller.isAdmin || (caller.id !== null && row.userId === caller.id));
  if (allowed.length !== ids.length) {
    throw new ProjectError('Some assets were not found or are not yours.', 404);
  }
}

/** Moves assets the caller owns into a project they manage. */
export async function addImagesToProject(projectId: string, imageIds: string[], caller: ProjectCaller) {
  const project = await getManagedProject(projectId, caller);
  const ids = cleanIds(imageIds);
  await loadMovableImages(ids, caller);
  db.update(images).set({ projectId: project.id }).where(inArray(images.id, ids)).run();
  return ids;
}

/** Takes assets out of a project; they stay in the gallery. */
export async function removeImagesFromProject(projectId: string, imageIds: string[], caller: ProjectCaller) {
  const project = await getManagedProject(projectId, caller);
  const ids = cleanIds(imageIds);
  await loadMovableImages(ids, caller);
  db.update(images)
    .set({ projectId: null })
    .where(and(inArray(images.id, ids), eq(images.projectId, project.id)))
    .run();
  return ids;
}

/** Filter clause for gallery lists: a project id, or "none" for assets without a project. */
export function projectFilterClause(rawProject: string | undefined) {
  const value = rawProject?.trim();
  if (!value) {
    return undefined;
  }
  return value === 'none' ? isNull(images.projectId) : eq(images.projectId, value);
}
