import { aguiEndpointSchema } from 'librechat-data-provider';
import { memoryCache, mockHTTP, responseHTTP } from './testing.helper';
import { createAGUIAuth, createAGUIUserTokenProvider } from './auth';

const shared = aguiEndpointSchema.parse({
  id: 'shared',
  name: 'Shared',
  url: 'https://agents.example/run',
  auth: { mode: 'api_key', apiKey: '${AGENT_KEY}' },
});
const identity = { userId: 'alice', tenantId: 'company', role: 'USER' };
const jwt = (claims: Record<string, unknown>) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
const source = { value: jwt({ sub: 'alice' }), expiresAt: Date.now() + 120_000 };
const delegated = jwt({
  sub: 'alice',
  act: { sub: 'librechat' },
  aud: 'compliance',
  scope: 'agent:run',
  exp: Date.now() / 1000 + 60,
});
const obo = aguiEndpointSchema.parse({
  ...shared,
  discoveryUrl: 'https://agents.example/auth',
  auth: {
    mode: 'obo',
    tokenUrl: 'https://idp.example/token',
    clientId: 'librechat',
    clientSecret: '${CLIENT_SECRET}',
    audience: 'compliance',
    scopes: ['agent:run'],
  },
});

describe('AG-UI authentication', () => {
  it('uses server key and user access token exclusively', async () => {
    const { http, request } = mockHTTP(() => Response.json({}));
    const authenticate = createAGUIAuth({
      http,
      env: { AGENT_KEY: 'shared-key' },
      cache: memoryCache(),
    });
    const getToken = jest.fn(async () => source);
    await expect(authenticate(shared, identity, getToken)).resolves.toMatchObject({
      value: 'shared-key',
    });
    expect(getToken).not.toHaveBeenCalled();
    await expect(
      authenticate({ ...shared, auth: { mode: 'user_token' } }, identity, getToken),
    ).resolves.toEqual(source);
    expect(request).not.toHaveBeenCalled();
  });
  it('exchanges RFC 8693, coalesces and isolates exchanged tokens', async () => {
    const { http, request } = mockHTTP(() =>
      Response.json({ access_token: delegated, expires_in: 60, token_type: 'Bearer' }),
    );
    const authenticate = createAGUIAuth({
      http,
      env: { CLIENT_SECRET: 'client-secret' },
      cache: memoryCache(),
    });
    await Promise.all([
      authenticate(obo, identity, async () => source),
      authenticate(obo, identity, async () => source),
    ]);
    expect(request).toHaveBeenCalledTimes(1);
    const body = request.mock.calls[0][1].body;
    expect(body).toBeInstanceOf(URLSearchParams);
    expect(String(body)).toContain(
      'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange',
    );
    expect(String(body)).toContain('audience=compliance');
    await authenticate(obo, identity, async () => source);
    expect(request).toHaveBeenCalledTimes(1);
    await authenticate(obo, { ...identity, userId: 'bob' }, async () => source);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('fails closed on exchange failure without forwarding remote errors or falling back', async () => {
    const { http, request } = mockHTTP(() =>
      Response.json({ error: 'secret-token' }, { status: 401 }),
    );
    const authenticate = createAGUIAuth({
      http,
      env: { CLIENT_SECRET: 'secret' },
      cache: memoryCache(),
    });
    await expect(authenticate(obo, identity, async () => source)).rejects.toMatchObject({
      code: 'AGUI_TOKEN_EXCHANGE_FAILED',
    });
    expect(request).toHaveBeenCalledTimes(1);
    await expect(authenticate(obo, identity, async () => null)).rejects.toMatchObject({
      code: 'AGUI_USER_TOKEN_UNAVAILABLE',
    });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('refreshes delegated tokens before expiry and isolates a changed source token', async () => {
    let now = Date.now();
    const { http, request } = mockHTTP(() =>
      Response.json({
        access_token: jwt({
          sub: 'alice',
          act: { sub: 'librechat' },
          aud: 'compliance',
          scope: 'agent:run',
          exp: now / 1000 + 60,
        }),
        expires_in: 60,
        token_type: 'Bearer',
      }),
    );
    const authenticate = createAGUIAuth({
      http,
      env: { CLIENT_SECRET: 'secret' },
      cache: memoryCache(),
      now: () => now,
    });
    await authenticate(obo, identity, async () => source);
    await authenticate(obo, identity, async () => source);
    expect(request).toHaveBeenCalledTimes(1);
    now += 56_000;
    await authenticate(obo, identity, async () => source);
    expect(request).toHaveBeenCalledTimes(2);
    await authenticate(obo, identity, async () => ({
      ...source,
      value: jwt({ sub: 'alice', renewed: true }),
    }));
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('rejects missing/expired tokens and invalid exchange expiry', async () => {
    const authenticate = createAGUIAuth({
      http: responseHTTP(() => Response.json({ access_token: 'a', token_type: 'bearer' })),
      env: { CLIENT_SECRET: 'secret' },
      cache: memoryCache(),
    });
    await expect(authenticate(obo, identity, async () => source)).rejects.toMatchObject({
      code: 'AGUI_TOKEN_EXCHANGE_FAILED',
    });
    await expect(
      authenticate(obo, identity, async () => ({ ...source, expiresAt: 0 })),
    ).rejects.toMatchObject({ code: 'AGUI_USER_TOKEN_UNAVAILABLE' });
  });
  it('rejects missing actor, altered subject, audience and scopes', async () => {
    for (const changes of [
      { act: undefined },
      { sub: 'bob' },
      { aud: 'wrong' },
      { scope: 'other' },
    ]) {
      const authenticate = createAGUIAuth({
        http: responseHTTP(() =>
          Response.json({
            access_token: jwt({
              sub: 'alice',
              act: { sub: 'librechat' },
              aud: 'compliance',
              scope: 'agent:run',
              exp: Date.now() / 1000 + 60,
              ...changes,
            }),
            token_type: 'Bearer',
            expires_in: 60,
          }),
        ),
        env: { CLIENT_SECRET: 'secret' },
        cache: memoryCache(),
      });
      await expect(authenticate(obo, identity, async () => source)).rejects.toMatchObject({
        code: 'AGUI_TOKEN_CLAIMS_INVALID',
      });
    }
  });
  it('bounds user token lifetime using the established session', async () => {
    const provider = createAGUIUserTokenProvider(async () => ({
      access_token: 'opaque',
      expires_at: Date.now() / 1000 + 60,
    }));
    await expect(provider()).resolves.toMatchObject({ value: 'opaque' });
    await expect(
      createAGUIUserTokenProvider(async () => ({ access_token: 'opaque' }))(),
    ).resolves.toBeNull();
  });
});
