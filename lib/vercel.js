'use strict';
// Adapts a shared handler to a Vercel serverless function signature.
function adapt(handler) {
  return async (req, res) => {
    try {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
      const { status, json } = await handler({ method: req.method, params: req.query || {}, body: body || {}, headers: req.headers });
      res.status(status).json(json);
    } catch (e) {
      console.error('handler_error', e && e.message);
      res.status(500).json({ error: 'internal error' });
    }
  };
}
module.exports = { adapt };
