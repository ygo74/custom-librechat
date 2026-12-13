/* Local-only integration probe. Prints claims metadata, never credentials or tokens. */
const assert = require('node:assert/strict');
const { createAGUIAuth, createAGUIHTTP } = require('@librechat/api');
const { aguiEndpointSchema } = require('librechat-data-provider');

async function probe() {
  const tokenUrl = 'http://127.0.0.1:18180/realms/agui-test/protocol/openid-connect/token';
  const sourceResponse = await fetch(tokenUrl, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'librechat',
      client_secret: 'local-test-only',
      username: 'alice',
      password: 'alice-local-test-only',
      scope: 'agent:run',
    }),
  });
  assert.equal(sourceResponse.status, 200, 'Local user token acquisition failed');
  const source = await sourceResponse.json();
  const endpoint = aguiEndpointSchema.parse({
    id: 'agent-service',
    name: 'Local test',
    url: 'http://127.0.0.1:18180/run',
    discoveryUrl: 'http://127.0.0.1:18180/auth',
    allowedAddresses: ['127.0.0.1:18180'],
    auth: {
      mode: 'obo',
      tokenUrl,
      clientId: 'librechat',
      clientSecret: '${CLIENT_SECRET}',
      audience: 'agent-service',
      scopes: ['agent:run'],
    },
  });
  const values = new Map();
  const cache = {
    get: async (key) => values.get(key),
    set: async (key, value) => values.set(key, value),
    delete: async (key) => values.delete(key),
  };
  const http = createAGUIHTTP();
  const authenticate = createAGUIAuth({ http, env: { CLIENT_SECRET: 'local-test-only' }, cache });
  const getUserToken = async () => ({
    value: source.access_token,
    expiresAt: Date.now() + source.expires_in * 1000,
  });
  const token = await authenticate(endpoint, { userId: 'alice', role: 'USER' }, getUserToken);
  const claims = JSON.parse(Buffer.from(token.value.split('.')[1], 'base64url').toString());
  const original = JSON.parse(
    Buffer.from(source.access_token.split('.')[1], 'base64url').toString(),
  );
  assert.equal(typeof original.sub, 'string', 'Source token must contain a user subject');
  assert.equal(claims.sub, original.sub, 'Subject changed during exchange');
  assert.equal(claims.act?.sub, 'librechat', 'Actor claim missing');
  assert.ok([claims.aud].flat().includes('agent-service'), 'Requested audience missing');
  assert.ok(claims.scope.split(' ').includes('agent:run'), 'Requested scope missing');
  console.log(
    JSON.stringify({
      keycloak: '26.5.6',
      exchange: 'passed',
      subjectPreserved: true,
      audience: 'agent-service',
      scopes: claims.scope,
      actPresent: claims.act != null,
      authorizedParty: claims.azp,
      cachedEntries: values.size,
    }),
  );
}
probe().catch((error) => {
  console.error(
    JSON.stringify({
      status: 'failed',
      code:
        typeof error?.code === 'string' && /^AGUI_[A-Z_]+$/.test(error.code)
          ? error.code
          : 'LOCAL_PROBE_FAILED',
    }),
  );
  process.exitCode = 1;
});
