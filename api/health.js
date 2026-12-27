const { adapt } = require('../lib/vercel');
const { health } = require('../lib/handlers');
module.exports = adapt(health);
