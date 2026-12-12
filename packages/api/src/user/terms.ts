import { hasAcceptedTerms } from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { IUser } from '@librechat/data-schemas';
import type { TermsAcceptanceGateDependencies } from '~/middleware/terms';
import type { AppConfigUserLike } from '~/app/service';
import { resolveStrictAppConfig } from '~/app/service';

type TermsAccount = Pick<IUser, 'termsAccepted' | 'termsAcceptedAt' | 'termsAcceptedVersion'>;

type Dependencies = TermsAcceptanceGateDependencies & {
  getUserById: (id: string, fields: string) => Promise<TermsAccount | null>;
  acceptTerms: (id: string, version: string | null) => Promise<TermsAccount | null>;
};

/** Both endpoints resolve the same role/tenant policy as the server acceptance gate. */
export function createUserTermsHandlers(deps: Dependencies): {
  status: RequestHandler;
  accept: RequestHandler;
} {
  const status: RequestHandler = async (req, res, next) => {
    try {
      const owner = req.user as AppConfigUserLike & { id: string };
      const [user, config] = await Promise.all([
        deps.getUserById(owner.id, 'termsAccepted termsAcceptedAt termsAcceptedVersion'),
        resolveStrictAppConfig(deps.getAppConfig, owner),
      ]);
      if (user == null) {
        res.status(404).json({ message: 'User not found' });
        return;
      }
      const terms = config?.interfaceConfig?.termsOfService;
      res.json({
        termsAccepted: hasAcceptedTerms(user, terms),
        termsAcceptedAt: user.termsAcceptedAt ?? null,
        termsAcceptedVersion: user.termsAcceptedVersion ?? null,
        termsVersion: terms?.version ?? null,
      });
    } catch (error) {
      next(error);
    }
  };

  const accept: RequestHandler = async (req, res, next) => {
    try {
      const owner = req.user as AppConfigUserLike & { id: string };
      const config = await resolveStrictAppConfig(deps.getAppConfig, owner);
      const version = config?.interfaceConfig?.termsOfService?.version ?? null;
      // A tab opened before a policy change must not accept terms it has never displayed.
      if ((req.body?.termsVersion ?? null) !== version) {
        res.status(409).json({
          code: 'terms_version_changed',
          message: 'Terms have changed',
        });
        return;
      }
      const user = await deps.acceptTerms(owner.id, version);
      if (user == null) {
        res.status(404).json({ message: 'User not found' });
        return;
      }
      res.json({
        message: 'Terms accepted successfully',
        termsAcceptedAt: user.termsAcceptedAt,
        termsAcceptedVersion: user.termsAcceptedVersion ?? null,
      });
    } catch (error) {
      next(error);
    }
  };
  return { status, accept };
}
