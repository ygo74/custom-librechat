import { z } from 'zod';
import type { AGUIEndpoint } from 'librechat-data-provider';
import type { AGUICache, AGUIIdentity, AGUIToken } from './auth';
import type { AGUIHTTP } from './http';
import { AGUIError, readAGUIJSON } from './http';
import { aguiFingerprint } from './auth';

interface VisibilityDeps {
  http: AGUIHTTP;
  cache: AGUICache<{ authorized: boolean; expiresAt: number }>;
  authenticate: (
    endpoint: AGUIEndpoint,
    identity: AGUIIdentity,
    getUserToken: () => Promise<AGUIToken | null>,
  ) => Promise<AGUIToken>;
  now?: () => number;
}
const authorizationResponse = z.object({ authorized: z.boolean() }).strict();

export interface AGUIVisibility {
  invalidate: (endpoint: AGUIEndpoint, identity: AGUIIdentity) => Promise<void>;
  canAccess: (
    endpoint: AGUIEndpoint,
    identity: AGUIIdentity,
    getUserToken: () => Promise<AGUIToken | null>,
    fresh?: boolean,
  ) => Promise<boolean>;
  list: (
    endpoints: AGUIEndpoint[],
    identity: AGUIIdentity,
    getUserToken: () => Promise<AGUIToken | null>,
  ) => Promise<AGUIEndpoint[]>;
}
export function createAGUIVisibility(deps: VisibilityDeps): AGUIVisibility {
  const now = deps.now ?? Date.now;
  const flights = new Map<string, Promise<boolean>>();
  const keys = new Map<string, string>();
  const identityKey = (endpoint: AGUIEndpoint, identity: AGUIIdentity) =>
    aguiFingerprint([endpoint, identity]);
  const invalidate = async (endpoint: AGUIEndpoint, identity: AGUIIdentity) => {
    const base = identityKey(endpoint, identity);
    const key = keys.get(base);
    if (key) await deps.cache.delete(key);
    keys.delete(base);
  };
  const canAccess = async (
    endpoint: AGUIEndpoint,
    identity: AGUIIdentity,
    getUserToken: () => Promise<AGUIToken | null>,
    fresh = false,
  ): Promise<boolean> => {
    if (endpoint.visibility && !endpoint.visibility.roles.includes(identity.role)) return false;
    if (endpoint.auth.mode === 'api_key') return true;
    const token = await deps.authenticate(endpoint, identity, getUserToken);
    if (!endpoint.discoveryUrl) throw new AGUIError('AGUI_DISCOVERY_REQUIRED', 503);
    const base = identityKey(endpoint, identity);
    const key = aguiFingerprint([base, token.value]);
    if (keys.size >= 512) keys.delete(keys.keys().next().value ?? '');
    keys.set(base, key);
    const cached = !fresh && (await deps.cache.get(key));
    if (cached && cached.expiresAt > now()) return cached.authorized;
    const existing = flights.get(key);
    if (existing && !fresh) return existing;
    const discover = async (): Promise<boolean> => {
      const authorized = await deps.http(
        endpoint.discoveryUrl!,
        {
          headers: { Authorization: `Bearer ${token.value}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(endpoint.discoveryTimeoutMs),
        },
        endpoint,
        async (response) => {
          if (response.status === 401 || response.status === 403) return false;
          if (!response.ok) throw new AGUIError('AGUI_DISCOVERY_FAILED');
          const parsed = authorizationResponse.safeParse(await readAGUIJSON(response));
          if (!parsed.success) throw new AGUIError('AGUI_DISCOVERY_FAILED');
          return parsed.data.authorized;
        },
      );
      const ttl = Math.min(
        authorized ? endpoint.discoveryTtlMs : endpoint.denialTtlMs,
        token.expiresAt - now(),
      );
      if (ttl > 0) await deps.cache.set(key, { authorized, expiresAt: now() + ttl }, ttl);
      return authorized;
    };
    const promise = discover();
    flights.set(key, promise);
    try {
      return await promise;
    } catch (error) {
      await deps.cache.delete(key);
      throw error;
    } finally {
      if (flights.get(key) === promise) flights.delete(key);
    }
  };
  const list = async (
    endpoints: AGUIEndpoint[],
    identity: AGUIIdentity,
    getUserToken: () => Promise<AGUIToken | null>,
  ) => {
    const permitted: AGUIEndpoint[] = [];
    const results = await Promise.allSettled(
      endpoints.map((endpoint) => canAccess(endpoint, identity, getUserToken)),
    );
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value) permitted.push(endpoints[index]);
    });
    return permitted;
  };
  return { canAccess, list, invalidate };
}
