const { adapt } = require('../../lib/vercel');
const { evalCreate } = require('../../lib/handlers');
module.exports = adapt(evalCreate);
