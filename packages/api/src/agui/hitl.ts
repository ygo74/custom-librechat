import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Agents, AGUIEndpoint } from 'librechat-data-provider';
import type { AGUIMapper } from './mapping';
import type { AGUIPart } from './mapping';
import type { AGUIInterrupt } from './protocol';
import { aguiFingerprint } from './auth';
import { AGUIError } from './http';

export interface AGUIMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content?: string;
  toolCalls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  toolCallId?: string;
}
export interface AGUIContinuation {
  version: 1;
  endpointId: string;
  fingerprint: string;
  messages: AGUIMessage[];
  interrupts: AGUIInterrupt[];
  parts: AGUIPart[];
  attachments: Record<string, unknown>[];
}

export function createAGUIPending(
  endpoint: AGUIEndpoint,
  mapper: AGUIMapper,
  messages: AGUIMessage[],
  now: number = Date.now(),
): Agents.PendingAction {
  if (!mapper.interrupts.length) throw new AGUIError('AGUI_INVALID_INTERRUPT');
  const action_requests = mapper.interrupts.map((interrupt) => {
    const tool = mapper.tools.get(interrupt.toolCallId);
    if (!tool) throw new AGUIError('AGUI_INVALID_INTERRUPT');
    return {
      name: tool.name,
      arguments: mapper.toolArguments(tool.id),
      tool_call_id: tool.id,
      description: interrupt.message,
    };
  });
  const continuation: AGUIContinuation = {
    version: 1,
    endpointId: endpoint.id,
    fingerprint: aguiFingerprint(endpoint),
    messages,
    interrupts: mapper.interrupts,
    parts: mapper.parts,
    attachments: mapper.attachments,
  };
  return {
    actionId: randomUUID(),
    streamId: mapper.threadId,
    conversationId: mapper.threadId,
    responseMessageId: mapper.messageId,
    runId: mapper.runId,
    threadId: mapper.threadId,
    createdAt: now,
    expiresAt: now + endpoint.approvalTimeoutMs,
    payload: {
      type: 'tool_approval',
      action_requests,
      review_configs: action_requests.map((request) => ({
        action_name: request.name,
        tool_call_id: request.tool_call_id,
        allowed_decisions: ['approve', 'reject', 'edit'],
      })),
    },
    resumeContext: { agui: continuation },
  };
}

const resolution = z
  .object({
    tool_call_id: z.string().min(1),
    decision: z.enum(['approve', 'reject', 'edit']),
    editedArguments: z.record(z.string(), z.unknown()).optional(),
    reason: z.string().max(16_000).optional(),
    scope: z.literal('once').optional(),
  })
  .strict();
export type AGUIResumeEntry =
  | { interruptId: string; status: 'cancelled' }
  | {
      interruptId: string;
      status: 'resolved';
      payload: { approved: boolean; editedArgs?: Record<string, unknown> };
    };
export function buildAGUIResume(interrupts: AGUIInterrupt[], raw: unknown): AGUIResumeEntry[] {
  const parsed = z.array(resolution).max(64).safeParse(raw);
  if (!parsed.success || parsed.data.length !== interrupts.length)
    throw new AGUIError('AGUI_INVALID_DECISIONS', 400);
  const decisions = new Map(parsed.data.map((decision) => [decision.tool_call_id, decision]));
  if (decisions.size !== parsed.data.length) throw new AGUIError('AGUI_INVALID_DECISIONS', 400);
  return interrupts.map((interrupt) => {
    const decision = decisions.get(interrupt.toolCallId);
    if (!decision || (decision.decision === 'edit' && !decision.editedArguments))
      throw new AGUIError('AGUI_INVALID_DECISIONS', 400);
    return decision.decision === 'reject'
      ? { interruptId: interrupt.id, status: 'cancelled' as const }
      : {
          interruptId: interrupt.id,
          status: 'resolved' as const,
          payload: {
            approved: true,
            ...(decision.decision === 'edit' ? { editedArgs: decision.editedArguments } : {}),
          },
        };
  });
}
