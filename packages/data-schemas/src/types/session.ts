import type { Document, Types } from 'mongoose';

export interface ISession extends Document {
  refreshTokenHash: string;
  expiration: Date;
  user: Types.ObjectId;
  tenantId?: string;
  rotatedRefreshTokens?: RotatedRefreshToken[];
}

/**
 * A refresh token a rotation replaced (#149): usable until `graceUntil`, then kept (up to the
 * per-session cap) so a later reuse is detected and revokes the session.
 */
export interface RotatedRefreshToken {
  hash: string;
  graceUntil: Date;
  userAgentHash?: string;
}

export interface RotateRefreshTokenOptions {
  /** How long the replaced token stays usable, in milliseconds. 0 keeps none (no grace, no reuse detection). */
  graceMs: number;
  /** The rotating request's User-Agent; a grace refresh must present the same one. */
  userAgent?: string;
}

export interface CreateSessionOptions {
  expiration?: Date;
  /** Duration in milliseconds for session expiry. Default: 7 days */
  expiresIn?: number;
}

export interface UpsertSessionOptions {
  expiration: Date;
  tenantId?: string;
}

export interface UpdateExpirationOptions {
  /** Duration in milliseconds for session expiry. Default: 7 days */
  expiresIn?: number;
}

export interface SessionSearchParams {
  refreshToken?: string;
  userId?: string;
  sessionId?: string | { sessionId: string };
}

export interface SessionQueryOptions {
  lean?: boolean;
}

export interface DeleteSessionParams {
  refreshToken?: string;
  sessionId?: string;
}

export interface DeleteAllSessionsOptions {
  excludeCurrentSession?: boolean;
  currentSessionId?: string;
}

export interface SessionResult {
  session: Partial<ISession>;
  refreshToken: string;
}

export interface SignPayloadParams {
  payload: Record<string, unknown>;
  secret?: string;
  expirationTime: number;
}
