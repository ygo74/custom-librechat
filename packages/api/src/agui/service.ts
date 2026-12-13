import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  aguiEndpointsSchema,
  ContentTypes,
  EModelEndpoint,
  getEnabledEndpoints,
} from 'librechat-data-provider';
import type { AGUIEndpoint, TSpecsConfig } from 'librechat-data-provider';
import type { Response } from 'express';
import type { GenerationJobManagerClass } from '~/stream/GenerationJobManager';
import type { AGUICache, AGUIIdentity, AGUIToken } from './auth';
import type { AGUIContinuation, AGUIMessage } from './hitl';
import type { AGUIStoredMessage } from './history';
import type { ServerRequest } from '~/types';
import type { AGUIHTTP } from './http';
import { aguiInterruptSchema, readAGUIEvents } from './protocol';
import { aguiAssistantMessage, aguiHistory } from './history';
import { toClientPendingAction } from '~/agents/hitl/policy';
import { buildAGUIResume, createAGUIPending } from './hitl';
import { aguiFingerprint, createAGUIAuth } from './auth';
import { createAGUIVisibility } from './visibility';
import { AGUIMapper } from './mapping';
import { AGUIError } from './http';

export interface AGUIServiceDeps {
  http: AGUIHTTP;
  env: NodeJS.ProcessEnv;
  tokenCache: AGUICache<AGUIToken>;
  visibilityCache: AGUICache<{ authorized: boolean; expiresAt: number }>;
  getDeploymentEndpoints: (req: ServerRequest) => Promise<unknown>;
  getUserToken: (req: ServerRequest, res?: Response) => Promise<AGUIToken | null>;
  jobs: Pick<
    GenerationJobManagerClass,
    | 'createJob'
    | 'getJob'
    | 'getResumeState'
    | 'emitChunk'
    | 'emitDone'
    | 'emitError'
    | 'claimTerminalJob'
    | 'finishTerminalJob'
    | 'publishTerminalClaim'
    | 'failPausePersistence'
    | 'setContentParts'
    | 'approvals'
  >;
  storage: {
    getMessages: (scope: {
      conversationId: string;
      user: string;
    }) => Promise<AGUIStoredMessage[] | null>;
    saveMessage: (
      scope: { userId: string; isTemporary?: boolean },
      message: AGUIStoredMessage,
    ) => Promise<unknown>;
    saveConvo: (
      scope: { userId: string; isTemporary?: boolean },
      conversation: { conversationId: string; [key: string]: unknown },
    ) => Promise<unknown>;
    searchConversation: (
      conversationId: string,
      select?: string,
    ) => Promise<{ user: string; tenantId?: string; endpoint?: string; model?: string } | null>;
  };
}
const turn = z
  .object({
    endpoint: z.literal('agui'),
    model: z.string().min(1),
    conversationId: z.union([z.guid(), z.literal('new')]).optional(),
    messageId: z.guid().optional(),
    parentMessageId: z.guid().optional(),
    text: z.string().min(1).max(1_000_000),
    isTemporary: z.boolean().optional(),
  })
  .passthrough();
const resumeRequest = z
  .object({
    endpoint: z.literal('agui'),
    model: z.string().min(1),
    conversationId: z.guid(),
    actionId: z.string().min(1),
    generationCreatedAt: z.number().int().nonnegative().optional(),
    decisions: z.unknown(),
  })
  .passthrough();
const continuationSchema = z.object({
  version: z.literal(1),
  endpointId: z.string(),
  fingerprint: z.string(),
  messages: z.array(
    z.object({
      id: z.string(),
      role: z.enum(['user', 'assistant', 'tool']),
      content: z.string().optional(),
      toolCallId: z.string().optional(),
      toolCalls: z
        .array(
          z.object({
            id: z.string(),
            type: z.literal('function'),
            function: z.object({ name: z.string(), arguments: z.string() }),
          }),
        )
        .optional(),
    }),
  ),
  interrupts: z.array(aguiInterruptSchema).min(1),
  attachments: z.array(z.record(z.string(), z.unknown())).default([]),
  parts: z.array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal(ContentTypes.TEXT), text: z.string() }),
      z.object({
        type: z.literal(ContentTypes.TOOL_CALL),
        tool_call: z.object({
          id: z.string(),
          name: z.string(),
          args: z.string(),
          progress: z.number(),
          output: z.string().optional(),
        }),
      }),
    ]),
  ),
});

export interface AGUIService {
  filterModelSpecs: (req: ServerRequest, specs?: TSpecsConfig) => Promise<TSpecsConfig | undefined>;
  catalog: (req: ServerRequest) => Promise<Array<{ id: string; name: string }>>;
  start: (req: ServerRequest, res: Response) => Promise<void>;
  resume: (req: ServerRequest, res: Response) => Promise<void>;
}
export function createAGUIService(deps: AGUIServiceDeps): AGUIService {
  const authenticate = createAGUIAuth({ http: deps.http, env: deps.env, cache: deps.tokenCache });
  const visibility = createAGUIVisibility({
    http: deps.http,
    authenticate,
    cache: deps.visibilityCache,
  });
  const identityOf = (req: ServerRequest): AGUIIdentity => {
    if (!req.user?.id) throw new AGUIError('AGUI_AUTH_REQUIRED', 401);
    return { userId: req.user.id, tenantId: req.user.tenantId, role: req.user.role ?? '' };
  };
  const endpointsOf = async (req: ServerRequest) => {
    if (!getEnabledEndpoints().includes(EModelEndpoint.agui)) return [];
    const parsed = aguiEndpointsSchema.safeParse((await deps.getDeploymentEndpoints(req)) ?? []);
    if (!parsed.success) throw new AGUIError('AGUI_INVALID_CONFIG', 503);
    return parsed.data;
  };
  const catalog = async (req: ServerRequest) => {
    const identity = identityOf(req);
    const endpoints = await visibility.list(await endpointsOf(req), identity, () =>
      deps.getUserToken(req),
    );
    return endpoints.map(({ id, name }) => ({ id, name }));
  };
  const authorize = async (
    req: ServerRequest,
    id: string,
    res: Response,
  ): Promise<AGUIEndpoint> => {
    const endpoint = (await endpointsOf(req)).find((value) => value.id === id);
    if (!endpoint) throw new AGUIError('AGUI_ENDPOINT_NOT_FOUND', 404);
    if (
      !(await visibility.canAccess(
        endpoint,
        identityOf(req),
        () => deps.getUserToken(req, res),
        true,
      ))
    )
      throw new AGUIError('AGUI_ACCESS_DENIED', 403);
    return endpoint;
  };
  const rejectUserConfig = (body: unknown) => {
    if (
      body &&
      typeof body === 'object' &&
      ['url', 'auth', 'agui', 'agent_id', 'baseURL'].some(
        (key) => key in body && Reflect.get(body, key) != null,
      )
    )
      throw new AGUIError('AGUI_USER_CONFIG_FORBIDDEN', 400);
  };
  const sendError = (res: Response, error: unknown) => {
    const safe = error instanceof AGUIError ? error : new AGUIError('AGUI_REQUEST_FAILED', 500);
    return res.status(safe.status).json({ code: safe.code, generationProtocolVersion: 1 });
  };
  const persistMessage = async (
    scope: { userId: string; isTemporary?: boolean },
    message: AGUIStoredMessage,
  ) => {
    const saved = await deps.storage.saveMessage(scope, message);
    if (
      !saved ||
      typeof saved !== 'object' ||
      !('messageId' in saved) ||
      saved.messageId !== message.messageId
    )
      throw new AGUIError('AGUI_PERSISTENCE_FAILED', 500);
  };
  const persistConvo = async (
    scope: { userId: string; isTemporary?: boolean },
    conversation: { conversationId: string; [key: string]: unknown },
  ) => {
    const saved = await deps.storage.saveConvo(scope, conversation);
    if (
      !saved ||
      typeof saved !== 'object' ||
      !('conversationId' in saved) ||
      saved.conversationId !== conversation.conversationId
    )
      throw new AGUIError('AGUI_PERSISTENCE_FAILED', 500);
  };

  async function run(
    req: ServerRequest,
    endpoint: AGUIEndpoint,
    conversationId: string,
    response: AGUIStoredMessage,
    messages: AGUIMessage[],
    createdAt: number,
    continuation?: AGUIContinuation,
    decisions?: ReturnType<typeof buildAGUIResume>,
  ) {
    const scope = {
      userId: identityOf(req).userId,
      isTemporary: req.body && 'isTemporary' in req.body ? req.body.isTemporary === true : false,
    };
    const runId = randomUUID();
    const mapper = new AGUIMapper(
      conversationId,
      runId,
      response.messageId,
      (event) =>
        deps.jobs.emitChunk(conversationId, event, { expectedCreatedAt: createdAt, durable: true }),
      endpoint.uiResources,
      continuation?.parts,
    );
    try {
      const job = await deps.jobs.getJob(conversationId);
      if (!job || job.createdAt !== createdAt || job.status !== 'running')
        throw new AGUIError('AGUI_GENERATION_REPLACED', 409);
      const token = await authenticate(endpoint, identityOf(req), () => deps.getUserToken(req));
      await deps.http(
        endpoint.url,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token.value}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          signal: AbortSignal.any([
            job.abortController.signal,
            AbortSignal.timeout(endpoint.timeoutMs),
          ]),
          body: JSON.stringify({
            threadId: conversationId,
            runId,
            messages,
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
            ...(continuation
              ? { availableInterrupts: continuation.interrupts, resume: decisions }
              : {}),
          }),
        },
        endpoint,
        async (upstream) => {
          for await (const event of readAGUIEvents(
            upstream,
            endpoint.maxEventBytes,
            endpoint.maxRunBytes,
          )) {
            await mapper.apply(event);
            deps.jobs.setContentParts(conversationId, mapper.parts, createdAt);
            if (event.type === 'RUN_FINISHED') break;
          }
          mapper.finish();
        },
      );
      response.content = mapper.parts;
      response.text = mapper.parts
        .filter((part) => part.type === ContentTypes.TEXT)
        .map((part) => part.text)
        .join('');
      response.attachments = [...(continuation?.attachments ?? []), ...mapper.attachments];
      for (const attachment of mapper.attachments)
        await deps.jobs.emitChunk(
          conversationId,
          { event: 'attachment', data: attachment },
          { durable: true, expectedCreatedAt: createdAt },
        );
      if (mapper.interrupts.length) {
        response.unfinished = true;
        const pending = createAGUIPending(endpoint, mapper, [
          ...messages.filter((message) => message.id !== response.messageId),
          aguiAssistantMessage(response.messageId, mapper.parts),
        ]);
        pending.resumeContext!.agui = {
          ...(pending.resumeContext!.agui as AGUIContinuation),
          attachments: response.attachments,
        };
        if (
          !(await deps.jobs.approvals.pause(conversationId, pending, {
            expectedCreatedAt: createdAt,
            persistencePending: true,
          }))
        )
          return;
        try {
          if (
            !(await deps.jobs.approvals.ownsPausePersistence(
              conversationId,
              pending.actionId,
              createdAt,
            ))
          )
            return;
          await persistMessage(scope, response);
        } catch {
          await deps.jobs.failPausePersistence(
            conversationId,
            pending.actionId,
            'AGUI_PERSISTENCE_FAILED',
            createdAt,
          );
          return;
        }
        await deps.jobs.approvals.finishPausePersistence(
          conversationId,
          pending.actionId,
          createdAt,
        );
        await deps.jobs.emitChunk(
          conversationId,
          { event: 'on_pending_action', data: { ...toClientPendingAction(pending) } },
          { durable: true, expectedCreatedAt: createdAt },
        );
        return;
      }
      response.unfinished = false;
      const claim = await deps.jobs.claimTerminalJob(
        conversationId,
        'complete',
        undefined,
        createdAt,
        { persistencePending: true },
      );
      if (!claim) return;
      try {
        await persistMessage(scope, response);
        await persistConvo(scope, {
          conversationId,
          endpoint: 'agui',
          model: endpoint.id,
          title: endpoint.name,
        });
        await deps.jobs.publishTerminalClaim(claim, {
          final: true,
          conversation: { conversationId, endpoint: 'agui', model: endpoint.id },
          responseMessage: { ...response },
        });
      } catch {
        await deps.jobs.publishTerminalClaim(claim, null);
      } finally {
        await deps.jobs.finishTerminalJob(claim);
      }
    } catch (error) {
      const code = error instanceof AGUIError ? error.code : 'AGUI_RUN_FAILED';
      if (code === 'AGUI_ACCESS_DENIED') await visibility.invalidate(endpoint, identityOf(req));
      const claim = await deps.jobs.claimTerminalJob(conversationId, 'error', code, createdAt);
      if (!claim) return;
      try {
        await persistMessage(scope, {
          ...response,
          content: mapper.parts,
          unfinished: false,
          error: true,
        }).catch(() => undefined);
        await deps.jobs.emitError(conversationId, code, createdAt);
      } finally {
        await deps.jobs.finishTerminalJob(claim);
      }
    }
  }

  async function start(req: ServerRequest, res: Response) {
    try {
      rejectUserConfig(req.body);
      const parsed = turn.safeParse(req.body);
      if (!parsed.success) throw new AGUIError('AGUI_INVALID_REQUEST', 400);
      const body = parsed.data;
      if (
        ['files', 'attachments'].some((key) => Array.isArray(body[key]) && body[key].length > 0) ||
        body.isRegenerate === true
      )
        throw new AGUIError('AGUI_UNSUPPORTED_REQUEST', 400);
      const identity = identityOf(req);
      const endpoint = await authorize(req, body.model, res);
      const conversationId =
        !body.conversationId || body.conversationId === 'new' ? randomUUID() : body.conversationId;
      const existing = await deps.storage.searchConversation(conversationId, '-messages');
      if (
        existing &&
        (existing.user !== identity.userId ||
          existing.tenantId !== identity.tenantId ||
          existing.endpoint !== 'agui' ||
          existing.model !== endpoint.id)
      )
        throw new AGUIError('AGUI_ACCESS_DENIED', 403);
      const rows = await deps.storage.getMessages({ conversationId, user: identity.userId });
      if (!rows) throw new AGUIError('AGUI_HISTORY_UNAVAILABLE', 500);
      const messages = aguiHistory(rows, body.parentMessageId);
      const userMessage: AGUIStoredMessage = {
        messageId: body.messageId ?? randomUUID(),
        parentMessageId: body.parentMessageId,
        conversationId,
        text: body.text,
        sender: req.user?.name ?? 'User',
        isCreatedByUser: true,
        endpoint: 'agui',
        model: endpoint.id,
      };
      const response: AGUIStoredMessage = {
        messageId: randomUUID(),
        parentMessageId: userMessage.messageId,
        conversationId,
        sender: endpoint.name,
        isCreatedByUser: false,
        endpoint: 'agui',
        model: endpoint.id,
      };
      const job = await deps.jobs.createJob(conversationId, identity.userId, conversationId, {
        initialMetadata: {
          tenantId: identity.tenantId,
          endpoint: 'agui',
          model: endpoint.id,
          sender: endpoint.name,
          responseMessageId: response.messageId,
          userMessage,
          isTemporary: body.isTemporary,
          generationProtocolVersion: 1,
        },
        rejectActivePredecessor: true,
      });
      const scope = { userId: identity.userId, isTemporary: body.isTemporary };
      try {
        await persistMessage(scope, userMessage);
        await persistConvo(scope, {
          conversationId,
          endpoint: 'agui',
          model: endpoint.id,
          title: endpoint.name,
        });
        await deps.jobs.emitChunk(
          conversationId,
          { created: true, message: userMessage, streamId: conversationId },
          { durable: true, expectedCreatedAt: job.createdAt },
        );
      } catch (error) {
        const claim = await deps.jobs.claimTerminalJob(
          conversationId,
          'error',
          'AGUI_PERSISTENCE_FAILED',
          job.createdAt,
        );
        if (claim) await deps.jobs.finishTerminalJob(claim);
        throw error;
      }
      res.status(200).json({
        streamId: conversationId,
        conversationId,
        generationCreatedAt: job.createdAt,
        generationProtocolVersion: 1,
      });
      void run(
        req,
        endpoint,
        conversationId,
        response,
        [...messages, { id: userMessage.messageId, role: 'user', content: body.text }],
        job.createdAt,
      ).catch(() => undefined);
    } catch (error) {
      sendError(res, error);
    }
  }

  async function resume(req: ServerRequest, res: Response) {
    try {
      rejectUserConfig(req.body);
      const parsed = resumeRequest.safeParse(req.body);
      if (!parsed.success) throw new AGUIError('AGUI_INVALID_REQUEST', 400);
      const body = parsed.data;
      const identity = identityOf(req);
      const endpoint = await authorize(req, body.model, res);
      const job = await deps.jobs.getJob(body.conversationId);
      if (
        !job ||
        job.metadata.userId !== identity.userId ||
        job.metadata.tenantId !== identity.tenantId ||
        job.metadata.endpoint !== 'agui' ||
        job.metadata.model !== endpoint.id
      )
        throw new AGUIError('AGUI_ACCESS_DENIED', 403);
      if (body.generationCreatedAt != null && body.generationCreatedAt !== job.createdAt)
        throw new AGUIError('AGUI_GENERATION_REPLACED', 409);
      const pending = job.metadata.pendingAction;
      if (!pending || pending.actionId !== body.actionId || (pending.expiresAt ?? 0) <= Date.now())
        throw new AGUIError('AGUI_STALE_ACTION', 409);
      const stored = continuationSchema.safeParse(pending.resumeContext?.agui);
      if (
        !stored.success ||
        stored.data.endpointId !== endpoint.id ||
        stored.data.fingerprint !== aguiFingerprint(endpoint)
      )
        throw new AGUIError('AGUI_CONTINUATION_CHANGED', 409);
      const decisions = buildAGUIResume(stored.data.interrupts, body.decisions);
      for (const decision of decisions) {
        if (decision.status !== 'resolved' || !decision.payload.editedArgs) continue;
        const toolId = stored.data.interrupts.find(
          (interrupt) => interrupt.id === decision.interruptId,
        )?.toolCallId;
        const args = JSON.stringify(decision.payload.editedArgs);
        for (const part of stored.data.parts)
          if (part.type === ContentTypes.TOOL_CALL && part.tool_call.id === toolId)
            part.tool_call.args = args;
        for (const message of stored.data.messages)
          for (const call of message.toolCalls ?? [])
            if (call.id === toolId) call.function.arguments = args;
      }
      if (
        !(await deps.jobs.approvals.resolve(
          body.conversationId,
          pending.actionId,
          undefined,
          job.createdAt,
        ))
      )
        throw new AGUIError('AGUI_STALE_ACTION', 409);
      const response: AGUIStoredMessage = {
        messageId: pending.responseMessageId!,
        parentMessageId: job.metadata.userMessage?.messageId,
        conversationId: body.conversationId,
        sender: endpoint.name,
        isCreatedByUser: false,
        endpoint: 'agui',
        model: endpoint.id,
      };
      req.body = { ...req.body, isTemporary: job.metadata.isTemporary };
      res.status(200).json({
        status: 'resuming',
        streamId: body.conversationId,
        conversationId: body.conversationId,
        generationProtocolVersion: 1,
      });
      void run(
        req,
        endpoint,
        body.conversationId,
        response,
        stored.data.messages,
        job.createdAt,
        stored.data,
        decisions,
      ).catch(() => undefined);
    } catch (error) {
      sendError(res, error);
    }
  }
  const filterModelSpecs = async (
    req: ServerRequest,
    specs?: TSpecsConfig,
  ): Promise<TSpecsConfig | undefined> => {
    if (!specs?.list?.some((spec) => spec.preset.endpoint === 'agui')) return specs;
    const ids = new Set((req.user?.id ? await catalog(req) : []).map(({ id }) => id));
    return {
      ...specs,
      list: specs.list.filter(
        (spec) => spec.preset.endpoint !== 'agui' || ids.has(spec.preset.model ?? ''),
      ),
      addedEndpoints:
        ids.size > 0
          ? specs.addedEndpoints
          : specs.addedEndpoints?.filter((endpoint) => endpoint !== 'agui'),
    };
  };
  return { catalog, start, resume, filterModelSpecs };
}
