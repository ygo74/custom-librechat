const {
  createAGUIService,
  createAGUIHTTP,
  createAGUIUserTokenProvider,
  GenerationJobManager,
  standardCache,
} = require('@librechat/api');
const { getAppConfig } = require('./Config/app');
const { createOpenIDSessionTokenProvider } = require('./OpenIDSessionRefresh');
const storage = require('~/models');

module.exports = createAGUIService({
  http: createAGUIHTTP(),
  env: process.env,
  tokenCache: standardCache('AGUI_EXCHANGED_TOKENS'),
  visibilityCache: standardCache('AGUI_VISIBILITY'),
  getDeploymentEndpoints: async (req) =>
    (await getAppConfig({ baseOnly: true, tenantId: req.user?.tenantId })).endpoints?.agui,
  getUserToken: (req, res) =>
    createAGUIUserTokenProvider(
      createOpenIDSessionTokenProvider({
        req,
        res,
        user: req.user,
        tokenPreference: 'access_token',
      }),
    )(),
  jobs: GenerationJobManager,
  storage,
});
