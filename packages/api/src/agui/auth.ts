import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { AGUIEndpoint } from 'librechat-data-provider';
import type { AGUIHTTP } from './http';
import { AGUIError, readAGUIJSON } from './http';

export interface AGUIIdentity {
  userId: string;
  tenantId?: string;
  role: string;
}
export interface AGUIToken {
  value: string;
  expiresAt: number;
}
export interface AGUICache<T> {
  get: (key: string) => Promise<T | undefined>;
  set: (key: string, value: T, ttlMs: number) => Promise<unknown>;
  delete: (key: string) => Promise<unknown>;
}
export const aguiFingerprint = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** The session service establishes identity; JWT decoding here only bounds cache lifetime. */
export function createAGUIUserTokenProvider(
  provider: () => Promise<{ access_token?: string; expires_at?: number } | null>,
): () => Promise<AGUIToken | null> {
  return async (): Promise<AGUIToken | null> => {
    const tokens = await provider();
    if (!tokens?.access_token) return null;
    let exp: number | undefined;
    try {
      const claims: unknown = JSON.parse(
        Buffer.from(tokens.access_token.split('.')[1], 'base64url').toString(),
      );
      if (claims && typeof claims === 'object' && 'exp' in claims && typeof claims.exp === 'number')
        exp = claims.exp;
    } catch {
      /* Opaque access tokens rely on the session expiry. */
    }
    const expiresAt = Math.min(tokens.expires_at ?? Infinity, exp ?? Infinity) * 1000;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return { value: tokens.access_token, expiresAt };
  };
}

export function resolveAGUISecret(reference: string, env: NodeJS.ProcessEnv): string {
  const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(reference);
  const value = match && env[match[1]];
  if (!value || /[\r\n]/.test(value)) throw new AGUIError('AGUI_SECRET_UNAVAILABLE', 503);
  return value;
}

export interface AGUIAuthDeps {
  http: AGUIHTTP;
  env: NodeJS.ProcessEnv;
  cache: AGUICache<AGUIToken>;
  now?: () => number;
}
const exchangeResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string().refine((value) => value.toLowerCase() === 'bearer'),
  expires_in: z.number().positive().finite(),
  issued_token_type: z.literal('urn:ietf:params:oauth:token-type:access_token').optional(),
});

function tokenClaims(token: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    if (value && typeof value === 'object' && !Array.isArray(value))
      return Object.fromEntries(Object.entries(value));
  } catch {
    /* The authenticated token endpoint must return the configured JWT profile. */
  }
  throw new AGUIError('AGUI_TOKEN_CLAIMS_INVALID', 401);
}

/** TLS authenticates the issuer response; the external agent still verifies the JWT signature. */
function validateDelegation(
  token: string,
  source: string,
  clientId: string,
  audience: string,
  scopes: string[],
): number {
  const claims = tokenClaims(token);
  const original = tokenClaims(source);
  const actor = claims.act;
  const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
  const granted = typeof claims.scope === 'string' ? claims.scope.split(' ') : [];
  if (
    typeof original.sub !== 'string' ||
    claims.sub !== original.sub ||
    !actor ||
    typeof actor !== 'object' ||
    !('sub' in actor) ||
    actor.sub !== clientId ||
    !Array.isArray(audiences) ||
    !audiences.includes(audience) ||
    scopes.some((scope) => !granted.includes(scope)) ||
    typeof claims.exp !== 'number' ||
    !Number.isFinite(claims.exp)
  )
    throw new AGUIError('AGUI_TOKEN_CLAIMS_INVALID', 401);
  return claims.exp * 1000;
}

/** Separate RFC 8693 profile; deliberately leaves the existing MCP Entra grant untouched. */
export type AGUIAuthenticate = (
  endpoint: AGUIEndpoint,
  identity: AGUIIdentity,
  getUserToken: () => Promise<AGUIToken | null>,
) => Promise<AGUIToken>;
export function createAGUIAuth(deps: AGUIAuthDeps): AGUIAuthenticate {
  const now = deps.now ?? Date.now;
  const flights = new Map<string, Promise<AGUIToken>>();
  return async (
    endpoint: AGUIEndpoint,
    identity: AGUIIdentity,
    getUserToken: () => Promise<AGUIToken | null>,
  ): Promise<AGUIToken> => {
    if (endpoint.auth.mode === 'api_key') {
      return { value: resolveAGUISecret(endpoint.auth.apiKey, deps.env), expiresAt: Infinity };
    }
    const source = await getUserToken();
    if (!source || source.expiresAt <= now() || /[\r\n]/.test(source.value)) {
      throw new AGUIError('AGUI_USER_TOKEN_UNAVAILABLE', 401);
    }
    if (endpoint.auth.mode === 'user_token') return source;
    const auth = endpoint.auth;
    const clientSecret = resolveAGUISecret(auth.clientSecret, deps.env);
    const key = aguiFingerprint([
      identity.userId,
      identity.tenantId,
      endpoint,
      source.value,
      clientSecret,
    ]);
    const cached = await deps.cache.get(key);
    if (cached && cached.expiresAt > now() + 5_000) return cached;
    const running = flights.get(key);
    if (running) return running;
    const exchange = async (): Promise<AGUIToken> => {
      const startedAt = now();
      const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: source.value,
        subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        client_id: auth.clientId,
        client_secret: clientSecret,
        audience: auth.audience,
        scope: auth.scopes.join(' '),
      });
      const token = await deps.http(
        auth.tokenUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(endpoint.discoveryTimeoutMs),
        },
        endpoint,
        async (response) => {
          if (!response.ok) throw new AGUIError('AGUI_TOKEN_EXCHANGE_FAILED', 401);
          const parsed = exchangeResponse.safeParse(await readAGUIJSON(response));
          if (!parsed.success || /[\r\n]/.test(parsed.data.access_token))
            throw new AGUIError('AGUI_TOKEN_EXCHANGE_FAILED', 401);
          return {
            value: parsed.data.access_token,
            expiresAt: Math.min(
              source.expiresAt,
              startedAt + parsed.data.expires_in * 1000,
              validateDelegation(
                parsed.data.access_token,
                source.value,
                auth.clientId,
                auth.audience,
                auth.scopes,
              ),
            ),
          };
        },
      );
      const ttl = token.expiresAt - now() - 5_000;
      if (ttl <= 0) throw new AGUIError('AGUI_TOKEN_EXCHANGE_FAILED', 401);
      await deps.cache.set(key, token, ttl);
      return token;
    };
    const promise = exchange();
    flights.set(key, promise);
    try {
      return await promise;
    } finally {
      flights.delete(key);
    }
  };
}
