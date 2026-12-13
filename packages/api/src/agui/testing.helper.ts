import type { AGUIEndpoint } from 'librechat-data-provider';
import type { AGUICache } from './auth';
import type { AGUIHTTP } from './http';

export function mockHTTP(response: () => Response) {
  const request = jest.fn(
    async (_url: string, _init: RequestInit, _endpoint: AGUIEndpoint): Promise<Response> =>
      response(),
  );
  const http: AGUIHTTP = async (url, init, endpoint, consume) =>
    consume(await request(url, init, endpoint));
  return { http, request };
}

export function memoryCache<T>(): AGUICache<T> {
  const values = new Map<string, { value: T; expires: number }>();
  return {
    get: async (key) => {
      const stored = values.get(key);
      return stored && stored.expires > Date.now() ? structuredClone(stored.value) : undefined;
    },
    set: async (key, value, ttl) => {
      values.set(key, { value: structuredClone(value), expires: Date.now() + ttl });
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
}

export function responseHTTP(response: () => Response): AGUIHTTP {
  return async (_url, _init, _endpoint, consume) => consume(response());
}

export function sseResponse(events: unknown[], chunkSize = 7): Response {
  const bytes = new TextEncoder().encode(
    events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''),
  );
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let index = 0; index < bytes.length; index += chunkSize)
          controller.enqueue(bytes.slice(index, index + chunkSize));
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}
