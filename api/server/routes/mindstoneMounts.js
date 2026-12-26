/**
 * The MindStone mounts whose order matters (console #267). The Admin pages' router at /api/mindstone checks
 * the Admin role on every path under it, so a User's own agents at /api/mindstone/agents are mounted first:
 * mounted after it, a User would never reach them. api/server/index.js and the specs both mount through this.
 *
 * @param {import('express').Application} app
 * @param {{ mindstoneUserAgents: import('express').Router, mindstone: import('express').Router }} routes
 */
function mountMindStoneRoutes(app, routes) {
  app.use('/api/mindstone/agents', routes.mindstoneUserAgents);
  app.use('/api/mindstone', routes.mindstone);
}

module.exports = { mountMindStoneRoutes };
