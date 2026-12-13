import { isIP } from 'node:net';
import { Agent } from 'undici';
import { aguiUrlSchema } from 'librechat-data-provider';
import type { AGUIEndpoint } from 'librechat-data-provider';
import { createSSRFSafeUndiciConnect } from '~/auth/agent';
import { normalizeAllowedAddressesSet, isAddressInAllowedSet } from '~/auth/allowedAddresses';
import { isPrivateIP } from '~/auth/ip';

export class AGUIError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number = 502,
  ) {
    super(code);
    this.name = 'AGUIError';
  }
}

export type AGUIHTTP = <T>(
  url: string,
  init: RequestInit,
  endpoint: AGUIEndpoint,
  consume: (response: Response) => Promise<T>,
) => Promise<T>;

/** Keep DNS protection active through body consumption; never follow a redirect. */
export function createAGUIHTTP(
  fetchResponse: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): AGUIHTTP {
  return async (value, init, endpoint, consume) => {
    const parsed = aguiUrlSchema.safeParse(value);
    if (!parsed.success) throw new AGUIError('AGUI_INVALID_URL', 400);
    const url = new URL(parsed.data);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    // IP literals bypass Node's DNS lookup, so validate them before connecting.
    if (isIP(host) && isPrivateIP(host) && !isAddressInAllowedSet(host, normalizeAllowedAddressesSet(endpoint.allowedAddresses), port))
      throw new AGUIError('AGUI_UPSTREAM_FAILED');
    const dispatcher = new Agent({
      connect: createSSRFSafeUndiciConnect(
        endpoint.allowedAddresses,
        port,
      ),
    });
    const options: RequestInit & { dispatcher: Agent } = { ...init, redirect: 'error', dispatcher };
    try {
      const response = await fetchResponse(url, options);
      try {
        return await consume(response);
      } finally {
        await response.body?.cancel().catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof AGUIError) throw error;
      throw new AGUIError('AGUI_UPSTREAM_FAILED');
    } finally {
      await dispatcher.destroy();
    }
  };
}

export async function readAGUIJSON(
  response: Response,
  maxBytes: number = 65_536,
): Promise<unknown> {
  if (!response.body) throw new AGUIError('AGUI_INVALID_RESPONSE');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new AGUIError('AGUI_RESPONSE_TOO_LARGE');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
