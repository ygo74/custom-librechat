import path from 'node:path';
import { readFileSync } from 'node:fs';
import { sseResponse } from './testing.helper';
import { aguiEventSchema } from './protocol';
import { readAGUIEvents } from './protocol';
import { AGUIMapper } from './mapping';

const load = (name: string): unknown[] =>
  readFileSync(path.resolve(__dirname, '../../../../docs/agui/fixtures', name), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
it('replays actual MAF core 1.27.0 / AG-UI SDK 1.8.2 approval and resume captures', async () => {
  const mapper = new AGUIMapper(
    'fixture-thread',
    'fixture-run-1',
    'message',
    async () => undefined,
    false,
  );
  for await (const event of readAGUIEvents(
    sseResponse(load('maf-python-pause.jsonl'), 1),
    1_048_576,
    16_777_216,
  ))
    await mapper.apply(event);
  mapper.finish();
  expect(mapper.interrupts).toHaveLength(1);
  expect(mapper.toolArguments('send-call')).toEqual({ to: 'alice' });
  const resumed = new AGUIMapper(
    'fixture-thread',
    'fixture-run-2',
    'message',
    async () => undefined,
    false,
    mapper.parts,
  );
  for (const event of load('maf-python-resume.jsonl'))
    await resumed.apply(aguiEventSchema.parse(event));
  resumed.finish();
  expect(resumed.parts).toContainEqual({ type: 'text', text: 'Email sent.' });
  expect(resumed.parts).toContainEqual({
    type: 'tool_call',
    tool_call: {
      id: 'send-call',
      name: 'send_email',
      args: '{"to":"alice"}',
      progress: 1,
      output: 'Sent to alice',
    },
  });
});
