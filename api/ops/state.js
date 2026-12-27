const { adapt } = require('../../lib/vercel');
const { opsState } = require('../../lib/handlers');
module.exports = adapt(opsState);
