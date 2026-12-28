import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { AuthApiError, reduceAuthFlow, type AuthRegion, type ProviderConfig } from '@cindy/auth-client';
import { describe, expect, it, vi } from 'vitest';
import {
  emptyAuthAccountVault,
  listSavedAccountsFromVault,
} from '../authAccountVaultCore';

type AuthAccountVault = ReturnType<typeof emptyAuthAccountVault>;

const source = ts.createSourceFile(
  'authManager.ts',
  readFileSync(new URL('../authManager.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);

const extractedNames = new Set([
  'accountVaultKey',
  'isCindyRegion',
  'readPersistedProductEdition',
  'readPersistedAccountEditions',
  'writePersistedAccountEdition',
  'removePersistedAccountEdition',
  'resolvePersistedAccountEdition',
  'resetLoginFlowState',
  'assertLoginFlowCurrent',
  'sealLoginFlowCommit',
  'isLoginFlowCommitSealed',
  'getLoginCaptchaChallengeUrl',
  'accountSummaryFromMetadata',
  'savedAccountSummaries',
  'switchSavedAccount',
  'cancelAddAccountLogin',
  'authRealmForEdition',
  'effectiveLoginEdition',
  'loadLoginProviders',
  'selectLoginRealm',
  'completeLogin',
]);

function extractFunctions(names: Set<string>): string {
  return source.statements
    .filter((node) => ts.isFunctionDeclaration(node) && names.has(node.name?.text ?? ''))
    .map((node) => node.getText(source).replace(/^export /, ''))
    .join('\n\n');
}

function createHarness(options: {
  initialEdition?: 'cn' | 'global' | 'dev';
  initialRealm?: AuthRegion;
  buildRegion?: AuthRegion;
  vault?: AuthAccountVault;
  safeStore?: Map<string, string>;
} = {}) {
  const safeStore = options.safeStore ?? new Map<string, string>();
  const vault = options.vault ?? emptyAuthAccountVault();
  const loadClientEndpointsForRealm = vi.fn(async (_realm: AuthRegion) => {});
  const activateClientEndpointRealm = vi.fn((_realm: AuthRegion) => {});
  const getProviders = vi.fn(async (realm: AuthRegion): Promise<ProviderConfig> => ({
    region: realm,
    attribution: 'email',
    email: true,
    phone: realm === 'cn',
    social: ['google'],
  }));
  const createAuthClient = vi.fn((realm: AuthRegion) => ({
    getProviders: () => getProviders(realm),
    exchangeAccountMembership: vi.fn(),
  }));
  const refreshSavedResourceSession = vi.fn(async ({ realm, metadata }: {
    realm: AuthRegion;
    metadata: { membershipId: string; passportId: string; email: string | null; displayName: string; avatarUrl: string | null; kind: 'personal' | 'org'; orgName: string | null; orgLogoUrl: string | null };
  }) => ({
    accessToken: `access-${realm}-${metadata.membershipId}`,
    refreshToken: `refresh-${realm}-${metadata.membershipId}`,
    membership: {
      id: metadata.membershipId,
      passportId: metadata.passportId,
      kind: metadata.kind,
      email: metadata.email,
      displayName: metadata.displayName,
      avatarUrl: metadata.avatarUrl,
      orgName: metadata.orgName,
      orgLogoUrl: metadata.orgLogoUrl,
    },
  }));
  const notifyRenderer = vi.fn();
  const notifyAuthListeners = vi.fn();

  const deps = {
    AuthApiError,
    reduceAuthFlow,
    passportVaultKey: (realm: AuthRegion, passportId: string) => `${realm}:${passportId}`,
    loggedOutAccountKeySet: (v: AuthAccountVault) => new Set(v.loggedOutAccountKeys ?? []),
    isLoggedOutVaultAccount: (v: AuthAccountVault, key: string) =>
      (v.loggedOutAccountKeys ?? []).includes(key),
    parseDesktopAccountKey: (raw: unknown) =>
      typeof raw === 'string' && raw.startsWith('[') ? raw : null,
    canRestoreAuthSessionForMembership: () => true,
    readSafe: (key: string) => safeStore.get(key) ?? null,
    writeSafe: (key: string, value: string) => {
      safeStore.set(key, value);
      return true;
    },
    removeSafe: (key: string) => {
      safeStore.delete(key);
    },
    isPassiveSharedUserDataInstance: () => false,
    assertNotClientModeLocalAuthWrite: () => {},
    assertInstanceAuthMutationAllowed: () => {},
    stopColdStartRecovery: () => {},
    loadClientEndpointsForRealm,
    activateClientEndpointRealm,
    createAuthClient,
    awaitLoginProvidersWithPreparingGate: <T,>(promise: Promise<T>) => promise,
    authServerUrl: (realm: AuthRegion) => `https://auth.${realm}.example.test`,
    readAuthAccountVault: () => vault,
    refreshSavedResourceSession,
    refreshPassportSessionSingleFlight: vi.fn(),
    bindResourcePairToSavedAccount: <T,>(pair: T) => pair,
    rememberResourceSession: vi.fn(async () => {}),
    mapMembershipToAuthUser: (membership: { id: string; passportId?: string; email?: string | null; displayName?: string }) => ({
      id: membership.id,
      passportId: membership.passportId ?? '',
      email: membership.email ?? null,
      displayName: membership.displayName ?? membership.id,
    }),
    getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: 'prev-owner', generation: 1 }),
    commitDesktopLoginSessions: async (_input: unknown, hooks: { commit: () => Promise<void> }) => {
      await hooks.commit();
    },
    readPersistedAuthSession: () => null,
    writePersistedAuthSessionOrThrow: () => {},
    restorePersistedAuthSessionIfCurrent: () => {},
    withCloudOwnerCommit: async (input: { commit: () => void }) => {
      input.commit();
    },
    commitWithClearedAccountDeletionReceipt: (fn: () => void) => fn(),
    claimLegacyNamespaceForVerifiedUser: async () => {},
    clearReplacementIntegrationReloadTimers: () => {},
    clearReloginFlag: () => {},
    acknowledgeInstanceLogin: () => {},
    canaryFlagStore: { clear: () => {} },
    invalidateCanaryFlagCache: () => {},
    commitCloudAppSession: () => {},
    migrateLocalProviderBindingsAfterCloudCommit: async () => {},
    scheduleCanaryFlagSync: () => {},
    scheduleXdOrgBetaDefault: () => {},
    scheduleDesktopOrgSplashSync: () => {},
    scheduleRefresh: () => {},
    getProviderSecretStore: () => ({ reconcileOwner: () => {} }),
    notifyRenderer,
    notifyAuthListeners,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    browserAuthorizationSlot: { cancelActive: vi.fn() },
    initialEdition: options.initialEdition ?? 'global',
    initialRealm: options.initialRealm ?? 'global',
    buildRegion: options.buildRegion ?? 'global',
  };

  const compiled = ts.transpileModule(
    `
    const AUTH_REGION = buildRegion;
    const CURRENT_CINDY_REGION = buildRegion;
    const PRODUCT_EDITION_KEY = 'cindy_product_edition_v1';
    const ACCOUNT_PRODUCT_EDITIONS_KEY = 'cindy_account_product_editions_v1';
    const LEGACY_REFRESH_TOKEN_KEY = 'refresh_token';
    const LOGIN_CAPTCHA_PAGE_PATH = '/captcha';
    let authStateEpoch = 0;
    let loginFlowEpoch = 0;
    let accessToken = 'initial-access';
    let currentUser = { id: 'user-global', passportId: 'pp-global', email: 'g@example.test', displayName: 'Global User' };
    let activeProductEdition = initialEdition;
    let pendingLoginEdition = null;
    let activeAuthRealm = initialRealm;
    let pendingAuthRealm = null;
    let handledLoginEmail = null;
    let pendingPersonalLogin = null;
    let loginFlowState = null;
    let providerConfig = null;
    let discoveredMethods = [];
    let pendingAccountToken = null;
    let pendingAccountRefreshToken = null;
    let pendingAccountMemberships = [];
    let pendingLoginTicket = null;
    let pendingBindTicket = null;
    let pendingSsoVerificationTicket = null;
    let pendingSignupTicket = null;
    let pendingAccountDeletionRestored = false;
    let persistedRefreshTokenNeedsIdentityCheck = false;
    let lastAcceptedRefreshToken = null;
    let accountDeletionRestoredNoticePending = false;
    let passiveLocalSignOut = false;
    let foreignDeviceLocalSignOut = false;
    let settledLoginCommitCount = 0;
    const sealedLoginFlowCommitDepths = new Map();
    const credentialStoreHealth = { noteRecovered() {} };
    const accountSwitchTeardown = async () => {};
    ${extractFunctions(extractedNames)}
    return {
      selectLoginRealm,
      loadLoginProviders,
      cancelAddAccountLogin,
      switchSavedAccount,
      completeLogin,
      getLoginCaptchaChallengeUrl,
      savedAccountSummaries,
      removePersistedAccountEdition,
      writePersistedAccountEdition,
      readPersistedAccountEditions,
      resolvePersistedAccountEdition,
      setPendingAuthRealm: (realm) => { pendingAuthRealm = realm; },
      bumpLoginFlowEpoch: () => { loginFlowEpoch += 1; },
      snapshot: () => ({
        activeProductEdition,
        pendingLoginEdition,
        activeAuthRealm,
        pendingAuthRealm,
        effectiveLoginEdition: effectiveLoginEdition(),
        currentUser,
        loginFlowEpoch,
      }),
    };
    `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;

  return {
    ...new Function(...Object.keys(deps), compiled)(...Object.values(deps)),
    safeStore,
    loadClientEndpointsForRealm,
    activateClientEndpointRealm,
    createAuthClient,
    getProviders,
    refreshSavedResourceSession,
  };
}

describe('cross-region multi-account auth chain', () => {
  it('keeps activeProductEdition untouched during selectLoginRealm and clears pendingLoginEdition on cancel', async () => {
    const h = createHarness({ initialEdition: 'global', initialRealm: 'global' });

    await h.selectLoginRealm('cn');
    expect(h.snapshot().activeProductEdition).toBe('global');
    expect(h.snapshot().pendingLoginEdition).toBe('cn');
    expect(h.snapshot().effectiveLoginEdition).toBe('cn');
    expect(h.getLoginCaptchaChallengeUrl()).toBe('https://auth.cn.example.test/captcha');

    h.cancelAddAccountLogin();
    expect(h.snapshot().activeProductEdition).toBe('global');
    expect(h.snapshot().pendingLoginEdition).toBeNull();
    expect(h.snapshot().effectiveLoginEdition).toBe('global');
    expect(h.getLoginCaptchaChallengeUrl()).toBe('https://auth.global.example.test/captcha');
  });

  it('retains pendingLoginEdition for retry when loadLoginProviders fails and clears it on cancel', async () => {
    const h = createHarness({ initialEdition: 'global', initialRealm: 'global' });
    h.getProviders.mockRejectedValueOnce(new AuthApiError('NETWORK_ERROR', 0, 'transient failure'));

    await expect(h.selectLoginRealm('cn')).rejects.toThrow('transient failure');
    expect(h.snapshot().activeProductEdition).toBe('global');
    expect(h.snapshot().pendingLoginEdition).toBe('cn');
    expect(h.snapshot().effectiveLoginEdition).toBe('cn');

    const retried = await h.loadLoginProviders();
    expect(retried).toMatchObject({ step: 'identifier', providers: { region: 'cn' } });
    expect(h.snapshot().activeProductEdition).toBe('global');

    h.cancelAddAccountLogin();
    expect(h.snapshot().pendingLoginEdition).toBeNull();
    expect(h.snapshot().effectiveLoginEdition).toBe('global');
  });

  it('preloads target realm endpoints inside loadLoginProviders before requesting providers', async () => {
    const callOrder: string[] = [];
    const h = createHarness({ initialEdition: 'global', initialRealm: 'global' });
    h.loadClientEndpointsForRealm.mockImplementation(async (realm: AuthRegion) => {
      callOrder.push(`endpoints:${realm}`);
    });
    h.getProviders.mockImplementation(async (realm: AuthRegion) => {
      callOrder.push(`providers:${realm}`);
      return { region: realm, attribution: 'email', email: true, phone: true, social: [] };
    });

    await h.loadLoginProviders(0, 'cn');
    expect(callOrder).toEqual(['endpoints:cn', 'providers:cn']);
  });

  it('switches activeProductEdition and persists per-account editions across cross-region switchSavedAccount', async () => {
    const globalKey = JSON.stringify(['global', 'user-global']);
    const cnKey = JSON.stringify(['cn', 'user-cn']);
    const vault: AuthAccountVault = {
      version: 2,
      activeAccountKey: globalKey,
      resources: {
        [globalKey]: {
          realm: 'global',
          refreshToken: 'rt-global',
          lastUsedAt: 200,
          metadata: {
            membershipId: 'user-global',
            passportId: 'pp-global',
            kind: 'personal',
            role: 'owner',
            orgId: null,
            email: 'g@example.test',
            displayName: 'Global User',
            avatarUrl: null,
            orgName: null,
            orgLogoUrl: null,
          },
        },
        [cnKey]: {
          realm: 'cn',
          refreshToken: 'rt-cn',
          lastUsedAt: 100,
          metadata: {
            membershipId: 'user-cn',
            passportId: 'pp-cn',
            kind: 'org',
            role: 'member',
            orgId: 'org-cn',
            email: 'c@example.test',
            displayName: 'CN User',
            avatarUrl: null,
            orgName: 'CN Org',
            orgLogoUrl: null,
          },
        },
      },
      passports: {},
    };
    const h = createHarness({ initialEdition: 'global', initialRealm: 'global', vault });
    h.writePersistedAccountEdition(globalKey, 'global');
    h.writePersistedAccountEdition(cnKey, 'dev');

    await h.switchSavedAccount(cnKey);
    expect(h.loadClientEndpointsForRealm).toHaveBeenCalledWith('cn');
    expect(h.activateClientEndpointRealm).toHaveBeenCalledWith('cn');
    expect(h.snapshot().activeAuthRealm).toBe('cn');
    expect(h.snapshot().activeProductEdition).toBe('dev');
    expect(h.snapshot().pendingLoginEdition).toBeNull();
    expect(h.safeStore.get('cindy_product_edition_v1')).toBe('dev');

    await h.switchSavedAccount(globalKey);
    expect(h.snapshot().activeAuthRealm).toBe('global');
    expect(h.snapshot().activeProductEdition).toBe('global');
    expect(h.safeStore.get('cindy_product_edition_v1')).toBe('global');
  });

  it('removes only the logged-out account edition and preserves other saved accounts editions', () => {
    const globalKey = JSON.stringify(['global', 'user-global']);
    const cnKey = JSON.stringify(['cn', 'user-cn']);
    const h = createHarness({ initialEdition: 'cn', initialRealm: 'cn' });
    h.writePersistedAccountEdition(globalKey, 'global');
    h.writePersistedAccountEdition(cnKey, 'dev');

    h.removePersistedAccountEdition(cnKey);
    expect(h.readPersistedAccountEditions()).toEqual({ [globalKey]: 'global' });
    expect(h.resolvePersistedAccountEdition(globalKey, 'global')).toBe('global');
    expect(h.resolvePersistedAccountEdition(cnKey, 'cn')).toBe('cn');
  });

  it('exposes realm on saved account summaries in both authManager and authAccountVaultCore', () => {
    const globalKey = JSON.stringify(['global', 'user-global']);
    const cnKey = JSON.stringify(['cn', 'user-cn']);
    const vault: AuthAccountVault = {
      version: 2,
      activeAccountKey: globalKey,
      resources: {
        [globalKey]: {
          realm: 'global',
          refreshToken: 'rt-global',
          lastUsedAt: 200,
          metadata: {
            membershipId: 'user-global',
            passportId: 'pp-global',
            kind: 'personal',
            role: 'owner',
            orgId: null,
            email: 'g@example.test',
            displayName: 'Global User',
            avatarUrl: null,
            orgName: null,
            orgLogoUrl: null,
          },
        },
      },
      passports: {
        [JSON.stringify(['cn', 'pp-cn'])]: {
          realm: 'cn',
          passportId: 'pp-cn',
          accountRefreshToken: 'art-cn',
          memberships: [
            {
              membershipId: 'user-cn',
              passportId: 'pp-cn',
              kind: 'org',
              role: 'member',
              orgId: 'org-cn',
              email: 'c@example.test',
              displayName: 'CN User',
              avatarUrl: null,
              orgName: 'CN Org',
              orgLogoUrl: null,
            },
          ],
        },
      },
    };
    const h = createHarness({ vault });
    const managerAccounts = h.savedAccountSummaries(vault, globalKey);
    const coreSnapshot = listSavedAccountsFromVault(vault, globalKey, true);

    expect(managerAccounts.map((a: { accountKey: string; realm: AuthRegion }) => ({
      accountKey: a.accountKey,
      realm: a.realm,
    }))).toEqual([
      { accountKey: globalKey, realm: 'global' },
      { accountKey: cnKey, realm: 'cn' },
    ]);
    expect(coreSnapshot.accounts.map((a) => ({ accountKey: a.accountKey, realm: a.realm }))).toEqual([
      { accountKey: globalKey, realm: 'global' },
      { accountKey: cnKey, realm: 'cn' },
    ]);
  });
});
