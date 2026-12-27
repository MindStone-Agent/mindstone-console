import type {
  TUserFavorite,
  RefillIntervalUnit,
  StatefulCodeEnvironment,
} from 'librechat-data-provider';
import type { Document, Types } from 'mongoose';
import { CursorPaginationParams } from '~/common';

export interface IUser extends Document {
  _id: Types.ObjectId;
  /**
   * Mongoose's `Document.id` virtual is typed `id?: any`. At runtime it's
   * always `_id.toString()` for a hydrated doc, so narrow to a required
   * string. This also lets `IUser` satisfy Express.User augmentations
   * (the OIDC remote-agent middleware assigns `req.user = IUser` where
   * the project's local `Express.User` requires `id: string`).
   */
  id: string;
  name?: string;
  username?: string;
  email: string;
  emailVerified: boolean;
  password?: string;
  avatar?: string;
  provider: string;
  role?: string;
  googleId?: string;
  facebookId?: string;
  openidId?: string;
  samlId?: string;
  ldapId?: string;
  githubId?: string;
  discordId?: string;
  appleId?: string;
  plugins?: string[];
  openidIssuer?: string;
  twoFactorEnabled?: boolean;
  totpSecret?: string;
  /** The time step of the last authenticator code accepted for `totpSecret`. */
  totpLastStep?: number;
  backupCodes?: Array<{
    codeHash: string;
    used: boolean;
    usedAt?: Date | null;
  }>;
  pendingTotpSecret?: string;
  pendingBackupCodes?: Array<{
    codeHash: string;
    used: boolean;
    usedAt?: Date | null;
  }>;
  refreshToken?: Array<{
    refreshToken: string;
  }>;
  expiresAt?: Date;
  termsAccepted?: boolean;
  termsAcceptedAt?: Date | null;
  /** Internal fence that prevents agent-trigger admission during account deletion. */
  agentTriggerDeletionStartedAt?: Date;
  /** MindStone Console #160: when an Admin disabled the account (null while enabled). */
  disabledAt?: Date | null;
  /** MindStone Console #160: the password is temporary and must be changed first. */
  mustChangePassword?: boolean;
  /** When the password last changed (set, reset or replaced); a reset link issued before it is spent. */
  credentialsChangedAt?: Date | null;
  /** MindStone Console #160: the last sign-in (a new session). */
  lastLoginAt?: Date | null;
  /** Expiring fences closing subagent admission while bulk deletions drain. */
  subagentAdmissionFences?: Array<{
    token: string;
    expiresAt: Date;
  }>;
  personalization?: {
    memories?: boolean;
    statefulCodeEnvironment?: StatefulCodeEnvironment;
    /** The person's named theme (MindStone Console #154). */
    theme?: 'aviator' | 'classic' | 'high-contrast' | 'brand';
    /** The person's light/dark mode (MindStone Console #154). */
    themeMode?: 'light' | 'dark' | 'system';
  };
  favorites?: TUserFavorite[];
  /** Display order for the sidebar's Pinned section: favorite and pinned-chat
   *  entry keys interleaved (`agent:`, `spec:`, `model:`, `convo:` prefixes). */
  pinnedOrder?: string[];
  /** Per-skill active/inactive overrides. Key = skillId, value = active state. */
  skillStates?: Record<string, boolean>;
  createdAt?: Date;
  updatedAt?: Date;
  /** Field for external source identification (for consistency with TPrincipal schema) */
  idOnTheSource?: string;
  tenantId?: string;
  federatedTokens?: OIDCTokens;
  openidTokens?: OIDCTokens;
}

export interface OIDCTokens {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  expires_at?: number;
}

export interface BalanceConfig {
  enabled?: boolean;
  startBalance?: number;
  autoRefillEnabled?: boolean;
  refillIntervalValue?: number;
  refillIntervalUnit?: RefillIntervalUnit;
  refillAmount?: number;
  reservationTtlMs?: number;
}

export interface CreateUserRequest extends Partial<IUser> {
  email: string;
}

export interface UpdateUserRequest {
  name?: string;
  username?: string;
  email?: string;
  role?: string;
  emailVerified?: boolean;
  avatar?: string;
  plugins?: string[];
  twoFactorEnabled?: boolean;
  termsAccepted?: boolean;
  termsAcceptedAt?: Date | null;
  personalization?: {
    memories?: boolean;
    statefulCodeEnvironment?: StatefulCodeEnvironment;
    /** The person's named theme (MindStone Console #154). */
    theme?: 'aviator' | 'classic' | 'high-contrast' | 'brand';
    /** The person's light/dark mode (MindStone Console #154). */
    themeMode?: 'light' | 'dark' | 'system';
  };
  skillStates?: Record<string, boolean>;
}

export interface UserDeleteResult {
  deletedCount: number;
  message: string;
}

export interface UserFilterOptions extends CursorPaginationParams {
  _id?: Types.ObjectId | string;
  // Includes email, username and name
  search?: string;
  role?: string;
  emailVerified?: boolean;
  provider?: string;
  twoFactorEnabled?: boolean;
  // External IDs
  googleId?: string;
  facebookId?: string;
  openidId?: string;
  samlId?: string;
  ldapId?: string;
  githubId?: string;
  discordId?: string;
  appleId?: string;
  // Date filters
  createdAfter?: string;
  createdBefore?: string;
}

export interface UserQueryOptions {
  fieldsToSelect?: string | string[] | null;
  lean?: boolean;
}
