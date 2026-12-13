import { z } from 'zod';
import { AGUIError } from './http';

const id = z.string().min(1).max(256);
export interface AGUIInterrupt {
  id: string;
  toolCallId: string;
  reason?: string;
  message?: string;
  [key: string]: unknown;
}
export const aguiInterruptSchema: z.ZodType<AGUIInterrupt> = z
  .object({
    id,
    toolCallId: id,
    reason: z.string().optional(),
    message: z.string().max(16_000).optional(),
  })
  .passthrough();
export type AGUIEvent =
  | { type: 'RUN_STARTED'; threadId: string; runId: string }
  | {
      type: 'RUN_FINISHED';
      threadId: string;
      runId: string;
      outcome?: { type: 'success' } | { type: 'interrupt'; interrupts: AGUIInterrupt[] };
    }
  | { type: 'RUN_ERROR' }
  | { type: 'TEXT_MESSAGE_START'; messageId: string; role: 'assistant' }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: string }
  | { type: 'TOOL_CALL_START'; toolCallId: string; toolCallName: string; parentMessageId?: string }
  | { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string }
  | { type: 'TOOL_CALL_END'; toolCallId: string }
  | { type: 'TOOL_CALL_RESULT'; toolCallId: string; messageId: string; content: string }
  | { type: 'CUSTOM'; name: string; value?: unknown }
  | { type: 'STATE_SNAPSHOT' | 'STATE_DELTA' | 'MESSAGES_SNAPSHOT' }
  | { type: 'STEP_STARTED' | 'STEP_FINISHED'; stepName: string };
const event = <T extends string>(type: T) => ({ type: z.literal(type) });
export const aguiEventSchema: z.ZodType<AGUIEvent> = z.discriminatedUnion('type', [
  z.object({ ...event('RUN_STARTED'), threadId: id, runId: id }),
  z.object({
    ...event('RUN_FINISHED'),
    threadId: id,
    runId: id,
    outcome: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('success') }).passthrough(),
        z.object({
          type: z.literal('interrupt'),
          interrupts: z.array(aguiInterruptSchema).min(1).max(64),
        }),
      ])
      .optional(),
  }),
  z.object({ ...event('RUN_ERROR') }),
  z.object({ ...event('TEXT_MESSAGE_START'), messageId: id, role: z.literal('assistant') }),
  z.object({ ...event('TEXT_MESSAGE_CONTENT'), messageId: id, delta: z.string() }),
  z.object({ ...event('TEXT_MESSAGE_END'), messageId: id }),
  z.object({
    ...event('TOOL_CALL_START'),
    toolCallId: id,
    toolCallName: id,
    parentMessageId: id.optional(),
  }),
  z.object({ ...event('TOOL_CALL_ARGS'), toolCallId: id, delta: z.string() }),
  z.object({ ...event('TOOL_CALL_END'), toolCallId: id }),
  z.object({ ...event('TOOL_CALL_RESULT'), toolCallId: id, messageId: id, content: z.string() }),
  z.object({ ...event('CUSTOM'), name: id, value: z.unknown() }),
  z.object({ ...event('STATE_SNAPSHOT') }),
  z.object({ ...event('STATE_DELTA') }),
  z.object({ ...event('MESSAGES_SNAPSHOT') }),
  z.object({ ...event('STEP_STARTED'), stepName: id }),
  z.object({ ...event('STEP_FINISHED'), stepName: id }),
]);

/** SSE frames may span UTF-8 chunks and use any legal newline sequence. */
export async function* readAGUIEvents(
  response: Response,
  maxEventBytes: number,
  maxRunBytes: number,
): AsyncGenerator<AGUIEvent> {
  if (
    !response.ok ||
    !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream') ||
    !response.body
  ) {
    throw new AGUIError(
      response.status === 401 || response.status === 403
        ? 'AGUI_ACCESS_DENIED'
        : 'AGUI_INVALID_STREAM',
      response.status === 401 || response.status === 403 ? 403 : 502,
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let total = 0;
  const parse = (frame: string): AGUIEvent | undefined => {
    if (Buffer.byteLength(frame) > maxEventBytes) throw new AGUIError('AGUI_EVENT_TOO_LARGE');
    const data = frame
      .split(/\r\n|\r|\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) return;
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      throw new AGUIError('AGUI_INVALID_EVENT');
    }
    const result = aguiEventSchema.safeParse(value);
    if (!result.success) throw new AGUIError('AGUI_INVALID_EVENT');
    return result.data;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        pending += decoder.decode();
        break;
      }
      total += value.byteLength;
      if (total > maxRunBytes) throw new AGUIError('AGUI_RUN_TOO_LARGE');
      pending += decoder.decode(value, { stream: true });
      for (;;) {
        const boundary = /\r\n\r\n|\n\n|\r\r/.exec(pending);
        if (!boundary) break;
        const parsed = parse(pending.slice(0, boundary.index));
        pending = pending.slice(boundary.index + boundary[0].length);
        if (parsed) yield parsed;
      }
      if (Buffer.byteLength(pending) > maxEventBytes) throw new AGUIError('AGUI_EVENT_TOO_LARGE');
    }
    if (pending.trim()) throw new AGUIError('AGUI_TRUNCATED_FRAME');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
