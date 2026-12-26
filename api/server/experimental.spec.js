const fs = require('fs');
const path = require('path');

describe('Experimental server configuration', () => {
  const source = fs.readFileSync(path.join(__dirname, 'experimental.js'), 'utf8');

  it('configures HTTP timeouts for each cluster worker server', () => {
    const listenIndex = source.indexOf('const server = app.listen');
    const timeoutConfigIndex = source.indexOf('configureServerTimeouts(server);');

    expect(listenIndex).toBeGreaterThan(-1);
    expect(timeoutConfigIndex).toBeGreaterThan(-1);
    expect(listenIndex).toBeLessThan(timeoutConfigIndex);
  });

  it('lets each worker drain registered services before cluster shutdown', () => {
    const listenIndex = source.indexOf('const server = app.listen');
    const gracefulShutdownIndex = source.indexOf('setupGracefulShutdown(server);');

    expect(gracefulShutdownIndex).toBeGreaterThan(-1);
    expect(listenIndex).toBeLessThan(gracefulShutdownIndex);
    expect(source).toContain('if (shuttingDown) {');
    expect(source).toMatch(/if \(shuttingDown\) \{[\s\S]*?return;[\s\S]*?Starting a new worker/);
  });

  it('leaves a knowledge-base document upload to the MindStone router, as index.js does', () => {
    const jsonParserIndex = source.indexOf(
      "app.use(routes.mindstone.exceptKbDocumentUpload(express.json({ limit: '3mb' })));",
    );
    const sanitizerIndex = source.indexOf('app.use(mongoSanitize());');
    // The MindStone routers are mounted through mindstoneMounts.js, as index.js mounts them (#267).
    const mindstoneRouteIndex = source.indexOf('mountMindStoneRoutes(app, routes);');

    expect(jsonParserIndex).toBeGreaterThan(-1);
    expect(sanitizerIndex).toBeGreaterThan(jsonParserIndex);
    expect(mindstoneRouteIndex).toBeGreaterThan(sanitizerIndex);
    // No JSON parser of the app's own beside it: that one would read an upload before anyone is signed in.
    expect(source).not.toMatch(/app\.use\(\s*express\.json\(/);
  });

  it('starts approval expiry after installing the scheduled-run callback', () => {
    const handlerIndex = source.indexOf(
      'GenerationJobManager.setApprovalExpiredHandler(recordExpiredScheduleApproval);',
    );
    const initializeIndex = source.indexOf('GenerationJobManager.initialize();');

    expect(handlerIndex).toBeGreaterThan(-1);
    expect(initializeIndex).toBeGreaterThan(handlerIndex);
  });

  it('starts erasure-only schedule maintenance after connecting to Mongo, once per worker', () => {
    const connectIndex = source.indexOf('await connectDb();');
    const sweepIndex = source.indexOf('initializeScheduleErasureSweep();');

    expect(connectIndex).toBeGreaterThan(-1);
    expect(sweepIndex).toBeGreaterThan(-1);
    // Mongo must be up before the sweep reads soft-deleted rows.
    expect(sweepIndex).toBeGreaterThan(connectIndex);
    // Idempotent guard lives in the service; started exactly once from this entrypoint.
    expect(source.match(/initializeScheduleErasureSweep\(\);/g)).toHaveLength(1);
  });

  it('starts code-environment lifecycle reconciliation after Mongo connects in each worker', () => {
    const connectIndex = source.indexOf('await connectDb();');
    const reconcileIndex = source.indexOf('startCodeEnvironmentLifecycleReconciler({ mongoose });');
    const listenIndex = source.indexOf('const server = app.listen');

    expect(connectIndex).toBeGreaterThan(-1);
    expect(reconcileIndex).toBeGreaterThan(connectIndex);
    expect(listenIndex).toBeGreaterThan(reconcileIndex);
    expect(
      source.match(/startCodeEnvironmentLifecycleReconciler\(\{ mongoose \}\);/g),
    ).toHaveLength(1);
  });

  it('starts the Teams Admin list sender once, after the seed and before it listens (MindStone-Agent #786)', () => {
    const seedIndex = source.indexOf('await runAsSystem(seedDatabase);');
    const senderIndex = source.indexOf('startTeamsAdminsSender();');
    const listenIndex = source.indexOf('const server = app.listen');

    expect(source).toContain(
      "const { startTeamsAdminsSender } = require('./services/MindStone/teamsAdmins');",
    );
    expect(seedIndex).toBeGreaterThan(-1);
    expect(senderIndex).toBeGreaterThan(seedIndex);
    expect(listenIndex).toBeGreaterThan(senderIndex);
    expect(source.match(/startTeamsAdminsSender\(\);/g)).toHaveLength(1);
  });

  it('never arms the full schedule engine in a clustered worker', () => {
    // The clustered entrypoint runs erasure-only maintenance: arming the engine here
    // would claim/fire/absence-reconcile runs whose peer generations it cannot see.
    expect(source).not.toContain('initializeScheduleEngine(');
  });

  it('runs cross-tenant startup work in the system context', () => {
    expect(source).toContain('await runAsSystem(seedDatabase);');
    expect(source).toMatch(
      /await runAsSystem\(async \(\) => \{\s+await performStartupChecks\(appConfig\);\s+await updateInterfacePerms/,
    );
  });

  it('configures routed subagent controls before a worker accepts requests', () => {
    const redisReadyIndex = source.indexOf('await waitForKeyvRedisClient();');
    const routingIndex = source.indexOf('await configureSubagentTaskRouting();');
    const listenIndex = source.indexOf('const server = app.listen');

    expect(redisReadyIndex).toBeGreaterThan(-1);
    expect(routingIndex).toBeGreaterThan(redisReadyIndex);
    expect(listenIndex).toBeGreaterThan(routingIndex);
  });

  it('projects base-only event rollout barriers before accepting requests', () => {
    const baseConfigIndex = source.indexOf(
      'const baseAppConfig = await getAppConfig({ baseOnly: true });',
    );
    const eventRuntimeIndex = source.indexOf(
      'configureAgentEventRuntime(baseAppConfig?.endpoints?.agents?.eventDriven);',
    );
    const listenIndex = source.indexOf('const server = app.listen');

    expect(baseConfigIndex).toBeGreaterThan(-1);
    expect(eventRuntimeIndex).toBeGreaterThan(baseConfigIndex);
    expect(listenIndex).toBeGreaterThan(eventRuntimeIndex);
  });

  it('matches the standard server pre-authentication tenant routes', () => {
    expect(source).toContain("app.use('/oauth', preAuthTenantMiddleware, routes.oauth);");
    expect(source).toContain("app.use('/api/auth', preAuthTenantMiddleware, routes.auth);");
    expect(source).toContain(
      "app.use('/api/config', preAuthTenantMiddleware, optionalJwtAuth, routes.config);",
    );
    expect(source).toContain("app.use('/api/share', preAuthTenantMiddleware, routes.share);");
  });
});

describe('MindStone mount order (#267)', () => {
  const sources = Object.fromEntries(
    ['index.js', 'experimental.js'].map((file) => [
      file,
      fs.readFileSync(path.join(__dirname, file), 'utf8'),
    ]),
  );

  it.each(['index.js', 'experimental.js'])(
    "%s mounts a User's own agents ahead of the Admin pages, only through mindstoneMounts.js",
    (file) => {
      const source = sources[file];
      // The helper holds the order: any other mount of either router here could take the path first.
      expect(source.match(/mountMindStoneRoutes\(app, routes\);/g) ?? []).toHaveLength(1);
      expect(source).not.toMatch(/['"]\/api\/mindstone(?:\/agents)?\/?['"]/);
      expect(source).not.toMatch(/routes\.mindstoneUserAgents\b/);
      expect(source).not.toMatch(/routes\.mindstone\s*[),]/);
    },
  );
});
