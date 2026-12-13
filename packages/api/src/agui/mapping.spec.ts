import { aguiEndpointSchema } from 'librechat-data-provider';
import type { StreamEvent } from '~/types/events';
import { createAGUIPending, buildAGUIResume } from './hitl';
import { aguiEventSchema } from './protocol';
import { AGUIMapper } from './mapping';

const endpoint = aguiEndpointSchema.parse({
  id: 'shared',
  name: 'Shared',
  url: 'https://agents.example/run',
  auth: { mode: 'api_key', apiKey: '${KEY}' },
});
const start = { type: 'RUN_STARTED', threadId: 't', runId: 'r' };
const finish = { type: 'RUN_FINISHED', threadId: 't', runId: 'r' };
async function apply(mapper: AGUIMapper, events: unknown[]) {
  for (const event of events) await mapper.apply(aguiEventSchema.parse(event));
}
const tools = [
  { type: 'TOOL_CALL_START', toolCallId: 'call', toolCallName: 'send_email' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'call', delta: '{"to":"alice"}' },
  { type: 'TOOL_CALL_END', toolCallId: 'call' },
];
const interrupts = [{ id: 'approval', toolCallId: 'call', reason: 'tool_call' }];
describe('AG-UI mapping and HITL', () => {
  it('streams text and requires terminal lifecycle', async () => {
    const emit = jest.fn(async (_event: StreamEvent) => undefined);
    const mapper = new AGUIMapper('t', 'r', 'message', emit, false);
    await apply(mapper, [
      start,
      { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'Hello' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm' },
      finish,
    ]);
    mapper.finish();
    expect(mapper.parts).toEqual([{ type: 'text', text: 'Hello' }]);
    expect(emit.mock.calls.map(([event]) => event.event)).toEqual([
      'on_run_step',
      'on_message_delta',
      'on_run_step_closed',
    ]);
  });
  it('pauses with actual tool arguments, then resumes using a new run and result', async () => {
    const mapper = new AGUIMapper('t', 'r', 'message', async () => undefined, false);
    await apply(mapper, [
      start,
      ...tools,
      { ...finish, outcome: { type: 'interrupt', interrupts } },
    ]);
    mapper.finish();
    const pending = createAGUIPending(endpoint, mapper, []);
    expect(pending.payload).toMatchObject({ action_requests: [{ arguments: { to: 'alice' } }] });
    expect(buildAGUIResume(interrupts, [{ tool_call_id: 'call', decision: 'approve' }])).toEqual([
      { interruptId: 'approval', status: 'resolved', payload: { approved: true } },
    ]);
    const resumed = new AGUIMapper(
      't',
      'r2',
      'message',
      async () => undefined,
      false,
      mapper.parts,
    );
    await apply(resumed, [
      { ...start, runId: 'r2' },
      { type: 'TOOL_CALL_RESULT', toolCallId: 'call', messageId: 'result', content: 'sent' },
      { ...finish, runId: 'r2' },
    ]);
    resumed.finish();
    expect(resumed.parts[0]).toMatchObject({ tool_call: { output: 'sent', progress: 1 } });
  });
  it('maps reject and edit and rejects partial, duplicated and invalid decisions', () => {
    expect(
      buildAGUIResume(interrupts, [{ tool_call_id: 'call', decision: 'reject' }])[0].status,
    ).toBe('cancelled');
    expect(
      buildAGUIResume(interrupts, [
        { tool_call_id: 'call', decision: 'edit', editedArguments: { to: 'bob' } },
      ])[0],
    ).toMatchObject({ payload: { editedArgs: { to: 'bob' } } });
    for (const decisions of [
      [],
      [{ tool_call_id: 'unknown', decision: 'approve' }],
      [{ tool_call_id: 'call', decision: 'edit' }],
      [
        { tool_call_id: 'call', decision: 'approve' },
        { tool_call_id: 'call', decision: 'approve' },
      ],
    ])
      expect(() => buildAGUIResume(interrupts, decisions)).toThrow('AGUI_INVALID_DECISIONS');
  });
  it('rejects malformed lifecycle, unapproved unresolved tools and remote errors', async () => {
    const mapper = new AGUIMapper('t', 'r', 'message', async () => undefined, false);
    await apply(mapper, [start, ...tools]);
    await expect(apply(mapper, [finish])).rejects.toMatchObject({ code: 'AGUI_UNRESOLVED_TOOL' });
    expect(() => mapper.finish()).toThrow('AGUI_MISSING_TERMINAL');
    await expect(apply(mapper, [{ type: 'RUN_ERROR', message: 'Bearer secret' }])).rejects.toThrow(
      'AGUI_RUN_FAILED',
    );
  });
  it('binds ui resources to known tools and keeps rendering opt-in', async () => {
    const mapper = new AGUIMapper('t', 'r', 'message', async () => undefined, true);
    await apply(mapper, [
      start,
      ...tools,
      {
        type: 'CUSTOM',
        name: 'librechat.ui.resource.v1',
        value: {
          resourceId: 'widget',
          uri: 'ui://widget',
          mimeType: 'text/html',
          text: '<p>Widget</p>',
          toolCallId: 'call',
        },
      },
    ]);
    expect(mapper.attachments).toHaveLength(1);
    await expect(
      apply(mapper, [
        {
          type: 'CUSTOM',
          name: 'librechat.ui.resource.v1',
          value: {
            resourceId: 'widget',
            uri: 'https://evil',
            mimeType: 'text/html',
            text: '',
            toolCallId: 'call',
          },
        },
      ]),
    ).rejects.toThrow('AGUI_INVALID_UI_RESOURCE');
  });
});
