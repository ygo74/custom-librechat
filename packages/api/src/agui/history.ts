import { ContentTypes } from 'librechat-data-provider';
import type { AGUIMessage } from './hitl';
import type { AGUIPart } from './mapping';
import { AGUIError } from './http';

export interface AGUIStoredMessage {
  messageId: string;
  parentMessageId?: string;
  conversationId: string;
  text?: string;
  content?: unknown[];
  isCreatedByUser: boolean;
  sender: string;
  endpoint?: string;
  model?: string;
  unfinished?: boolean;
  error?: boolean;
  attachments?: Record<string, unknown>[];
}

export function aguiAssistantMessage(id: string, parts: AGUIPart[]): AGUIMessage {
  return {
    id,
    role: 'assistant',
    content: parts
      .filter((part) => part.type === ContentTypes.TEXT)
      .map((part) => part.text)
      .join(''),
    toolCalls: parts.flatMap((part) =>
      part.type === ContentTypes.TOOL_CALL
        ? [
            {
              id: part.tool_call.id,
              type: 'function' as const,
              function: { name: part.tool_call.name, arguments: part.tool_call.args },
            },
          ]
        : [],
    ),
  };
}

/** Follow the selected branch, never send sibling branches to the remote agent. */
export function aguiHistory(
  rows: AGUIStoredMessage[],
  parentId: string | undefined,
): AGUIMessage[] {
  const byId = new Map(rows.map((row) => [row.messageId, row]));
  const branch: AGUIStoredMessage[] = [];
  const seen = new Set<string>();
  let current = parentId;
  while (current && current !== '00000000-0000-0000-0000-000000000000') {
    const row = byId.get(current);
    if (!row || seen.has(current)) throw new AGUIError('AGUI_INVALID_HISTORY', 400);
    seen.add(current);
    branch.push(row);
    current = row.parentMessageId;
  }
  return branch.reverse().flatMap((row): AGUIMessage[] => {
    if (row.isCreatedByUser) return [{ id: row.messageId, role: 'user', content: row.text ?? '' }];
    const parts: AGUIPart[] = [];
    for (const raw of row.content ?? []) {
      if (!raw || typeof raw !== 'object') continue;
      if ('type' in raw && raw.type === 'text' && 'text' in raw && typeof raw.text === 'string')
        parts.push({ type: ContentTypes.TEXT, text: raw.text });
      if (
        !('type' in raw) ||
        raw.type !== 'tool_call' ||
        !('tool_call' in raw) ||
        !raw.tool_call ||
        typeof raw.tool_call !== 'object'
      )
        continue;
      const call = raw.tool_call;
      if (
        !('id' in call) ||
        typeof call.id !== 'string' ||
        !('name' in call) ||
        typeof call.name !== 'string' ||
        !('args' in call)
      )
        continue;
      parts.push({
        type: ContentTypes.TOOL_CALL,
        tool_call: {
          id: call.id,
          name: call.name,
          args: typeof call.args === 'string' ? call.args : JSON.stringify(call.args),
          progress: 1,
          output: 'output' in call && typeof call.output === 'string' ? call.output : undefined,
        },
      });
    }
    if (!parts.length) return [{ id: row.messageId, role: 'assistant', content: row.text ?? '' }];
    return [
      aguiAssistantMessage(row.messageId, parts),
      ...parts.flatMap((part): AGUIMessage[] =>
        part.type === ContentTypes.TOOL_CALL && part.tool_call.output != null
          ? [
              {
                id: `${row.messageId}_${part.tool_call.id}`,
                role: 'tool',
                toolCallId: part.tool_call.id,
                content: part.tool_call.output,
              },
            ]
          : [],
      ),
    ];
  });
}
