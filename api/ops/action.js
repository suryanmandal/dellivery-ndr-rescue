const { adapt } = require('../../lib/vercel');
const { opsAction } = require('../../lib/handlers');
module.exports = adapt(opsAction);
