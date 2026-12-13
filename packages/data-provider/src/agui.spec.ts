import { configSchema, DEPLOYMENT_ONLY_CONFIG_PATHS } from './config';
import { aguiEndpointsSchema, aguiEndpointSchema } from './agui';

const base = {
  id: 'shared',
  name: 'Shared',
  url: 'https://agents.example/run',
  auth: { mode: 'api_key', apiKey: '${AGENT_KEY}' },
};
describe('deployment AG-UI configuration', () => {
  it('accepts shared agents without a LibreChat agent or discovery', () => {
    expect(
      configSchema.parse({ version: '1.3.5', endpoints: { agui: [base] } }).endpoints?.agui?.[0].id,
    ).toBe('shared');
    expect(DEPLOYMENT_ONLY_CONFIG_PATHS['endpoints.agui']).toBe('operator');
  });
  it.each([
    'http://{{LIBRECHAT_USER_EMAIL}}/run',
    'https://agents.example/${TARGET}',
    'https://agents.example/%7B%7BLIBRECHAT_OPENID_ACCESS_TOKEN%7D%7D',
    'https://user:password@agents.example/run',
    'file:///etc/passwd',
    'not-a-url',
  ])('rejects unsafe URL %s', (url) => {
    expect(aguiEndpointSchema.safeParse({ ...base, url }).success).toBe(false);
  });
  it('rejects inline secrets, unknown fields, duplicate ids and missing discovery', () => {
    expect(
      aguiEndpointSchema.safeParse({ ...base, auth: { mode: 'api_key', apiKey: 'secret' } })
        .success,
    ).toBe(false);
    expect(aguiEndpointSchema.safeParse({ ...base, agentId: 'native-agent' }).success).toBe(false);
    expect(aguiEndpointsSchema.safeParse([base, base]).success).toBe(false);
    expect(aguiEndpointSchema.safeParse({ ...base, auth: { mode: 'user_token' } }).success).toBe(
      false,
    );
  });
});
