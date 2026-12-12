import type { Request, Response } from 'express';
import type { AppConfig } from '@librechat/data-schemas';
import { createUserTermsHandlers } from './terms';

function setup(version?: string, accepted?: string | null) {
  const getAppConfig = jest.fn().mockResolvedValue({
    interfaceConfig: { termsOfService: { modalAcceptance: true, version } },
  } as AppConfig);
  const user = {
    termsAccepted: true,
    termsAcceptedAt: new Date(),
    termsAcceptedVersion: accepted,
  };
  const getUserById = jest.fn().mockResolvedValue(user);
  const acceptTerms = jest
    .fn()
    .mockResolvedValue({ ...user, termsAcceptedVersion: version ?? null });
  const handlers = createUserTermsHandlers({
    getAppConfig,
    getUserById,
    acceptTerms,
  });
  const req = {
    user: { id: 'user-1', role: 'USER', tenantId: 'tenant-1' },
    body: {},
  } as unknown as Request;
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as unknown as Response;
  const next = jest.fn();
  return { handlers, req, res, next, getAppConfig, acceptTerms };
}

describe('user terms policy', () => {
  it.each([
    [undefined, undefined, true],
    ['2026-12', '2026-12', true],
    ['2026-12', '2026-08', false],
    ['2026-12', null, false],
  ])(
    'reports effective acceptance for version %s and saved version %s',
    async (version, saved, accepted) => {
      const { handlers, req, res, next, getAppConfig } = setup(version, saved);
      await handlers.status(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ termsAccepted: accepted }));
      expect(getAppConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          tenantId: 'tenant-1',
          failClosed: true,
        }),
      );
    },
  );

  it('records only the version displayed by the client', async () => {
    const { handlers, req, res, next, acceptTerms } = setup('2026-12');
    req.body = { termsVersion: '2026-12' };
    await handlers.accept(req, res, next);
    expect(acceptTerms).toHaveBeenCalledWith('user-1', '2026-12');
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ termsAcceptedVersion: '2026-12' }),
    );
  });

  it.each(['2026-08', undefined])(
    'rejects an out-of-date client version %s without writing',
    async (version) => {
      const { handlers, req, res, next, acceptTerms } = setup('2026-12');
      req.body = { termsVersion: version };
      await handlers.accept(req, res, next);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(acceptTerms).not.toHaveBeenCalled();
    },
  );

  it('keeps unversioned clients compatible', async () => {
    const { handlers, req, res, next, acceptTerms } = setup();
    await handlers.accept(req, res, next);
    expect(acceptTerms).toHaveBeenCalledWith('user-1', null);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('fails closed when effective configuration cannot be resolved', async () => {
    const { handlers, req, res, next, getAppConfig, acceptTerms } = setup();
    const error = new Error('Configuration unavailable');
    getAppConfig.mockRejectedValue(error);
    await handlers.accept(req, res, next);
    expect(next).toHaveBeenCalledWith(error);
    expect(acceptTerms).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
});
