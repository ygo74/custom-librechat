import { aguiEndpointSchema } from 'librechat-data-provider';
import { createAGUIHTTP } from './http';

const endpoint = aguiEndpointSchema.parse({
  id: 'shared',
  name: 'Shared',
  url: 'https://agents.example/run',
  auth: { mode: 'api_key', apiKey: '${KEY}' },
});
it('rejects unresolved URL templates before any network request', async () => {
  const fetchResponse = jest.fn<Promise<Response>, [URL, RequestInit]>();
  const http = createAGUIHTTP(fetchResponse);
  await expect(
    http(
      'https://example.com/{{LIBRECHAT_OPENID_ACCESS_TOKEN}}',
      {},
      endpoint,
      async () => undefined,
    ),
  ).rejects.toMatchObject({ code: 'AGUI_INVALID_URL' });
  expect(fetchResponse).not.toHaveBeenCalled();
});
it('blocks private destinations at connection time', async () => {
  const http = createAGUIHTTP();
  await expect(
    http(
      'http://127.0.0.1:18180/',
      { signal: AbortSignal.timeout(1000) },
      endpoint,
      async () => undefined,
    ),
  ).rejects.toMatchObject({ code: 'AGUI_UPSTREAM_FAILED' });
});
it('disables redirects and redacts transport exceptions', async () => {
  const fetchResponse = jest.fn<Promise<Response>, [URL, RequestInit]>(async () => {
    throw new Error('token-secret');
  });
  await expect(
    createAGUIHTTP(fetchResponse)(endpoint.url, {}, endpoint, async () => undefined),
  ).rejects.toMatchObject({ message: 'AGUI_UPSTREAM_FAILED' });
  expect(fetchResponse).toHaveBeenCalledWith(
    expect.any(URL),
    expect.objectContaining({ redirect: 'error' }),
  );
});
