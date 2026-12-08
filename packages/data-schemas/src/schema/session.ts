import mongoose, { Schema } from 'mongoose';
import { ISession } from '~/types';

const sessionSchema: Schema<ISession> = new Schema({
  refreshTokenHash: {
    type: String,
    required: true,
  },
  expiration: {
    type: Date,
    required: true,
    expires: 0,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  tenantId: {
    type: String,
    index: true,
  },
  /**
   * Refresh tokens this session replaced within the last few seconds. A refresh that raced the
   * rotation (two tabs, or a page boot and a request in flight) presents one of these; it gets an
   * access token, but only before `graceUntil` and only from the user agent that was rotated.
   */
  rotatedRefreshTokens: {
    type: [
      {
        _id: false,
        hash: { type: String, required: true },
        graceUntil: { type: Date, required: true },
        userAgentHash: { type: String },
      },
    ],
    default: undefined,
  },
});

sessionSchema.index({ user: 1, refreshTokenHash: 1 }, { unique: true });
sessionSchema.index({ user: 1, 'rotatedRefreshTokens.hash': 1 }, { sparse: true });

export default sessionSchema;
