const { adapt } = require('../../../../lib/vercel');
const { evalMessage } = require('../../../../lib/handlers');
module.exports = adapt(evalMessage);
