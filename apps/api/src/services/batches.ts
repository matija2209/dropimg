import crypto from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { images, uploadBatches, type Image, type ImageVariant, type UploadBatch } from '../db/schema.js';
import { config } from '../config.js';
import { serializeImageAsset } from '../lib/image-assets.js';

export const MAX_BATCH_FILES = 50;

export class BatchError extends Error {
  constructor(message: string, readonly statusCode: 400 | 403 | 404 = 400) {
    super(message);
    this.name = 'BatchError';
  }
}

export type BatchCaller = { id: string | null; isAdmin: boolean };

/** Batch ids are unguessable: anyone holding one can read the group, like an image URL. */
export function newBatchId(): string {
  return `bat_${crypto.randomBytes(9).toString('base64url')}`;
}

export function buildBatchUrls(batchId: string) {
  return {
    pageUrl: `${config.appUrl}/b/${batchId}`,
    apiUrl: `${config.publicBaseUrl.replace(/\/$/, '')}/api/batches/${batchId}`,
  };
}

export function createBatch(caller: BatchCaller, label?: string | null, projectId: string | null = null): UploadBatch {
  const batch: UploadBatch = {
    id: newBatchId(),
    userId: caller.id,
    label: label?.trim() ? label.trim().slice(0, 200) : null,
    projectId,
    createdAt: new Date(),
  };
  db.insert(uploadBatches).values(batch).run();
  return batch;
}

/**
 * Checks that the caller may add uploads to a batch. Returns the batch id to store,
 * or null when no batch was requested.
 */
export async function resolveBatchForUpload(
  rawBatchId: unknown,
  caller: BatchCaller
): Promise<string | null> {
  if (typeof rawBatchId !== 'string' || rawBatchId.trim() === '') {
    return null;
  }
  const batchId = rawBatchId.trim();
  const batch = await db.query.uploadBatches.findFirst({ where: eq(uploadBatches.id, batchId) });
  if (!batch) {
    throw new BatchError(`Upload batch not found: ${batchId}`, 404);
  }
  if (!caller.isAdmin && batch.userId !== caller.id) {
    throw new BatchError('You can only add uploads to your own batches.', 403);
  }
  return batch.id;
}

type ImageWithVariants = Image & { variants: ImageVariant[] };

/** Public view of an asset in a batch: no delete token, no owner id. */
export function serializeBatchItem(image: ImageWithVariants) {
  const serialized = serializeImageAsset(image);
  const rawUrl = `${config.cdnUrl}/raw/${image.filename}`;
  return {
    id: image.id,
    altName: image.altName,
    mediaType: serialized.mediaType,
    mimeType: image.mimeType,
    size: image.size,
    width: image.width,
    height: image.height,
    durationMs: serialized.durationMs,
    createdAt: image.createdAt,
    rawUrl,
    directUrl: serialized.directUrl,
    pageUrl: `${config.appUrl}/i/${image.id}`,
    markdown: `![${image.altName || image.id}](${rawUrl})`,
    responsiveHtml: serialized.responsiveHtml,
    variants: serialized.variants,
  };
}

export type SerializedBatch = ReturnType<typeof serializeBatch>;

export function serializeBatch(batch: UploadBatch, items: ImageWithVariants[]) {
  return {
    id: batch.id,
    label: batch.label,
    createdAt: batch.createdAt,
    count: items.length,
    ...buildBatchUrls(batch.id),
    items: items.map(serializeBatchItem),
  };
}

export async function getBatchWithImages(batchId: string) {
  const batch = await db.query.uploadBatches.findFirst({ where: eq(uploadBatches.id, batchId) });
  if (!batch) {
    return null;
  }
  const items = await db.query.images.findMany({
    where: eq(images.batchId, batch.id),
    orderBy: [asc(images.createdAt)],
    with: { variants: true },
  });
  return { batch, items };
}

export async function listBatchesForCaller(caller: BatchCaller, opts: { limit: number; offset: number }) {
  const ownerClause = caller.isAdmin
    ? undefined
    : caller.id
      ? eq(uploadBatches.userId, caller.id)
      : isNull(uploadBatches.userId);

  const batches = await db.query.uploadBatches.findMany({
    where: ownerClause,
    orderBy: [desc(uploadBatches.createdAt)],
    limit: opts.limit,
    offset: opts.offset,
  });

  if (batches.length === 0) {
    return [];
  }

  const counts = await db
    .select({ batchId: images.batchId, total: count() })
    .from(images)
    .where(and(inArray(images.batchId, batches.map((b) => b.id))))
    .groupBy(images.batchId);
  const countById = new Map(counts.map((row) => [row.batchId, row.total]));

  return batches.map((batch) => ({
    id: batch.id,
    label: batch.label,
    createdAt: batch.createdAt,
    count: countById.get(batch.id) ?? 0,
    ...buildBatchUrls(batch.id),
  }));
}

/** Adds assets the caller owns (or any, for admins) to a batch they own. */
export async function attachImagesToBatch(batchId: string, imageIds: string[], caller: BatchCaller) {
  const resolved = await resolveBatchForUpload(batchId, caller);
  if (!resolved) {
    throw new BatchError('batchId is required.');
  }
  const ids = [...new Set(imageIds.filter((id) => typeof id === 'string' && id))].slice(0, MAX_BATCH_FILES);
  if (ids.length === 0) {
    throw new BatchError('Pass imageIds: a list of asset ids to add to the batch.');
  }
  const rows = await db.query.images.findMany({ where: inArray(images.id, ids) });
  const allowed = rows.filter((row) => caller.isAdmin || (caller.id !== null && row.userId === caller.id));
  if (allowed.length !== ids.length) {
    throw new BatchError('Some assets were not found or are not yours.', 404);
  }
  // A batch started in a project passes it on to the assets added later (e.g. chunked videos).
  const batch = await db.query.uploadBatches.findFirst({ where: eq(uploadBatches.id, resolved) });
  db.update(images)
    .set(batch?.projectId ? { batchId: resolved, projectId: batch.projectId } : { batchId: resolved })
    .where(inArray(images.id, ids))
    .run();
  return ids;
}
