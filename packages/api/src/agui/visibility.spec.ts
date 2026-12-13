import { aguiEndpointSchema } from 'librechat-data-provider';
import { memoryCache, mockHTTP } from './testing.helper';
import { createAGUIVisibility } from './visibility';

const endpoint = aguiEndpointSchema.parse({
  id: 'compliance',
  name: 'Compliance',
  url: 'https://agents.example/run',
  discoveryUrl: 'https://agents.example/authorize',
  auth: { mode: 'user_token' },
});
const alice = { userId: 'alice', tenantId: 'company', role: 'USER' };
const bob = { ...alice, userId: 'bob' };
const token = async () => ({ value: 'user-token', expiresAt: Date.now() + 60_000 });

describe('AG-UI visibility', () => {
  it('shares api_key agents by default and enforces optional local roles', async () => {
    const { http, request } = mockHTTP(() => Response.json({ authorized: false }));
    const visibility = createAGUIVisibility({
      http,
      cache: memoryCache(),
      authenticate: jest.fn(async () => token()),
    });
    const shared = { ...endpoint, auth: { mode: 'api_key' as const, apiKey: '${KEY}' } };
    await expect(visibility.list([shared], alice, token)).resolves.toHaveLength(1);
    await expect(visibility.list([shared], bob, token)).resolves.toHaveLength(1);
    await expect(
      visibility.list([{ ...shared, visibility: { roles: ['ADMIN'] } }], alice, token),
    ).resolves.toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });
  it('isolates two users and caches both allow and deny', async () => {
    const { http, request } = mockHTTP(() => Response.json({ authorized: true }));
    request.mockImplementationOnce(async () => Response.json({ authorized: false }));
    const visibility = createAGUIVisibility({
      http,
      cache: memoryCache(),
      authenticate: async () => token(),
    });
    await expect(visibility.list([endpoint], alice, token)).resolves.toEqual([]);
    await expect(visibility.list([endpoint], bob, token)).resolves.toHaveLength(1);
    await expect(visibility.list([endpoint], alice, token)).resolves.toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('hides on invalid response, failure and exchange error with no fallback', async () => {
    const { http, request } = mockHTTP(() => Response.json({ models: ['all'] }));
    const visibility = createAGUIVisibility({
      http,
      cache: memoryCache(),
      authenticate: async () => token(),
    });
    await expect(visibility.list([endpoint], alice, token)).resolves.toEqual([]);
    request.mockImplementation(async () => Response.json({}, { status: 500 }));
    await expect(visibility.list([endpoint], alice, token)).resolves.toEqual([]);
    const denied = createAGUIVisibility({
      http,
      cache: memoryCache(),
      authenticate: async () => {
        throw new Error('secret');
      },
    });
    await expect(denied.list([endpoint], bob, token)).resolves.toEqual([]);
  });
  it('fresh authorization observes revocation and clears cached access', async () => {
    const { http, request } = mockHTTP(() => Response.json({ authorized: true }));
    const visibility = createAGUIVisibility({
      http,
      cache: memoryCache(),
      authenticate: async () => token(),
    });
    expect(await visibility.canAccess(endpoint, alice, token)).toBe(true);
    request.mockImplementation(async () => Response.json({}, { status: 403 }));
    expect(await visibility.canAccess(endpoint, alice, token, true)).toBe(false);
    expect(await visibility.canAccess(endpoint, alice, token)).toBe(false);
  });
});
