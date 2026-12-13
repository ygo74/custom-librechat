import { z } from 'zod';

/** Deployment-only URLs: never expand environment or user placeholders. */
export const aguiUrlSchema = z
  .string()
  .url()
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'AG-UI requires a valid URL' });
      return;
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      /[{}]|%7[bBdD]/i.test(value) ||
      value.includes('$')
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'AG-UI requires a literal HTTP(S) URL without credentials or templates',
      });
    }
  });

const secret = z.string().regex(/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/);
const auth = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('user_token') }).strict(),
  z.object({ mode: z.literal('api_key'), apiKey: secret }).strict(),
  z
    .object({
      mode: z.literal('obo'),
      tokenUrl: aguiUrlSchema,
      clientId: z.string().min(1),
      clientSecret: secret,
      audience: z.string().min(1),
      scopes: z.array(z.string().min(1).regex(/^\S+$/)).min(1),
    })
    .strict(),
]);

export const aguiEndpointSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
    name: z.string().min(1).max(128),
    url: aguiUrlSchema,
    discoveryUrl: aguiUrlSchema.optional(),
    auth,
    allowedAddresses: z.array(z.string()).default([]),
    visibility: z
      .object({ roles: z.array(z.string().min(1)).min(1) })
      .strict()
      .optional(),
    timeoutMs: z.number().int().min(100).max(600_000).default(120_000),
    discoveryTimeoutMs: z.number().int().min(100).max(30_000).default(5_000),
    discoveryTtlMs: z.number().int().min(0).max(60_000).default(30_000),
    denialTtlMs: z.number().int().min(0).max(15_000).default(5_000),
    maxEventBytes: z.number().int().min(1024).max(4_194_304).default(1_048_576),
    maxRunBytes: z.number().int().min(1024).max(67_108_864).default(16_777_216),
    approvalTimeoutMs: z.number().int().min(1000).max(86_400_000).default(3_600_000),
    uiResources: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.auth.mode !== 'api_key' && !value.discoveryUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['discoveryUrl'],
        message: 'User-scoped AG-UI endpoints require discoveryUrl',
      });
    }
  });

export const aguiEndpointsSchema = z
  .array(aguiEndpointSchema)
  .max(64)
  .superRefine((values, ctx) => {
    const ids = new Set<string>();
    for (const [index, value] of values.entries()) {
      if (ids.has(value.id))
        ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Duplicate AG-UI id' });
      ids.add(value.id);
    }
  });

export type AGUIEndpoint = z.infer<typeof aguiEndpointSchema>;
