import type { Endpoint } from '~/common';
import { filterItems, filterModels, getDisplayValue, shouldRenderEndpointOption } from '../utils';

jest.mock('~/components/Chat/Menus/Endpoints/components/SpecIcon', () => () => null);
jest.mock('~/hooks/Endpoint/useProviderIcon', () => ({ resolveProviderIcon: jest.fn() }));
jest.mock('~/hooks/Endpoint/useEndpoints', () => ({ createEndpointIcon: jest.fn() }));
jest.mock('~/utils', () => ({ getSpecAgentAvatarURL: jest.fn() }));

const endpoint: Endpoint = {
  icon: null,
  value: 'agui',
  label: 'AG-UI',
  hasModels: true,
  models: [{ name: 'compliance', isGlobal: false }],
  agentNames: { compliance: 'Compliance Agent' },
};
it('hides an empty AG-UI endpoint and searches by the authorized agent name', () => {
  expect(shouldRenderEndpointOption({ value: 'agui', hasModels: false })).toBe(false);
  expect(filterItems([endpoint], 'compliance agent', undefined, undefined)).toEqual([endpoint]);
  expect(filterModels(endpoint, ['compliance'], 'compliance agent', undefined, undefined)).toEqual([
    'compliance',
  ]);
});
it('shows the agent label and discards a restored selection that is no longer authorized', () => {
  const display = (model: string) =>
    getDisplayValue({
      localize: (key) => key,
      mappedEndpoints: [endpoint],
      selectedValues: { endpoint: 'agui', model, modelSpec: '' },
      modelSpecs: [],
    });
  expect(display('compliance')).toBe('Compliance Agent');
  expect(display('revoked')).toBe('com_ui_select_model');
});
