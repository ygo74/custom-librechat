import { postGenerationRequest } from '../protocol';
import { submitToolApproval } from '../mutations';

jest.mock('../protocol', () => ({
  postGenerationRequest: jest.fn(async () => ({ status: 'resuming' })),
}));
jest.mock('~/Providers/ChatTransportContext', () => ({ useChatTransport: jest.fn() }));

it.each(['agui', 'agents'])('sends %s approvals to the matching resume route', async (endpoint) => {
  await submitToolApproval({
    endpoint,
    model: 'compliance',
    conversationId: 'conversation',
    actionId: 'action',
    decisions: [{ tool_call_id: 'tool', decision: 'approve' }],
  });
  expect(postGenerationRequest).toHaveBeenCalledWith(
    expect.stringContaining(`/api/${endpoint}/chat/resume`),
    expect.objectContaining({ endpoint, actionId: 'action' }),
  );
});
