import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const sourcePath = resolve(__dirname, '..', 'index.ts');
const source = readFileSync(sourcePath, 'utf8').replace(/\r\n?/g, '\n');
const ccManagerClientSource = readFileSync(
  resolve(__dirname, '..', 'cc-manager-client.ts'),
  'utf8',
).replace(/\r\n?/g, '\n');

describe('remote transport wiring (MCPRouter + PSB tunnels)', () => {
  it('routes Claude through the shared tunnel dispatch before any SSH pool lookup', () => {
    const factoryStart = source.indexOf('remoteCcQueryFactory: async ({');
    const factoryEnd = source.indexOf('\n    });\n    const codexMcpProviders', factoryStart);
    const factory = source.slice(factoryStart, factoryEnd);
    const tunnelGuard = factory.indexOf('isTunnelRemoteSessionTransport(remoteHostId)');
    const sshLookup = factory.indexOf('getRemoteSshPool().get(remoteHostId)', tunnelGuard);

    expect(factoryStart).toBeGreaterThan(-1);
    expect(factoryEnd).toBeGreaterThan(factoryStart);
    expect(tunnelGuard).toBeGreaterThan(-1);
    expect(sshLookup).toBeGreaterThan(tunnelGuard);
    const tunnel = factory.slice(tunnelGuard, sshLookup);
    expect(tunnel).toContain('inProcessMcpServers');
    expect(tunnel).toContain('onSubagentModelAccessRequest');
    expect(tunnel).toMatch(
      /openCcManagerSession\(\{\s*openStream: \(bundleVersion, signal\) =>\s*openRemoteTunnel\(remoteHostId, 'cc-mgr', \{ bundleVersion, signal \}\),/,
    );
  });

  it('sends the host-owned cwd (`.`) for psb instead of the virtual /psb-remote path', () => {
    const factoryStart = source.indexOf('remoteCcQueryFactory: async ({');
    const factoryEnd = source.indexOf('\n    });\n    const codexMcpProviders', factoryStart);
    const factory = source.slice(factoryStart, factoryEnd);
    const tunnelGuard = factory.indexOf('isTunnelRemoteSessionTransport(remoteHostId)');
    const sshLookup = factory.indexOf('getRemoteSshPool().get(remoteHostId)', tunnelGuard);
    const tunnel = factory.slice(tunnelGuard, sshLookup);

    expect(tunnel).toContain('resolveRemoteCcTunnelStartParams(');
    expect(tunnel).toContain('startParams: tunnelStartParams');
    expect(tunnel).not.toContain('parsePsbRemoteHostId(remoteHostId)');
  });

  it('routes Codex through the per-transport tunnel branches before any SSH pool lookup', () => {
    const factoryStart = source.indexOf('getRemoteCodexTransport: (remoteHostId, route) => {');
    const factoryEnd = source.indexOf(
      '\n      },\n      resolveRemoteCodexCredentialMode,',
      factoryStart,
    );
    const factory = source.slice(factoryStart, factoryEnd);
    const routeMaterial = factory.indexOf(
      'const routeMaterial = route ? readRemoteCodexRouteMaterial(route, remoteHostId) : undefined;',
    );
    const transportClass = factory.indexOf('classifyRemoteSessionTransport(remoteHostId)');
    const mcprGuard = factory.indexOf("transport === 'mcpr'", transportClass);
    const mcprTransport = factory.indexOf('createMcprCodexTransport({', mcprGuard);
    const psbGuard = factory.indexOf("transport === 'psb'", mcprTransport);
    const psbTransport = factory.indexOf('createMcprCodexTransport({', psbGuard);
    const sshLookup = factory.indexOf('getRemoteSshPool().get(remoteHostId)', transportClass);

    expect(factoryStart).toBeGreaterThan(-1);
    expect(factoryEnd).toBeGreaterThan(factoryStart);
    expect(routeMaterial).toBeGreaterThan(-1);
    expect(transportClass).toBeGreaterThan(routeMaterial);
    expect(mcprGuard).toBeGreaterThan(-1);
    expect(mcprTransport).toBeGreaterThan(mcprGuard);
    expect(psbGuard).toBeGreaterThan(mcprTransport);
    expect(psbTransport).toBeGreaterThan(psbGuard);
    expect(sshLookup).toBeGreaterThan(psbTransport);

    const mcpr = factory.slice(mcprTransport, psbGuard);
    const psb = factory.slice(psbTransport, sshLookup);
    expect(mcpr).toContain(
      'buildRemoteCodexBridgeHeader(mcprInstanceId, routeMaterial, egressEndpoint, signal, true)',
    );
    expect(psb).toContain('route: routeMaterial,');
    const openDataStream =
      /openStream: \(_instanceId, bundleVersion, signal\) =>\s*openRemoteTunnel\(remoteHostId, 'codex-appserver', \{ bundleVersion, signal \}\),/;
    expect(mcpr).toMatch(openDataStream);
    expect(psb).toMatch(openDataStream);
    expect(source).toContain(
      'resolveRemoteCodexRoute: (input) => resolveDesktopRemoteCodexRoute(input),',
    );
  });

  it('keeps byte-stream MCP projection and v4 model access on the shared cc-manager client', () => {
    expect(ccManagerClientSource).toContain('stream?: CcManagerByteStream;');
    expect(ccManagerClientSource).toContain('inProcessMcpServers?: Record<string, unknown>;');
    expect(ccManagerClientSource).toContain('SERVER_METHODS.MCP_TUNNEL_CALL');
    expect(ccManagerClientSource).toContain('SERVER_METHODS.SUBAGENT_MODEL_ACCESS');
    expect(ccManagerClientSource).toContain('onSessionClosed');
    expect(ccManagerClientSource).toContain("'cc-mgr transport closed'");
  });
});

describe('remoteCcQueryFactory cleanup wiring', () => {
  it('finalizes OAuth Auto after MCP injection and before opening the remote query', () => {
    const injection = source.indexOf('mutableParams.mcpServers =');
    const finalize = source.indexOf(
      'routeInjectedRemoteMcpApprovalsThroughCindy(startParams, injectedServerCount)',
      injection,
    );
    const openCall = source.indexOf('return await openCcManagerSession({', finalize);

    expect(injection).toBeGreaterThan(-1);
    expect(finalize).toBeGreaterThan(injection);
    expect(openCall).toBeGreaterThan(finalize);
  });

  it('calls mcpCleanup before rethrowing when openCcManagerSession fails', () => {
    const openCall = source.indexOf('return await openCcManagerSession({');
    expect(openCall).toBeGreaterThan(-1);
    const cleanup = source.indexOf('mcpCleanup();', openCall);
    const rethrow = source.indexOf('throw err;', openCall);
    expect(cleanup).toBeGreaterThan(openCall);
    expect(rethrow).toBeGreaterThan(cleanup);
  });

  it('runs mcpCleanup before dispose on remoteQuery.close and remoteQuery.detach', () => {
    const cleanupHelper = source.indexOf('const cleanupMcpOnce = (): void =>');
    const disposeFn = source.indexOf('const disposeWithMcpCleanup = async');
    const detachFn = source.indexOf('const detachWithMcpCleanup = async');
    expect(cleanupHelper).toBeGreaterThan(-1);
    expect(disposeFn).toBeGreaterThan(cleanupHelper);
    expect(detachFn).toBeGreaterThan(disposeFn);

    const rawCleanup = source.indexOf('mcpCleanup();', cleanupHelper);
    expect(rawCleanup).toBeGreaterThan(cleanupHelper);
    expect(rawCleanup).toBeLessThan(disposeFn);

    const disposeCleanup = source.indexOf('cleanupMcpOnce();', disposeFn);
    const dispose = source.indexOf('await dispose();', disposeFn);
    expect(disposeCleanup).toBeGreaterThan(disposeFn);
    expect(dispose).toBeGreaterThan(disposeCleanup);

    const detachCleanup = source.indexOf('cleanupMcpOnce();', detachFn);
    const detach = source.indexOf('await detach();', detachFn);
    expect(detachCleanup).toBeGreaterThan(detachFn);
    expect(detach).toBeGreaterThan(detachCleanup);
  });

  it('threads session vendorOptions into buildCcRemoteHttpMcpServers (worker bootstrap race)', () => {
    const factoryStart = source.indexOf('remoteCcQueryFactory: async ({');
    expect(factoryStart).toBeGreaterThan(-1);
    const factoryHeaderEnd = source.indexOf('}) => {', factoryStart);
    expect(factoryHeaderEnd).toBeGreaterThan(factoryStart);
    expect(source.slice(factoryStart, factoryHeaderEnd)).toMatch(
      /startParams,\s*(?:inProcessMcpServers,\s*)?vendorOptions,\s*onApprovalRequest,/,
    );
    const buildArgs = source.indexOf(
      "workingDir: typeof startParams.cwd === 'string' ? startParams.cwd : '',",
    );
    expect(buildArgs).toBeGreaterThan(-1);
    const passDown = source.indexOf('vendorOptions,', buildArgs);
    expect(passDown).toBeGreaterThan(buildArgs);
  });

  it('forces a fresh query on the first bridge-MCP injection per process (app restart reattach)', () => {
    const passDown = source.indexOf('forceFreshQuery,');
    expect(passDown).toBeGreaterThan(-1);
    const gate = source.indexOf('forcedFreshCcBridgeSessions.add(sessionId)');
    expect(gate).toBeGreaterThan(passDown);

    const killFirst = ccManagerClientSource.indexOf('killAliveForFresh');
    expect(killFirst).toBeGreaterThan(-1);
    const existingGuard = ccManagerClientSource.indexOf(
      'listedSession?.alive && !killAliveForFresh',
    );
    expect(existingGuard).toBeGreaterThan(killFirst);

    const killForFreshBlock = ccManagerClientSource.slice(
      ccManagerClientSource.indexOf('if (killAliveForFresh) {'),
      ccManagerClientSource.indexOf('const existing =', killFirst),
    );
    expect(killForFreshBlock).not.toContain('.catch(() => undefined)');
    expect(killForFreshBlock).toContain('METHODS.SESSION_LIST');
    expect(killForFreshBlock).toContain('stillAlive');
  });

  it('starts the Claude query with the shared cc-manager negotiation result', () => {
    expect(ccManagerClientSource).toContain("from './cc-mgr-bundle-negotiation.js'");
    const handshake = ccManagerClientSource.indexOf(
      'const { stream: handle, client, hello } = await negotiateCcMgrBundle<CcManagerByteStream>({',
    );
    const optionsEnd = ccManagerClientSource.indexOf('\n  });', handshake);
    expect(handshake).toBeGreaterThan(-1);
    expect(optionsEnd).toBeGreaterThan(handshake);
    const options = ccManagerClientSource.slice(handshake, optionsEnd);
    expect(options).toContain('openStream: opts.openStream ?? (');
    expect(options).toContain('opts.host!.execStream(');
    expect(options).toContain('allowFallback: tunneled,');
    const query = ccManagerClientSource.slice(optionsEnd);
    expect(query).toContain('protocolVersion: hello.protocolVersion,');
    expect(query).toMatch(/await client\.request<SessionListResult>\(\s*METHODS\.SESSION_LIST,/);
  });

  it('clears forced-fresh tracking when the bridge instance is rebuilt', () => {
    const ensureFn = source.indexOf('export async function ensureCodexMcpBridgeStartedForRemote');
    expect(ensureFn).toBeGreaterThan(-1);
    const clearIdx = source.indexOf('forcedFreshCcBridgeSessions.clear()', ensureFn);
    expect(clearIdx).toBeGreaterThan(ensureFn);
    const returnIdx = source.indexOf('port: cfg.bridge.port', clearIdx);
    expect(returnIdx).toBeGreaterThan(clearIdx);
  });
});

describe('codex bridge shutdown strip detach gating (Greptile R30 P1)', () => {
  it('detaches idle remote codex sessions only after strip reboots the daemon', () => {
    const fnStart = source.indexOf('export function handleCodexEnvironmentShutdownForRemote');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = source.indexOf(
      'export async function ensureCodexMcpBridgeStartedForRemote',
      fnStart,
    );
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = source.slice(fnStart, fnEnd);

    const stripCall = body.indexOf('stripRemoteCodexMcpConfig(host,');
    expect(stripCall).toBeGreaterThan(-1);
    const thenBlock = body.indexOf('.then((result) => {', stripCall);
    expect(thenBlock).toBeGreaterThan(stripCall);
    const gate = body.indexOf('if (!result.daemonRebootstrapped) return;', thenBlock);
    expect(gate).toBeGreaterThan(thenBlock);
    const detach = body.indexOf(
      "detachActiveRemoteCodexSessions(hostId, 'bridge-shutdown-strip')",
      gate,
    );
    expect(detach).toBeGreaterThan(gate);
    const detachCalls =
      body.match(/detachActiveRemoteCodexSessions\(hostId, 'bridge-shutdown-strip'\)/g) ?? [];
    expect(detachCalls).toHaveLength(1);
  });
});

describe('remoteCcQueryFactory stale-invalidation freshness (R22 P2)', () => {
  it('forces fresh for invalidated sessions even when nothing is injected this round', () => {
    expect(source).toContain('staleInvalidatedCcSessions.has(sessionId)');
    expect(source).toContain('staleInvalidatedCcSessions.add(sessionId)');
    const addFresh = source.indexOf('forcedFreshCcBridgeSessions.add(sessionId)');
    const delStale = source.indexOf('staleInvalidatedCcSessions.delete(sessionId)');
    expect(addFresh).toBeGreaterThan(-1);
    expect(delStale).toBeGreaterThan(addFresh);
  });
});

describe('cc-manager-client forced-fresh kill settle (Greptile R22/R23 P1)', () => {
  it('backs off the settle poll and never attaches to a kill-pending query (input would be silently dropped)', () => {
    const client = ccManagerClientSource;
    expect(client).toContain('pollDelayMs');
    expect(client).toContain('still alive 30s after kill');
    expect(client).not.toContain('killSettled');
    expect(client).not.toContain('still-terminating');
    expect(client).toContain('restart the remote');
  });
});

describe('remoteCcQueryFactory persistent generation drift (R23 P2)', () => {
  it('drives forceFresh from the persisted cc generation fingerprint and writes it after open', () => {
    expect(source).toContain('readCcAppliedFingerprint(sessionId)');
    expect(source).toContain('ccGenerationDrift');
    expect(source).toContain('mcpInjectFingerprint !== ccAppliedFingerprint');
    expect(source).toContain('!forcedFreshCcBridgeSessions.has(sessionId)) ||');
    expect(source).toContain('writeCcAppliedFingerprint(sessionId, appliedFingerprintToWrite)');
  });
});

describe('remoteCcQueryFactory drift override (R27 P1)', () => {
  it('does not let the forced-fresh set suppress a detected generation drift', () => {
    expect(source).toContain('ccGenerationDrift ||');
    const driftCheck = source.indexOf('ccGenerationDrift =');
    const forceFreshAssign = source.indexOf('const forceFreshQuery =', driftCheck);
    expect(forceFreshAssign).toBeGreaterThan(driftCheck);
    const exemptClose = source.indexOf(
      '!forcedFreshCcBridgeSessions.has(sessionId)) ||',
      forceFreshAssign,
    );
    const orDrift = source.indexOf('ccGenerationDrift ||', exemptClose);
    expect(exemptClose).toBeGreaterThan(forceFreshAssign);
    expect(orDrift).toBeGreaterThan(exemptClose);
  });
});

describe('remoteCcQueryFactory missing desired generation (Greptile R29 P1)', () => {
  it('forces a clean no-MCP query when injection cannot produce a desired fingerprint', () => {
    expect(source).toContain('CC_MCP_DISABLED_FINGERPRINT');
    expect(source).toContain('const ccMissingDesiredStale =');
    expect(source).toContain('mcpInjectFingerprint === undefined');
    expect(source).toContain('ccAppliedFingerprint !== CC_MCP_DISABLED_FINGERPRINT');
    expect(source).not.toContain(
      'mcpInjectFingerprint === undefined &&\n          ccAppliedFingerprint !== null &&',
    );

    const missingDesired = source.indexOf('const ccMissingDesiredStale =');
    const forceFreshAssign = source.indexOf('const forceFreshQuery =', missingDesired);
    const forceFreshBranch = source.indexOf('ccMissingDesiredStale;', forceFreshAssign);
    expect(forceFreshAssign).toBeGreaterThan(missingDesired);
    expect(forceFreshBranch).toBeGreaterThan(forceFreshAssign);

    const appliedWrite = source.indexOf('const appliedFingerprintToWrite =', forceFreshBranch);
    expect(appliedWrite).toBeGreaterThan(forceFreshBranch);
    expect(
      source.slice(appliedWrite, source.indexOf('if (appliedFingerprintToWrite)', appliedWrite)),
    ).toContain('ccMissingDesiredStale ? CC_MCP_DISABLED_FINGERPRINT : undefined');
    expect(source).toContain('writeCcAppliedFingerprint(sessionId, appliedFingerprintToWrite)');
  });
});
