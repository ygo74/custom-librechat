const { createEndpointsConfigService } = require('@librechat/api');
const loadDefaultEndpointsConfig = require('./loadDefaultEConfig');
const { getAppConfig } = require('./app');
const { catalog: getAGUICatalog } = require('../AGUI');

const { getEndpointsConfig, checkCapability } = createEndpointsConfigService({
  getAppConfig,
  getAGUICatalog,
  loadDefaultEndpointsConfig,
});

module.exports = { getEndpointsConfig, checkCapability };
