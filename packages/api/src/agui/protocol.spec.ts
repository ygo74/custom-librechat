import { sseResponse } from './testing.helper';
import { readAGUIEvents } from './protocol';

async function collect(response: Response, max = 1024) {
  const events = [];
  for await (const event of readAGUIEvents(response, max, 8192)) events.push(event);
  return events;
}
describe('AG-UI SSE transport', () => {
  it('decodes fragmented UTF-8 and CRLF', async () => {
    const events = [
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'été 🌲' },
      { type: 'RUN_FINISHED', threadId: 't', runId: 'r' },
    ];
    await expect(collect(sseResponse(events, 1))).resolves.toEqual(events);
  });
  it('rejects oversized events, malformed JSON and truncated frames', async () => {
    await expect(
      collect(
        sseResponse([{ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'x'.repeat(2000) }]),
      ),
    ).rejects.toMatchObject({ code: 'AGUI_EVENT_TOO_LARGE' });
    await expect(
      collect(
        new Response('data: {invalid}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
      ),
    ).rejects.toMatchObject({ code: 'AGUI_INVALID_EVENT' });
    await expect(
      collect(new Response('data: {}', { headers: { 'Content-Type': 'text/event-stream' } })),
    ).rejects.toMatchObject({ code: 'AGUI_TRUNCATED_FRAME' });
  });
  it('redacts remote failures and rejects wrong MIME and denied access', async () => {
    await expect(collect(Response.json({ token: 'secret' }))).rejects.toMatchObject({
      code: 'AGUI_INVALID_STREAM',
    });
    await expect(collect(new Response('secret', { status: 403 }))).rejects.toMatchObject({
      code: 'AGUI_ACCESS_DENIED',
      status: 403,
    });
  });
});
