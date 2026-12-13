const express = require('express');
const {
  createMessageFilterPii,
  getPreinspectedPrivateText,
  reportLocatorTraversalFailure,
  validateChatMessageIds,
} = require('@librechat/api');
const {
  requireJwtAuth,
  requireTermsAcceptance,
  checkBan,
  configMiddleware,
  messageIpLimiter,
  messageUserLimiter,
  moderateText,
} = require('~/server/middleware');
const { getFiles } = require('~/models');
const { start, resume } = require('~/server/services/AGUI');

const router = express.Router();
router.use(requireJwtAuth, checkBan, configMiddleware, requireTermsAcceptance);
router.use(messageIpLimiter, messageUserLimiter, validateChatMessageIds);
router.use(
  createMessageFilterPii({
    onTraversalFailure: reportLocatorTraversalFailure,
    getConfig: (req) => req.config?.messageFilter?.pii,
    getFilters: (req) => req.config?.filters,
    getPreinspectedText: getPreinspectedPrivateText,
    getFiles,
  }),
);
router.use(moderateText);
router.post('/chat', start);
router.post('/chat/resume', resume);
module.exports = router;
