const { adapt } = require('../../lib/vercel');
const { chatMessage } = require('../../lib/handlers');
module.exports = adapt(chatMessage);
