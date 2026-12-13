import { ContentTypes, StepTypes, Tools } from 'librechat-data-provider';
import type { AGUIEvent, AGUIInterrupt } from './protocol';
import type { StreamEvent } from '~/types/events';
import { AGUIError } from './http';

interface ToolState {
  index: number;
  id: string;
  name: string;
  args: string;
  ended: boolean;
  settled: boolean;
}
export type AGUIPart =
  | { type: ContentTypes.TEXT; text: string }
  | {
      type: ContentTypes.TOOL_CALL;
      tool_call: { id: string; name: string; args: string; progress: number; output?: string };
    };
const resourceSchemaKeys = ['resourceId', 'uri', 'mimeType', 'text', 'toolCallId'] as const;

export class AGUIMapper {
  readonly parts: AGUIPart[];
  readonly attachments: Record<string, unknown>[] = [];
  readonly tools: Map<string, ToolState> = new Map<string, ToolState>();
  private readonly texts = new Map<string, { index: number; closed: boolean }>();
  private started = false;
  private terminal = false;
  interrupts: AGUIInterrupt[] = [];

  constructor(
    readonly threadId: string,
    readonly runId: string,
    readonly messageId: string,
    private readonly emit: (event: StreamEvent) => Promise<void>,
    private readonly uiResources: boolean,
    initialParts: AGUIPart[] = [],
  ) {
    this.parts = structuredClone(initialParts);
    this.parts.forEach((part, index) => {
      if (part.type !== ContentTypes.TOOL_CALL || !part.tool_call?.id) return;
      const call = part.tool_call;
      this.tools.set(call.id!, {
        index,
        id: call.id!,
        name: call.name,
        args: typeof call.args === 'string' ? call.args : JSON.stringify(call.args ?? {}),
        ended: true,
        settled: call.output != null,
      });
    });
  }

  private stepId(index: number) {
    return `agui_${this.messageId}_${index}`;
  }

  private async open(index: number, tool?: ToolState) {
    await this.emit({
      event: 'on_run_step',
      data: {
        id: this.stepId(index),
        runId: this.messageId,
        index,
        type: tool ? StepTypes.TOOL_CALLS : StepTypes.MESSAGE_CREATION,
        stepDetails: tool
          ? {
              type: StepTypes.TOOL_CALLS,
              tool_calls: [{ type: 'tool_call', id: tool.id, name: tool.name, args: '' }],
            }
          : {
              type: StepTypes.MESSAGE_CREATION,
              message_creation: { message_id: this.messageId, content_type: 'text' },
            },
      },
    });
  }

  private async close(index: number) {
    await this.emit({
      event: 'on_run_step_closed',
      data: { id: this.stepId(index), index, status: 'completed' },
    });
  }

  async apply(event: AGUIEvent): Promise<void> {
    if (this.terminal) throw new AGUIError('AGUI_EVENT_AFTER_TERMINAL');
    if (event.type === 'RUN_STARTED') {
      if (this.started || event.threadId !== this.threadId || event.runId !== this.runId)
        throw new AGUIError('AGUI_RUN_ID_MISMATCH');
      this.started = true;
      return;
    }
    if (!this.started) throw new AGUIError('AGUI_RUN_NOT_STARTED');
    switch (event.type) {
      case 'RUN_ERROR':
        throw new AGUIError('AGUI_RUN_FAILED');
      case 'RUN_FINISHED': {
        if (event.threadId !== this.threadId || event.runId !== this.runId)
          throw new AGUIError('AGUI_RUN_ID_MISMATCH');
        if ([...this.texts.values()].some((text) => !text.closed))
          throw new AGUIError('AGUI_UNCLOSED_TEXT');
        this.interrupts = event.outcome?.type === 'interrupt' ? event.outcome.interrupts : [];
        const ids = new Set<string>();
        const calls = new Set<string>();
        for (const interrupt of this.interrupts) {
          const tool = this.tools.get(interrupt.toolCallId);
          if (
            ids.has(interrupt.id) ||
            calls.has(interrupt.toolCallId) ||
            !tool ||
            !tool.ended ||
            tool.settled
          )
            throw new AGUIError('AGUI_INVALID_INTERRUPT');
          this.toolArguments(tool.id);
          ids.add(interrupt.id);
          calls.add(interrupt.toolCallId);
        }
        if ([...this.tools.values()].some((tool) => !tool.settled && !calls.has(tool.id)))
          throw new AGUIError('AGUI_UNRESOLVED_TOOL');
        this.terminal = true;
        return;
      }
      case 'TEXT_MESSAGE_START': {
        if (this.texts.has(event.messageId)) throw new AGUIError('AGUI_DUPLICATE_MESSAGE');
        const index = this.parts.length;
        this.parts.push({ type: ContentTypes.TEXT, text: '' });
        this.texts.set(event.messageId, { index, closed: false });
        await this.open(index);
        return;
      }
      case 'TEXT_MESSAGE_CONTENT': {
        const state = this.texts.get(event.messageId);
        if (!state || state.closed) throw new AGUIError('AGUI_INVALID_TEXT_DELTA');
        const part = this.parts[state.index];
        if (part.type !== ContentTypes.TEXT) throw new AGUIError('AGUI_INVALID_TEXT_DELTA');
        part.text += event.delta;
        await this.emit({
          event: 'on_message_delta',
          data: {
            id: this.stepId(state.index),
            delta: { content: [{ type: 'text', text: event.delta }] },
          },
        });
        return;
      }
      case 'TEXT_MESSAGE_END': {
        const state = this.texts.get(event.messageId);
        if (!state || state.closed) throw new AGUIError('AGUI_INVALID_TEXT_END');
        state.closed = true;
        await this.close(state.index);
        return;
      }
      case 'TOOL_CALL_START': {
        if (this.tools.has(event.toolCallId)) throw new AGUIError('AGUI_DUPLICATE_TOOL');
        const tool = {
          index: this.parts.length,
          id: event.toolCallId,
          name: event.toolCallName,
          args: '',
          ended: false,
          settled: false,
        };
        this.tools.set(tool.id, tool);
        this.parts.push({
          type: ContentTypes.TOOL_CALL,
          tool_call: { id: tool.id, name: tool.name, args: '', progress: 0 },
        });
        await this.open(tool.index, tool);
        return;
      }
      case 'TOOL_CALL_ARGS': {
        const tool = this.tools.get(event.toolCallId);
        if (!tool || tool.ended) throw new AGUIError('AGUI_INVALID_TOOL_ARGS');
        tool.args += event.delta;
        const part = this.parts[tool.index];
        if (part.type === ContentTypes.TOOL_CALL && part.tool_call) part.tool_call.args = tool.args;
        await this.emit({
          event: 'on_run_step_delta',
          data: {
            id: this.stepId(tool.index),
            delta: { type: StepTypes.TOOL_CALLS, tool_calls: [{ index: 0, args: event.delta }] },
          },
        });
        return;
      }
      case 'TOOL_CALL_END': {
        const tool = this.tools.get(event.toolCallId);
        if (!tool || tool.ended) throw new AGUIError('AGUI_INVALID_TOOL_END');
        tool.ended = true;
        return;
      }
      case 'TOOL_CALL_RESULT': {
        const tool = this.tools.get(event.toolCallId);
        if (!tool || !tool.ended || tool.settled) throw new AGUIError('AGUI_INVALID_TOOL_RESULT');
        tool.settled = true;
        const part = this.parts[tool.index];
        if (part.type === ContentTypes.TOOL_CALL && part.tool_call) {
          part.tool_call.output = event.content;
          part.tool_call.progress = 1;
        }
        await this.emit({
          event: 'on_run_step_completed',
          data: {
            result: {
              id: this.stepId(tool.index),
              index: tool.index,
              tool_call: {
                type: 'tool_call',
                id: tool.id,
                name: tool.name,
                args: tool.args,
                output: event.content,
              },
            },
          },
        });
        await this.close(tool.index);
        return;
      }
      case 'CUSTOM': {
        if (!this.uiResources || event.name !== 'librechat.ui.resource.v1') return;
        if (!event.value || typeof event.value !== 'object' || Array.isArray(event.value))
          throw new AGUIError('AGUI_INVALID_UI_RESOURCE');
        const value = event.value;
        for (const key of resourceSchemaKeys)
          if (!(key in value) || typeof Reflect.get(value, key) !== 'string')
            throw new AGUIError('AGUI_INVALID_UI_RESOURCE');
        if (
          !('uri' in value) ||
          typeof value.uri !== 'string' ||
          !value.uri.startsWith('ui://') ||
          !('mimeType' in value) ||
          value.mimeType !== 'text/html'
        )
          throw new AGUIError('AGUI_INVALID_UI_RESOURCE');
        if (
          !('toolCallId' in value) ||
          typeof value.toolCallId !== 'string' ||
          !this.tools.has(value.toolCallId)
        )
          throw new AGUIError('AGUI_INVALID_UI_RESOURCE');
        const resource = Object.fromEntries(
          resourceSchemaKeys.map((key) => [key, Reflect.get(value, key)]),
        );
        this.attachments.push({
          type: Tools.ui_resources,
          messageId: this.messageId,
          conversationId: this.threadId,
          toolCallId: value.toolCallId,
          [Tools.ui_resources]: [resource],
        });
        return;
      }
      default:
        return;
    }
  }

  toolArguments(id: string): Record<string, unknown> {
    const tool = this.tools.get(id);
    let args: unknown;
    try {
      args = JSON.parse(tool?.args || '{}');
    } catch {
      throw new AGUIError('AGUI_INVALID_TOOL_ARGS');
    }
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new AGUIError('AGUI_INVALID_TOOL_ARGS');
    return Object.fromEntries(Object.entries(args));
  }

  finish(): void {
    if (!this.terminal) throw new AGUIError('AGUI_MISSING_TERMINAL');
  }
}
