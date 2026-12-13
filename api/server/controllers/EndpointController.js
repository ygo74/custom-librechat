const { createEndpointsConfigHandler } = require('@librechat/api');
const { getAppConfig } = require('~/server/services/Config/app');
const loadDefaultEndpointsConfig = require('~/server/services/Config/loadDefaultEConfig');
const { catalog: getAGUICatalog } = require('~/server/services/AGUI');

module.exports = createEndpointsConfigHandler({
  getAppConfig,
  loadDefaultEndpointsConfig,
  getAGUICatalog,
});
