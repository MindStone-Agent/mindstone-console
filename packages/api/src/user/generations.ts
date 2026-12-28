import { logger } from '@librechat/data-schemas';
import type { AbortResult } from '../stream/interfaces/IJobStore';
import type { GenerationJob } from '../types/stream';

type OwnedJob = Pick<GenerationJob, 'createdAt' | 'metadata'>;

/** The caller a generation is checked against: the signed-in user and their tenant. */
export interface GenerationCaller {
  id?: string;
  tenantId?: string;
}

/** The owner fields a generation or one of its records (a steer receipt) carries. */
export interface GenerationOwnerFields {
  userId?: unknown;
  tenantId?: unknown;
}

/**
 * The one ownership rule for generations: the same user, in the same tenant. A record with no
 * owner, or a caller with no id, is never a match. A record with no tenant (from before
 * multi-tenancy) matches on the user alone.
 */
export function isOwnedBy(
  record: GenerationOwnerFields | null | undefined,
  user: GenerationCaller | null | undefined,
): boolean {
  if (record == null || user == null) {
    return false;
  }
  if (typeof user.id !== 'string' || user.id.length === 0 || record.userId !== user.id) {
    return false;
  }
  return record.tenantId == null || record.tenantId === user.tenantId;
}

/** Anything carrying a generation's owner fields in its metadata. */
type OwnerCarrying = { metadata?: GenerationOwnerFields | null };

/** The slice of the generation job manager needed to read one generation by its id. */
export interface GenerationReader<T extends OwnerCarrying = OwnedJob> {
  getJob: (streamId: string) => Promise<T | null | undefined>;
}

/**
 * Reads the generation at `streamId` for `user`. Someone else's generation (another user's or
 * another tenant's, or one with no recorded owner) comes back exactly as a missing one, so every
 * route that names a generation reads it through here first and answers both the same way.
 */
export async function getOwnedGeneration<T extends OwnerCarrying>(
  streamId: string,
  user: GenerationCaller | null | undefined,
  control: GenerationReader<T>,
): Promise<T | undefined> {
  const job = await control.getJob(streamId);
  if (job == null) {
    return undefined;
  }
  if (!isOwnedBy(job.metadata, user)) {
    /** Server-side only: the caller's answer is the same as for a missing generation. */
    logger.warn(
      `[getOwnedGeneration] Refused generation ${streamId} for user ${user?.id ?? '(none)'}: not its owner`,
    );
    return undefined;
  }
  return job;
}

/** The slice of the generation job manager needed to stop one caller-owned run. */
export interface OwnedGenerationControl {
  getJob: (streamId: string) => Promise<OwnedJob | undefined>;
  abortJob: (streamId: string, options: { expectedCreatedAt: number }) => Promise<AbortResult>;
}

/**
 * Stops `streamId` only when `user` owns it. A run owned by another user or tenant reads as
 * `job_not_found`, so a caller cannot tell it apart from one that does not exist. The epoch
 * fence keeps a replacement started between the read and the stop from being aborted.
 */
export async function abortOwnedGeneration(
  streamId: string,
  user: { id: string; tenantId?: string },
  control: OwnedGenerationControl,
): Promise<AbortResult> {
  const job = await getOwnedGeneration(streamId, user, control);
  if (!job) {
    return {
      success: false,
      failureReason: 'job_not_found',
      jobData: null,
      content: [],
      finalEvent: null,
      text: '',
      collectedUsage: [],
    };
  }
  return control.abortJob(streamId, { expectedCreatedAt: job.createdAt });
}
