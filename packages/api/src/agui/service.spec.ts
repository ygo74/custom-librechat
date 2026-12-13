import express from 'express';
import request from 'supertest';
import { tenantStorage } from '@librechat/data-schemas';
import { aguiEndpointSchema, FileSources } from 'librechat-data-provider';
import type { TSpecsConfig } from 'librechat-data-provider';
import type { AGUIStoredMessage } from './history';
import type { ServerRequest } from '~/types';
import type { AGUIHTTP } from './http';
import { createEndpointsConfigService } from '~/endpoints/config/endpoints';
import { GenerationJobManagerClass } from '~/stream/GenerationJobManager';
import { memoryCache, sseResponse } from './testing.helper';
import { createAGUIService } from './service';

const endpoint = aguiEndpointSchema.parse({
  id: 'shared',
  name: 'Shared Agent',
  url: 'https://agents.example/run',
  auth: { mode: 'api_key', apiKey: '${KEY}' },
});
async function waitUntil(predicate: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('AG-UI test did not settle');
}

function harness(
  interrupt = false,
  options: { roles?: string[]; failPausedSave?: boolean; denyDiscovery?: boolean } = {},
) {
  const configured = {
    ...endpoint,
    ...(options.roles ? { visibility: { roles: options.roles } } : {}),
    ...(options.denyDiscovery
      ? { auth: { mode: 'user_token' as const }, discoveryUrl: 'https://agents.example/auth' }
      : {}),
  };
  const jobs = new GenerationJobManagerClass();
  const saved: AGUIStoredMessage[] = [];
  const upstreamInputs: Array<{
    threadId: string;
    runId: string;
    resume?: unknown[];
    messages: unknown[];
  }> = [];
  let role = 'USER';
  const http: AGUIHTTP = async (_url, init, _endpoint, consume) => {
    if (!init.body) return consume(Response.json({ authorized: false }));
    const body: { threadId: string; runId: string; resume?: unknown[]; messages: unknown[] } =
      JSON.parse(String(init.body));
    upstreamInputs.push(body);
    const started = { type: 'RUN_STARTED', threadId: body.threadId, runId: body.runId };
    const finished = { type: 'RUN_FINISHED', threadId: body.threadId, runId: body.runId };
    let events: unknown[] = [
      started,
      { type: 'TEXT_MESSAGE_START', messageId: 'answer', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'answer', delta: 'Hello' },
      { type: 'TEXT_MESSAGE_END', messageId: 'answer' },
      finished,
    ];
    if (body.resume) {
      events = [
        started,
        { type: 'TOOL_CALL_RESULT', messageId: 'result', toolCallId: 'call', content: 'executed' },
        finished,
      ];
    } else if (interrupt) {
      events = [
        started,
        { type: 'TOOL_CALL_START', toolCallId: 'call', toolCallName: 'send_email' },
        { type: 'TOOL_CALL_ARGS', toolCallId: 'call', delta: '{"to":"alice"}' },
        { type: 'TOOL_CALL_END', toolCallId: 'call' },
        {
          ...finished,
          outcome: { type: 'interrupt', interrupts: [{ id: 'approval', toolCallId: 'call' }] },
        },
      ];
    }
    return consume(sseResponse(events));
  };
  const service = createAGUIService({
    http,
    env: { KEY: 'server-secret' },
    jobs,
    tokenCache: memoryCache(),
    visibilityCache: memoryCache(),
    getDeploymentEndpoints: async () => [configured],
    getUserToken: async () => ({ value: 'user-token', expiresAt: Date.now() + 60_000 }),
    storage: {
      searchConversation: async () => null,
      getMessages: async () => [],
      saveMessage: async (_scope, message) => {
        if (options.failPausedSave && message.unfinished === true) return undefined;
        const index = saved.findIndex((row) => row.messageId === message.messageId);
        if (index < 0) saved.push(structuredClone(message));
        else saved[index] = structuredClone(message);
        return message;
      },
      saveConvo: async (_scope, conversation) => conversation,
    },
  });
  const endpoints = createEndpointsConfigService({
    getAppConfig: async () => ({
      config: {},
      fileStrategy: FileSources.local,
      imageOutputType: 'png',
    }),
    loadDefaultEndpointsConfig: async () => ({}),
    getAGUICatalog: service.catalog,
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: req.headers['x-user'] ?? 'alice', role, name: 'Alice', tenantId: 'company' },
    });
    tenantStorage.run({ tenantId: 'company' }, next);
  });
  app.post('/chat', (req, res) => service.start(req as ServerRequest, res));
  app.post('/resume', (req, res) => service.resume(req as ServerRequest, res));
  app.get('/endpoints', async (req, res) => {
    res.json(await endpoints.getEndpointsConfig(req as ServerRequest));
  });
  return {
    app,
    jobs,
    saved,
    upstreamInputs,
    service,
    setRole: (value: string) => {
      role = value;
    },
  };
}

describe('standalone AG-UI conversation', () => {
  it('removes AG-UI model specs before login and when locally forbidden', async () => {
    const h = harness(false, { roles: ['ADMIN'] });
    try {
      const specs = {
        list: [
          { name: 'hidden', preset: { endpoint: 'agui', model: 'shared' } },
          { name: 'standard', preset: { endpoint: 'openAI', model: 'gpt' } },
        ],
      } as TSpecsConfig;
      expect((await h.service.filterModelSpecs({} as ServerRequest, specs))?.list).toHaveLength(1);
      expect(
        (
          await h.service.filterModelSpecs(
            { user: { id: 'alice', role: 'USER' } } as ServerRequest,
            specs,
          )
        )?.list,
      ).toHaveLength(1);
    } finally {
      await h.jobs.destroy();
    }
  });
  it('starts a generation without agent_id and persists the streamed response', async () => {
    const h = harness();
    try {
      const catalog = await request(h.app).get('/endpoints').expect(200);
      expect(catalog.body.agui.modelLabels).toEqual({ shared: 'Shared Agent' });
      expect(JSON.stringify(catalog.body)).not.toContain('server-secret');
      const start = await request(h.app)
        .post('/chat')
        .send({ endpoint: 'agui', model: 'shared', text: 'Hello' })
        .expect(200);
      await waitUntil(() =>
        h.saved.some((message) => !message.isCreatedByUser && message.unfinished === false),
      );
      expect(h.saved.find((message) => !message.isCreatedByUser)?.text).toBe('Hello');
      expect(h.upstreamInputs).toHaveLength(1);
      expect(h.upstreamInputs[0].threadId).toBe(start.body.conversationId);
    } finally {
      await h.jobs.destroy();
    }
  });
  it('persists a pause, rejects a different user and resumes with a fresh remote request', async () => {
    const h = harness(true);
    try {
      const start = await request(h.app)
        .post('/chat')
        .send({ endpoint: 'agui', model: 'shared', text: 'Send email' })
        .expect(200);
      await waitUntil(
        async () => (await h.jobs.getJob(start.body.streamId))?.status === 'requires_action',
      );
      const job = await h.jobs.getJob(start.body.streamId);
      expect(job?.metadata).toMatchObject({
        userId: 'alice',
        tenantId: 'company',
        endpoint: 'agui',
        model: 'shared',
      });
      const pending = job?.metadata.pendingAction;
      expect(pending?.payload).toMatchObject({
        type: 'tool_approval',
        action_requests: [{ arguments: { to: 'alice' } }],
      });
      await waitUntil(() => h.saved.some((message) => message.unfinished === true));
      expect(h.upstreamInputs).toHaveLength(1);
      const body = {
        endpoint: 'agui',
        model: 'shared',
        conversationId: start.body.conversationId,
        actionId: pending?.actionId,
        generationCreatedAt: job?.createdAt,
        decisions: [{ tool_call_id: 'call', decision: 'approve' }],
      };
      await request(h.app).post('/resume').set('x-user', 'bob').send(body).expect(403);
      await request(h.app)
        .post('/resume')
        .send({ ...body, decisions: [] })
        .expect(400);
      await request(h.app).post('/resume').send(body).expect(200);
      await waitUntil(() =>
        h.saved.some((message) => !message.isCreatedByUser && message.unfinished === false),
      );
      expect(h.upstreamInputs).toHaveLength(2);
      expect(h.upstreamInputs[1].runId).not.toBe(h.upstreamInputs[0].runId);
      expect(h.upstreamInputs[1].threadId).toBe(h.upstreamInputs[0].threadId);
      expect(h.upstreamInputs[1].resume).toEqual([
        { interruptId: 'approval', status: 'resolved', payload: { approved: true } },
      ]);
      const repeated = await request(h.app).post('/resume').send(body);
      expect([403, 409]).toContain(repeated.status);
      expect(h.upstreamInputs).toHaveLength(2);
    } finally {
      await h.jobs.destroy();
    }
  });
  it('omits denied endpoints and refuses direct runs', async () => {
    for (const options of [{ roles: ['ADMIN'] }, { denyDiscovery: true }]) {
      const h = harness(false, options);
      try {
        const catalog = await request(h.app).get('/endpoints').expect(200);
        expect(catalog.body.agui).toBeUndefined();
        await request(h.app)
          .post('/chat')
          .send({ endpoint: 'agui', model: 'shared', text: 'Hello' })
          .expect(403);
        expect(h.upstreamInputs).toHaveLength(0);
      } finally {
        await h.jobs.destroy();
      }
    }
  });
  it('rechecks local roles on resume', async () => {
    const h = harness(true, { roles: ['USER'] });
    try {
      const start = await request(h.app)
        .post('/chat')
        .send({ endpoint: 'agui', model: 'shared', text: 'Send email' })
        .expect(200);
      await waitUntil(
        async () => (await h.jobs.getJob(start.body.streamId))?.status === 'requires_action',
      );
      const job = await h.jobs.getJob(start.body.streamId);
      h.setRole('ADMIN');
      await request(h.app)
        .post('/resume')
        .send({
          endpoint: 'agui',
          model: 'shared',
          conversationId: start.body.conversationId,
          actionId: job?.metadata.pendingAction?.actionId,
          decisions: [{ tool_call_id: 'call', decision: 'approve' }],
        })
        .expect(403);
      expect(h.upstreamInputs).toHaveLength(1);
    } finally {
      await h.jobs.destroy();
    }
  });
  it('never exposes a resumable action after failed pause persistence', async () => {
    const h = harness(true, { failPausedSave: true });
    try {
      const start = await request(h.app)
        .post('/chat')
        .send({ endpoint: 'agui', model: 'shared', text: 'Send email' })
        .expect(200);
      await waitUntil(async () => {
        const job = await h.jobs.getJob(start.body.streamId);
        return !job || job.status === 'error';
      });
      const job = await h.jobs.getJob(start.body.streamId);
      expect(job?.metadata.pendingAction).toBeUndefined();
      expect(h.upstreamInputs).toHaveLength(1);
    } finally {
      await h.jobs.destroy();
    }
  });
  it('rejects browser-supplied endpoint settings and native agent links', async () => {
    const h = harness();
    try {
      for (const extra of [
        { url: 'https://evil.example' },
        { auth: { mode: 'api_key' } },
        { agent_id: 'native' },
      ]) {
        await request(h.app)
          .post('/chat')
          .send({ endpoint: 'agui', model: 'shared', text: 'Hello', ...extra })
          .expect(400);
      }
      expect(h.upstreamInputs).toHaveLength(0);
    } finally {
      await h.jobs.destroy();
    }
  });
});
