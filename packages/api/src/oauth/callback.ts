import { logger } from '@librechat/data-schemas';
import { ErrorTypes } from 'librechat-data-provider';
import type { NextFunction, Response } from 'express';
import {
  buildOAuthFailureLog,
  isOAuthProtocolFailure,
  type OAuthFailureLog,
  type OAuthFailureRequest,
} from './failure';
import { AccountBannedError, describeBanStoreError, runBanCheck } from '~/auth/ban';

type LoginFunction = (
  user: unknown,
  options: { session: false },
  done: (err?: unknown) => void,
) => void;

export type OpenIDCallbackRequest = OAuthFailureRequest & {
  logIn?: LoginFunction;
  user?: unknown;
};

type OpenIDCallback = (err: unknown, user: unknown, info: unknown) => void;

type PassportMiddleware = (
  req: OpenIDCallbackRequest,
  res: Response,
  next: NextFunction,
) => unknown;

type PassportLike = {
  authenticate: (
    strategy: 'openid',
    options: {
      failureMessage: true;
      session: false;
    },
    callback: OpenIDCallback,
  ) => PassportMiddleware;
};

type OAuthCallbackLogLevel = 'warn' | 'error';

type OAuthCallbackLogger = Record<
  OAuthCallbackLogLevel,
  (message: string, details: OAuthFailureLog) => void
>;

export type AuthFailureRedirectOptions = {
  clientDomain?: string;
  authFailedError: string;
};

export type LogOpenIDCallbackFailureOptions = {
  logger: OAuthCallbackLogger;
  req: OAuthFailureRequest;
  err?: unknown;
  info?: unknown;
  level?: OAuthCallbackLogLevel;
};

export type OpenIDCallbackAuthenticatorOptions = AuthFailureRedirectOptions & {
  logger: OAuthCallbackLogger;
  passport: PassportLike;
};

export function redirectToAuthFailure(
  res: Response,
  { clientDomain, authFailedError }: AuthFailureRedirectOptions,
): void {
  res.redirect(`${clientDomain}/login?redirect=false&error=${authFailedError}`);
}

/**
 * Ban gate for a sign-in callback (console #376), ported from upstream LibreChat
 * ddbec7227ec0cec7d882fac80c70868938b01ab1 (upstream PR 21018). Returns whether the sign-in may
 * continue: `check` has already answered a banned user, and a check that cannot complete goes to
 * the login error page. The failure is logged by its kind and status only.
 */
export async function passSignInBanCheck<Req extends { banned?: boolean }, Res extends Response>(
  check: (req: Req, res: Res, next: (error?: unknown) => void) => Promise<unknown>,
  req: Req,
  res: Res,
  clientDomain?: string,
): Promise<boolean> {
  try {
    await runBanCheck(check, req, res);
  } catch (error) {
    logger.error('[passSignInBanCheck] Ban check failed to complete', describeBanStoreError(error));
    if (!res.headersSent) {
      redirectToAuthFailure(res, { clientDomain, authFailedError: ErrorTypes.AUTH_FAILED });
    }
    return false;
  }
  return !req.banned;
}

export function logOpenIDCallbackFailure({
  logger,
  req,
  err,
  info,
  level = 'warn',
}: LogOpenIDCallbackFailureOptions): void {
  logger[level](
    level === 'error'
      ? '[OpenID OAuth] Callback authentication error'
      : '[OpenID OAuth] Callback authentication failed',
    buildOAuthFailureLog({
      provider: 'openid',
      req,
      err,
      info,
      defaultMessage: 'OpenID authentication failed',
    }),
  );
}

export function createOpenIDCallbackAuthenticator({
  passport,
  logger,
  clientDomain,
  authFailedError,
}: OpenIDCallbackAuthenticatorOptions): (
  req: OpenIDCallbackRequest,
  res: Response,
  next: NextFunction,
) => unknown {
  return (req: OpenIDCallbackRequest, res: Response, next: NextFunction): unknown => {
    return passport.authenticate(
      'openid',
      {
        failureMessage: true,
        session: false,
      },
      (err: unknown, user: unknown, info: unknown) => {
        if (err) {
          /**
           * Console #333: the sign-in refused a banned account before its on-behalf-of
           * exchanges. It gets the answer #316's sign-in door gives a banned account.
           */
          if (err instanceof AccountBannedError) {
            logOpenIDCallbackFailure({ logger, req, err, info });
            return res.redirect(`${clientDomain}/oauth/error`);
          }
          if (isOAuthProtocolFailure(err, info)) {
            logOpenIDCallbackFailure({ logger, req, err, info });
            return redirectToAuthFailure(res, { clientDomain, authFailedError });
          }

          logOpenIDCallbackFailure({ logger, req, err, info, level: 'error' });
          return next(err);
        }

        if (!user) {
          logOpenIDCallbackFailure({ logger, req, err, info });
          return redirectToAuthFailure(res, { clientDomain, authFailedError });
        }

        if (typeof req.logIn !== 'function') {
          req.user = user;
          return next();
        }

        return req.logIn(user, { session: false }, (loginErr?: unknown) => {
          if (loginErr) {
            logOpenIDCallbackFailure({ logger, req, err: loginErr, info, level: 'error' });
            return next(loginErr);
          }
          return next();
        });
      },
    )(req, res, next);
  };
}
