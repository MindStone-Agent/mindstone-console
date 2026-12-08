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
   * The last few refresh tokens this session replaced (hashed; at most five). A refresh that raced
   * the rotation (two tabs, or a page boot and a request in flight) presents one of these and gets
   * an access token, but only before `graceUntil` and only with the rotating request's user agent.
   * Entries stay past `graceUntil` so that a later reuse is recognised and revokes the session.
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
