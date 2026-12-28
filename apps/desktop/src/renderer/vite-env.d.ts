/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CINDY_AUTH_REGION: 'cn' | 'global' | 'dev';
  readonly VITE_ENDPOINT_MANIFEST_BASE_URL: string;
  readonly VITE_ENDPOINT_MANIFEST_PEER_BASE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

type BotToolsetContext = import('../shared/botRemoteCapabilities').BotToolsetContext;
type MekaReviewDesktopSubmitBridge = import('../shared/meka-review-submit.js').MekaReviewDesktopSubmitBridge;
type AgentProxyPrefPayload = import('../shared/agentProxyConfig').SshHostAgentProxyPref;
type AgentProxyTunnelStatePayload = import('../shared/agentProxyConfig').AgentProxyTunnelState;
type ModelAccessStatusPayload = import('../shared/modelAccess').ModelAccessStatus;
type AnalyticsSettingsPayload = import('../shared/analyticsSettings').AnalyticsSettingsPayload;
type StartupGateStallSnapshot = import('../shared/startupGateStall').StartupGateStallSnapshot;
type CustomProviderUpdateOptions =
  import('../shared/customProviderUpdate').CustomProviderUpdateOptions;
type CustomProviderUpdateResult =
  import('../shared/customProviderUpdate').CustomProviderUpdateResult;
type RsbWindowCommand = import('../shared/rightSidebarWindow').RsbWindowCommand;
type VoiceInputPowerStatePayload =
  import('../shared/voiceInputPowerIpc').VoiceInputPowerStatePayload;
type VoiceInputConnectionTestResult =
  import('../shared/voiceInputConnectionTest').VoiceInputConnectionTestResult;
type DesktopLoginAction = import('../shared/authIpc').DesktopLoginAction;
type DesktopLoginActionResult = import('../shared/authIpc').DesktopLoginActionResult;
type DesktopActiveOrgSplash = import('../shared/orgSplash').DesktopActiveOrgSplash;
type UtilityTextFailure = import('../shared/utilityTextResult').UtilityTextFailure;
type ProviderRoutingPayload = import('@cindy/model-providers').Provider['routing'];
type MakerSessionTreeSnapshot = import('@cindy/maker-core').SessionTreeSnapshot;
type BrowserBackendHealth = import('../shared/browserBackend').BrowserBackendHealth;
type BrowserBackendRecoveryResult = import('../shared/browserBackend').BrowserBackendRecoveryResult;
type BrowserBackendSourceReadAccess =
  import('../shared/browserBackend').BrowserBackendSourceReadAccess;
type DesktopAccountDeletionConfirmInput =
  import('../shared/authIpc').DesktopAccountDeletionConfirmInput;
type DesktopAccountDeletionAvailabilityResult =
  import('../shared/authIpc').DesktopAccountDeletionAvailabilityResult;
type DesktopAccountDeletionChallengeResult =
  import('../shared/authIpc').DesktopAccountDeletionChallengeResult;
type DesktopAccountDeletionConfirmResult =
  import('../shared/authIpc').DesktopAccountDeletionConfirmResult;
type DesktopAccountDeletionStatusResult =
  import('../shared/authIpc').DesktopAccountDeletionStatusResult;
type DesktopAccountSwitcherSnapshot = import('../shared/authIpc').DesktopAccountSwitcherSnapshot;
type DesktopContactChangeAvailability = import('../shared/authIpc').DesktopContactChangeAvailability;
type DesktopContactChangeCodeSent = import('../shared/authIpc').DesktopContactChangeCodeSent;
type DesktopContactChangeCompleted = import('../shared/authIpc').DesktopContactChangeCompleted;
type DesktopContactChangeResult<T> = import('../shared/authIpc').DesktopContactChangeResult<T>;
type DesktopContactChangeVerified = import('../shared/authIpc').DesktopContactChangeVerified;
type PendingRemotePrecreatedWorktree =
  import('../shared/remotePrecreatedWorktreeLedger').PendingRemotePrecreatedWorktree;
type PendingRemotePrecreatedWorktreeTarget =
  import('../shared/remotePrecreatedWorktreeLedger').PendingRemotePrecreatedWorktreeTarget;
type RemotePrecreatedWorktreeLedgerSnapshot =
  import('../shared/remotePrecreatedWorktreeLedger').RemotePrecreatedWorktreeLedgerSnapshot;
type RawReleaseNotesPayload = import('../shared/releaseNotesContent').RawReleaseNotes;
type CodexMicroGuardState = import('../shared/codexMicroGuard').CodexMicroGuardState;
type WorkLouderCodexSettingsPatch =
  import('../shared/workLouderCodex').WorkLouderCodexSettingsPatch;
type WorkLouderAccessoriesState = import('../shared/workLouderCodex').WorkLouderAccessoriesState;
type WorkLouderModel = import('../shared/workLouderCodex').WorkLouderModel;
type WorkLouderCodexRendererAction =
  import('../shared/workLouderCodex').WorkLouderCodexRendererAction;

interface NewMakerWorktreeBranchPreferenceSnapshot {
  baseRepo: string;
  sourceBranch: string;
  revision: number;
}

interface EnvCheckResult {
  claudeCode: { status: 'passed' | 'failed' | 'skipped'; path?: string; error?: string };
  codex: { status: 'passed' | 'failed' | 'skipped'; path?: string; error?: string };
  pi?: { status: 'passed' | 'failed' | 'skipped'; path?: string; error?: string };
  ripgrep?: { status: 'passed' | 'failed' | 'skipped'; error?: string };
  allPassed: boolean;
  platform: 'darwin' | 'win32' | 'linux';
}

type RemoteHostSnapshot = {
  config: {
    id: string;
    displayName?: string;
    hostname: string;
    port: number;
    user: string;
    authMethod: 'agent' | 'key';
    identityFileConfigured: boolean;
    identityFileName?: string;
    source: 'ssh-config' | 'manual';
    managedByCindy: boolean;
    managedAliasConflict?: boolean;
    deviceHost?: true;
  };
  status: import('@cindy/maker-remote-ssh').RemoteStatus;
  lastError?: string;
  authFailure?: import('@cindy/maker-remote-ssh').AuthFailureDetail;
  hostKeyMismatch?: import('@cindy/maker-remote-ssh').HostSnapshot['hostKeyMismatch'];
  lastAuthLabel?: string;
  statusChangedAt: number;
  autoConnect: boolean;
  agentProxy: AgentProxyPrefPayload | null;
  agentProxyTunnel: AgentProxyTunnelStatePayload | null;
  device?: import('../shared/sshAccess').SshHostDeviceLabel;
  hostKeyPinned?: true;
};
interface DeviceLinkDeviceInfo {
  cpuLabel?: string;
  memoryGb?: number;
  osVersion?: string;
  modelLabel?: string;
}

interface DeviceLinkDeviceView {
  deviceId: string;
  name: string;
  selfName?: string | null;
  deviceInfo?: DeviceLinkDeviceInfo | null;
  platform: string | null;
  app?: string;
  appVersion: string | null;
  lastSeenAt: string | null;
  online: boolean;
  busy: boolean;
  remoteControlEnabled: boolean;
  remoteDesktopEnabled?: boolean;
  controlEnabled: boolean;
  isSelf: boolean;
}

interface DeviceLinkConnectionIssuePayload {
  kind: 'auth-failed' | 'device-removed' | 'replaced' | 'too-many-connections' | 'version-mismatch' | 'unstable' | 'agent-net-relay-down';
  closeCode?: number;
  detail?: string;
  at: number;
  rejoinable?: true;
}

interface DeviceLinkPresenceSnapshot {
  deviceId: string;
  online: boolean;
  deviceName: string;
  selfName?: string | null;
  deviceInfo?: DeviceLinkDeviceInfo | null;
  platform: string;
  app?: string;
  appVersion: string;
  lastSeenAt: number;
  remoteControlEnabled: boolean;
  remoteDesktopEnabled?: boolean;
  busy: boolean;
}

interface SessionShareMekaPreview {
  present: boolean;
  status: 'bound' | 'unavailable';
  projectId: string | null;
  roleId: string | null;
  legacyRole: 'planner' | 'artist' | 'programmer' | 'tester' | null;
  projectName: string | null;
  roleName: string | null;
  reason:
    | 'none'
    | 'project-missing'
    | 'role-missing'
    | 'workspace-unresolved'
    | 'legacy-scope'
    | 'error';
}

interface DeviceLinkPeerLinkView {
  deviceId: string;
  encrypted?: boolean;
  path: 'direct' | 'relay';
  rttMs: number | null;
  open: boolean;
  sentAgoMs: number | null;
  receivedAgoMs: number | null;
}
interface DeviceLinkPeerLinksSnapshot {
  traffic?: import('../shared/deviceLinkIpc').LinkTrafficSnapshot;
  links: DeviceLinkPeerLinkView[];
  agentNetRoutes?: import('../shared/deviceLinkIpc').DeviceLinkAgentNetPeerRouteView[];
  providerShareRoutes?: import('../shared/deviceLinkIpc').DeviceLinkProviderShareRouteView[];
  relayProtocol?: 'agent-net' | 'device-link';
  relayTransport?: 'udp' | 'websocket';
  relayRttMs: number | null;
}

interface SessionSharePreview {
  title: string;
  agentKind: 'cc' | 'codex' | 'pi' | 'acp';
  providerId?: string | null;
  workspaceKind: 'project' | 'dialogue';
  originalWorkingDir: string | null;
  exportedAt: string;
  appVersion: string;
  fidelity: 'full' | 'partial' | 'db-only';
  messageCount: number;
  mediaCount: number;
  orcaWorkerCount: number;
  meka: SessionShareMekaPreview;
  hasAcpWorker?: boolean;
}

interface LocalSshKeyInfo {
  privateKeyPath: string;
  pubkeyPath: string;
  type: string;
  comment: string;
  fingerprintSha256: string | null;
  inAgent: boolean;
  mtimeIso: string | null;
}
type AgentFailureReason = 'agent_unavailable' | 'bad_passphrase' | 'no_such_file' | 'other';
type RemoteAgentKind = import('@cindy/maker-remote-ssh').RemoteAgentKind;
type RemoteAgentProbe = import('@cindy/maker-remote-ssh').ProbeResult;
type RemoteAgentInstallResult = import('@cindy/maker-remote-ssh').InstallResult;
type RemoteAgentInstallProgress = import('@cindy/maker-remote-ssh').InstallProgressEvent;

interface RemoteAgentInstallProgressPush {
  hostId: string;
  agentKind: RemoteAgentKind;
  event: RemoteAgentInstallProgress;
}

interface RemoteAgentSilentInstallStatusPush {
  hostId: string;
  agentKind: RemoteAgentKind;
  phase: 'started' | 'progress' | 'done' | 'failed';
  eventKind?: RemoteAgentInstallProgress['kind'];
  message?: string;
}

interface RemoteAgentCcMgrUpgradeAvailablePush {
  hostId: string;
  available: {
    currentVersion: string;
    availableVersion: string;
  } | null;
  agent: 'cc' | 'pi';
}

interface RemoteAgentExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
}

interface RemoteAgentOneShotResult extends RemoteAgentExecResult {
  durationMs: number;
}

type VoiceInputState = import('@cindy/voice-input-core').VoiceInputState;
type VoiceAudioTrace = import('@cindy/voice-input-core').AudioTrace;
type VoiceSpeechSegment = import('@cindy/voice-input-core').SpeechSegment;
type VoiceInputGlobalErrorCode =
  | 'empty'
  | 'unavailable'
  | 'unconfirmed'
  | 'permission'
  | 'appNotAllowed'
  | 'copiedToClipboard'
  | 'failed'
  | 'superseded';
type VoiceInputGlobalResult =
  { ok: true } | { ok: false; error: string; errorCode?: VoiceInputGlobalErrorCode };
type VoiceEditableRange = import('@cindy/voice-input-core').EditableRange;
type VoiceRefinementContext = import('@cindy/voice-input-core').DictationRefinementContext;
type VoiceInputDraftSource = import('@cindy/voice-input-core').VoiceInputDraftSource;
type VoiceInputRendererEvent = import('@cindy/voice-input-core').VoiceInputRendererEvent;
type VoiceInputDictionaryAdviceInput =
  import('@cindy/voice-input-core').DictationDictionaryAdviceInput;
type VoiceInputDictionaryLearningAction =
  import('@cindy/voice-input-core').DictationDictionaryLearningAction;
type VoiceInputSettingsData = import('../shared/voiceInputData').VoiceInputSettings;
type VoiceSpeakerFilterStatusData = import('../shared/voiceSpeakerFilter').VoiceSpeakerFilterStatus;
type VoiceSpeakerEnrollResultData = import('../shared/voiceSpeakerFilter').VoiceSpeakerEnrollResult;
type VoiceLocalAsrStatusData = import('../shared/voiceLocalAsr').VoiceLocalAsrStatus;
type VoiceInputSettingsPatchData = import('../shared/voiceInputData').VoiceInputSettingsPatch;
type VoiceInputHistoryEntryData = import('../shared/voiceInputData').VoiceInputHistoryEntry;
type VoiceInputDataSnapshot = import('../shared/voiceInputData').VoiceInputDataSnapshot;
type VoiceInputProviderKindData = import('../shared/voiceInputAsrProfiles').VoiceInputProviderKind;
type VoiceInputAsrModeData = import('../shared/voiceInputAsrProfiles').VoiceInputAsrMode;
type VoiceInputRefinerProviderKindData =
  import('../shared/voiceInputRefinerProfiles').VoiceInputRefinerProviderKind;
type VoiceInputRefinerTransportData =
  import('../shared/voiceInputRefinerProfiles').VoiceInputRefinerTransport;
type VoiceInputServiceModeData = 'cindy' | 'byok';
type VoiceInputModelSelectionResultData = {
  selection: {
    serviceMode: VoiceInputServiceModeData;
    serviceModeConfigured: boolean;
    asrProvider: VoiceInputProviderKindData;
    asrProviderChain: VoiceInputProviderKindData[];
    asrProviderChainSource: 'default' | 'configured';
    customAsr?: {
      protocol: 'openai-realtime' | 'qwen-realtime';
      websocketUrl: string;
      model: string;
    };
    refinerProvider: VoiceInputRefinerProviderKindData;
    refinerModel?: string;
    refinerProviderChain: VoiceInputRefinerProviderKindData[];
    refinerProviderChainSource: 'default' | 'configured';
    configPath: string;
  };
  defaultAsrProvider?: VoiceInputProviderKindData;
  asrProfiles: Array<{
    id: VoiceInputProviderKindData;
    model: string;
    displayName?: string;
    source?: 'cindy' | 'byok' | 'local';
    mode: VoiceInputAsrModeData;
    auth: 'api-key' | 'codex' | 'local';
    pricing?: { unit: 'audio-second'; usd: number } | { unit: 'audio-minute'; usd: number };
  }>;
  refinerProfiles: Array<{
    id: VoiceInputRefinerProviderKindData;
    model: string;
    transport: VoiceInputRefinerTransportData;
    auth: 'api-key' | 'codex';
  }>;
  readiness: {
    ok: boolean;
    provider: VoiceInputProviderKindData;
    providerModel: string;
    auth: 'api-key' | 'codex' | 'local';
    settingsTab: 'api-keys' | 'connections' | 'providers';
    error?: string;
    failureReason?:
      'custom-asr-config-missing' | 'custom-asr-key-missing' | 'codex-realtime-unsupported';
  };
  customAsrApiKeyConfigured: boolean;
};
type LocalThemeOpenDirResult = import('../shared/local-themes').LocalThemeOpenDirResult;
type LocalThemesResult = import('../shared/local-themes').LocalThemesResult;
type LocalThemeWriteRequest = import('../shared/local-themes').LocalThemeWriteRequest;
type LocalThemeWriteResult = import('../shared/local-themes').LocalThemeWriteResult;
type ImDefaultSettingsPatch = import('../shared/imDefaultSettings').ImDefaultSettingsPatch;
type ImDefaultSettingsState = import('../shared/imDefaultSettings').ImDefaultSettingsState;
type ImDefaultSettingsChannel = import('../shared/imDefaultSettings').ImDefaultSettingsChannel;
type SubagentModelSettingsPatch =
  import('../shared/subagentModelSettings').SubagentModelSettingsPatch;
type SubagentModelSettingsState =
  import('../shared/subagentModelSettings').SubagentModelSettingsState;
type SubagentModelSettingsWriteResult =
  import('../shared/subagentModelSettings').SubagentModelSettingsWriteResult;
type AuxiliaryModelSettingsPatch =
  import('../shared/auxiliaryModelSettings').AuxiliaryModelSettingsPatch;
type AuxiliaryModelSettingsState =
  import('../shared/auxiliaryModelSettings').AuxiliaryModelSettingsState;
type AuxiliaryModelHealth = import('../shared/auxiliaryModelHealth').AuxiliaryModelHealth;

type AgentResourceProcessPriority = 'normal' | 'low' | 'lowest';
type AgentResourceSettingsWire = {
  maxConcurrentCommands: number;
  processPriority: AgentResourceProcessPriority;
  capToolchainThreads: boolean;
  isCustomized: boolean;
  customizedKeys: string[];
  defaults: {
    maxConcurrentCommands: number;
    processPriority: AgentResourceProcessPriority;
    capToolchainThreads: boolean;
  };
};

interface VoiceInputShortcut {
  trigger?: 'keyboard' | 'modifier';
  code: string;
  key: string;
  modifiers: {
    meta: boolean;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    fn: boolean;
  };
}

interface ComputerDriverStatus {
  installed: boolean;
  executablePath: string | null;
  version: string | null;
  daemonRunning: boolean;
  daemonStatus?: string;
  doctor?: unknown;
  permissions?: unknown;
  permissionState?: ComputerDriverPermissionState;
  installCommand: string;
  docsUrl: string;
  error?: string;
}

interface ComputerDriverStatusOptions {
  refreshPermissionGuide?: boolean;
  includeDoctor?: boolean;
  forcePermissionProbe?: boolean;
  skipPermissionProbe?: boolean;
  freshPermissionProbe?: boolean;
  bypassPermissionProbeCache?: boolean;
  passivePermissionProbeOnly?: boolean;
}

type ComputerDriverPermissionPlatform = 'macos' | 'windows' | 'linux' | 'unsupported';
type ComputerDriverPermissionStatus = 'granted' | 'missing' | 'unknown' | 'not_required';
type ComputerDriverPermissionGrant = 'granted' | 'missing' | 'unknown' | 'not_required';

interface ComputerDriverPermissionState {
  platform: ComputerDriverPermissionPlatform;
  required: boolean;
  status: ComputerDriverPermissionStatus;
  accessibility?: ComputerDriverPermissionGrant;
  screenRecording?: ComputerDriverPermissionGrant;
  screenRecordingCapturable?: ComputerDriverPermissionGrant;
  source?: string;
  reason?: string;
  canGrant: boolean;
}

interface ComputerDriverInstallResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: ComputerDriverStatus;
  updateSource?: 'background' | 'status-only';
}

type ComputerDriverPermissionGrantResult = ComputerDriverInstallResult & { continueToScreenRecording?: boolean };

interface ComputerDriverUpdateCheck {
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  updating: boolean;
  updatingInBackground?: true;
  checkStatus?: 'success' | 'error';
  checkedAt?: number;
  checkError?: { kind: 'rate_limited' | 'network' };
  autoUpdated?: { fromVersion: string; version: string; at: number; permissionsNeedAttention: boolean };
}

interface ComputerDriverUpdateProgress {
  phase: 'downloading' | 'installing' | 'done';
  downloadedBytes: number | null;
  totalBytes: number | null;
  background?: true;
  download?: import('../shared/downloadProgress').DownloadProgress;
}

interface BinaryDownloadProgressPayload {
  progress: number;
  speed?: string;
  downloaded?: string;
  total?: string;
  failed?: boolean;
  error?: string;
  step?: 1 | 2 | 3;
  totalSteps?: 2 | 3;
  reset?: boolean;
  vendor?: 'claude' | 'codex' | 'pi';
  download?: import('../shared/downloadProgress').DownloadProgress;
}

interface AppUpdateProgressPayload {
  progress: number;
  received: number;
  total: number;
  speed?: string;
  failed?: boolean;
  error?: string;
  download?: import('../shared/downloadProgress').DownloadProgress;
}

interface AuthUser {
  id: string;
  name: string;
  avatar: string | null;
  email: string | null;
  defaultModel: string;
  defaultEffort: string;
  membershipKind: 'personal' | 'org';
  membershipRole: 'owner' | 'admin' | 'member';
  orgId: string | null;
  orgName: string | null;
  orgSlug: string | null;
  orgLogoUrl: string | null;
  tapdbChargeAlias?: string;
  tapdbUsageAlias?: string;
  passportId: string;
}

type GoogleAuthStatus = 'not_connected' | 'connecting' | 'connected' | 'reconnect_required';

type FeishuBotStatus = 'idle' | 'testing' | 'connected' | 'reconnecting' | 'conflict' | 'error';

type DiscordBotTransportStatus =
  | { kind: 'idle' }
  | { kind: 'connecting' }
  | { kind: 'connected'; appId: string }
  | { kind: 'conflict'; appId: string }
  | { kind: 'error'; reason: string };

interface TelegramBotBehavior {
  emojiReactions: 'off' | 'minimal' | 'expressive';
  replyQuoteGroup: 'off' | 'first' | 'all';
  replyQuoteDm: 'off' | 'first';
}

type TelegramBotTransportStatus =
  | { kind: 'idle' }
  | { kind: 'connecting' }
  | { kind: 'connected'; appId: string }
  | { kind: 'conflict'; appId: string }
  | { kind: 'offline'; appId: string }
  | { kind: 'error'; reason: string; code?: TelegramBotErrorCode };

type TelegramBotErrorCode = 'invalid-token' | 'provider-api' | 'network' | 'secret-unavailable';

type DingTalkBotTransportStatus = DiscordBotTransportStatus;
type WecomBotTransportStatus =
  | { kind: 'idle' }
  | { kind: 'connecting' }
  | { kind: 'connected'; appId: string }
  | { kind: 'conflict'; appId: string }
  | { kind: 'error'; reason: string };

type WechatBotPhase =
  | 'disconnected'
  | 'authorizing'
  | 'waiting_confirmation'
  | 'connected'
  | 'reconnecting'
  | 'needs_reauth'
  | 'disabled_by_policy'
  | 'error';

interface WechatBotState {
  phase: WechatBotPhase;
  bound: boolean;
  connectedAt?: number;
  lastInboundAt?: number;
  queuedTasks: number;
  errorCode?: string;
}

interface WechatChannelSettingsState {
  version: 1;
  workingDir: string | null;
  workingDirAvailable: boolean;
  companionBotId?: string;
}

type DiscordBotChannelAccess = import('../shared/botImConnection').BotImDiscordChannelAccess;
type DiscordBotChannelPermissions = {
  view: boolean;
  send: boolean;
  readHistory: boolean;
  embed: boolean;
  attachFiles: boolean;
  sendInThreads: boolean;
};
type DiscordBotChannelListing = {
  status: DiscordBotTransportStatus;
  guilds: Array<{
    id: string;
    name: string;
    channels: Array<{ id: string; name: string; permissions: DiscordBotChannelPermissions }>;
  }>;
};

type DiscordBotSessionAuthCheckResult = {
  ok: boolean;
  missing: 'gateway-key' | 'agent-oauth' | 'provider-key' | 'provider-disconnected' | null;
  agentKind: 'claude-code' | 'codex' | 'pi';
  model: string;
  providerId: string | null;
  providerLabel: string | null;
};

interface FeishuBotRegistrationBeginResult {
  ok: boolean;
  deviceCode?: string;
  userCode?: string;
  verificationUrl?: string;
  expiresIn?: number;
  interval?: number;
  runId?: number;
  error?: string;
}

interface FeishuBotRegistrationStatusPayload {
  status: 'pending' | 'success' | 'expired' | 'cancelled' | 'error';
  runId?: number;
  appId?: string;
  ownerOpenId?: string | null;
  verdict?: 'connected' | 'conflict' | 'error' | 'pending';
  error?: string;
}

interface WecomBotRegistrationBeginResult {
  ok: boolean;
  scode?: string;
  verificationUrl?: string;
  qrPageUrl?: string;
  expiresIn?: number;
  runId?: number;
  error?: string;
}

interface WecomBotRegistrationStatusPayload {
  status: 'pending' | 'scanned' | 'success' | 'expired' | 'cancelled' | 'error';
  runId?: number;
  error?: string;
}

interface AuthStateChangePayload {
  user: AuthUser | null;
  mode: 'signed-out' | 'local' | 'cloud';
  dataOwnerId: string | null;
  ownerGeneration: number;
  ownerBoundaryPending?: boolean;
  canEnterApp: boolean;
  isAuthenticated: boolean;
  isCanary: boolean;
  deviceId: string;
  hasAccountDeletionReceipt: boolean;
  accountDeletionRestored: boolean;
  credentialStoreUnavailable?: boolean;
  edition: 'cn' | 'global' | 'dev';
  recoveringSession?: boolean;
}

type AuthSessionExpiredReason =
  | 'replaced-elsewhere'
  | 'expired'
  | 'device-mismatch'
  | 'account-unavailable'
  | 'credential-lost'
  | 'unknown';

interface AuthSessionExpiredPayload {
  message: string;
  reason?: AuthSessionExpiredReason;
}

interface CorruptionRestoredPayload {
  source: 'clean' | 'iso';
  backupMtime: string;
}

interface SchemaDriftWarningPayload {
  driftedFiles: string[];
}

interface OrcaTeamRecord {
  id: string;
  leadSessionId: string;
  status: 'active' | 'completed' | 'cancelled' | 'failed';
  workerPermissionMode: 'auto' | 'bypassPermissions';
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface OrcaWorkerRecord {
  id: string;
  teamId: string;
  leadSessionId: string;
  sessionId: string;
  status: 'idle' | 'running' | 'done' | 'error';
  label: string | null;
  worktreeBranch: string | null;
  role: string;
  focused: boolean;
  idleSince: string | null;
  createdAt: string;
  updatedAt: string;
  session: {
    id: string;
    title: string;
    agentKind: 'claude-code' | 'codex' | 'pi';
    workingDir: string;
    remoteHostId?: string | null;
    model: string;
    effort: string;
    permissionMode: string;
    fastMode: boolean | 'ultrafast';
    sdkSessionId?: string;
    agentDeviceId?: string | null;
  };
}

interface CodexAuthState {
  authenticated: boolean;
  identity?: string;
  expiresAt?: number;
  errorReason?: string;
  authSource?: 'oauth' | 'api-key';
  oauthWritesBlocked?: boolean;
  credentialScope?: 'system-shared' | 'instance-isolated' | 'unknown';
  credentialDiagnostics?: {
    linkType: 'symlink' | 'hardlink' | 'file' | 'missing' | 'dangling-symlink' | 'unknown';
    healthy: boolean;
    devReadOnly: boolean;
    systemAuthMtimeMs?: number;
    systemAuthLinkCount?: number;
    orphanRepair?: 'none' | 'relinked' | 'failed';
  };
  recoveryRequiredReason?: string;
}

interface CodexOAuthProgressPayload {
  phase: 'downloading' | 'extracting' | 'ready' | 'login-pending' | 'login-error';
  received?: number;
  total?: number;
  detail?: string;
}

interface CodexEventPayload {
  sessionId: string;
  event: {
    type: string;
    text?: string;
    delta?: string;
    message?: string;
    [key: string]: unknown;
  };
}

interface CodexUsageSnapshot {
  day: string;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheCreationTokens?: number;
  total: number;
}

interface CCAgentStreamEvent {
  sessionId: string;
  turnOrigin?: import('@cindy/maker-core').SendOrigin;
  type:
    | 'text'
    | 'tool_use'
    | 'tool_result'
    | 'tool_result_full'
    | 'agent_task_update'
    | 'status'
    | 'done'
    | 'error'
    | 'permission_request'
    | 'permission_dismissed'
    | 'ask_user_question'
    | 'plan_review'
    | 'thinking'
    | 'compact_boundary';
  data: unknown;
  source?: 'claude-code' | 'codex' | 'pi';
  agentMeta?: import('@/lib/ccAgent.types').AgentMeta;
  turnContinuationId?: number;
  hostTurn?: { runtime: string; seq: number };
  turnScope?: 'turn' | 'background';
  persistId?: string;
  resolvedContent?: string;
}

interface CCAgentThinkingPayload {
  sessionId: string;
  type: 'thinking';
  data:
    | { stage: 'start'; blockId: string; startedAt: number }
    | { stage: 'delta'; blockId: string; text: string }
    | { stage: 'final'; blockId: string; text: string; durationMs: number }
    | { stage: 'redacted'; blockId: string };
}

interface CCAgentPermissionRequestPayload {
  sourceDescription?: string;
  sessionId: string;
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  title?: string;
  displayName?: string;
  description?: string;
  suggestions?: unknown[];
  sharedProviderTrust?: { ownerName: string; providerLabel?: string };
  autoReviewUnavailable?: boolean;
  autoReviewQuotaExhausted?: boolean;
  autoReviewReason?: string;
}

interface CCAgentPermissionResult {
  behavior: 'allow' | 'deny';
  message?: string;
  updatedPermissions?: unknown[];
  decisionClassification?: string;
}

interface CCAgentPermissionDismissedPayload {
  sessionId: string;
  requestId: string;
  reason:
    'mode_changed_to_bypassPermissions' | 'mode_changed_to_acceptEdits' | 'mode_changed_to_plan';
  resolvedAs: 'allow' | 'deny';
}

interface CCAgentStatusUpdate {
  sessionId: string;
  status: string;
  tokenUsage: number;
  costUsd?: number;
  contextTokens: number;
  contextWindow: number;
  contextSnapshotAuthoritative?: boolean;
  outputTokens?: number;
  generationDurationMs?: number;
  generationActive?: boolean;
  generationReliable?: boolean;
  tokenSpeed?: import('@cindy/maker-shared/usage-format').TokenSpeedSnapshot;
  isRunning: boolean;
  manualCompact?: boolean;
  turnContinuationId?: number;
  skipTurnReset?: boolean;
}

interface CCAgentUserMessagePersistedPayload {
  sessionId: string;
  pendingId: string;
  message: import('@/lib/ccAgent.types').Message | null;
  error?: string;
}

interface CCAgentAskUserQuestionOption {
  label: string;
  description?: string;
  preview?: string;
}

interface CCAgentAskUserQuestionItem {
  id?: string;
  question: string;
  header?: string;
  options?: CCAgentAskUserQuestionOption[];
  multiSelect?: boolean;
}

interface CCAgentAskUserQuestionPayload {
  sessionId: string;
  requestId: string;
  questions: CCAgentAskUserQuestionItem[];
}

interface CCAgentAnswerUserQuestionParams {
  sessionId: string;
  requestId: string;
  answers: Record<string, string>;
}

interface CCAgentPlanReviewPayload {
  sessionId: string;
  requestId: string;
  plan: string;
  planFilePath: string;
}

interface CCAgentPlanReviewResponseParams {
  sessionId: string;
  requestId: string;
  approved: boolean;
  feedback?: string;
  latestPlan?: string;
}

interface CCAgentWritePlanFileParams {
  requestId: string;
  planFilePath: string;
  content: string;
}

interface CCAgentSdkSessionIdPayload {
  sessionId: string;
  sdkSessionId: string;
}

interface RewindFilesResultPayload {
  queuedBatchMessages?: { clientId: string; content: string }[];
  canRewind: boolean;
  conversationOnly?: boolean;
  gitSafetyDisabled?: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
}

interface UpdateStatusPayload {
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'superseding' | 'error';
  version?: string;
  progress?: number;
  errorCode?: string;
}

interface AutoUpdateWindowPayload {
  startHour: number;
  durationHours: number;
}

interface AutoUpdateSettingsPayload {
  autoRelaunchOnIdle: boolean;
  autoUpdateWindow?: AutoUpdateWindowPayload | null;
  isCustomized?: boolean;
  defaultAutoRelaunchOnIdle?: boolean;
  defaultAutoUpdateWindow?: AutoUpdateWindowPayload | null;
  scheduledRelaunch?: { hour: number; weekdays: number[] } | null;
  unattendedInstallSupported?: boolean;
  timeZone?: string;
}

type CrossAgentMigrationKind = 'agents-md' | 'agents' | 'hooks' | 'mcp';
type CrossAgentDirection = 'to-claude' | 'to-codex';
type CrossAgentStepStatus = 'pending' | 'running' | 'success' | 'skipped' | 'failed';

interface CrossAgentMigrationItem {
  id: string;
  kind: CrossAgentMigrationKind;
  direction: CrossAgentDirection;
  label: string;
  source: string;
  target: string;
  subItems?: { name: string; sourcePath: string; targetPath: string }[];
}

interface CrossAgentStepEvent {
  itemId: string;
  status: CrossAgentStepStatus;
  detail?: string;
}

interface PluginListItem {
  available?: boolean;
  id: string;
  name: string;
  description: string;
  source: 'builtin' | 'hub' | 'local';
  essential: boolean;
  effectiveEnabled: boolean;
  productDefaultEnabled: boolean;
  projectOverride?: { enabled: boolean; workingDir: string } | null;
  userOverride?: { enabled: boolean } | null;
  globalOverride?: { enabled: boolean } | null;
}

interface PluginEnableState {
  effectiveEnabled: boolean;
  productDefaultEnabled: boolean;
  projectOverride?: { enabled: boolean; workingDir: string } | null;
  userOverride?: { enabled: boolean } | null;
  globalOverride?: { enabled: boolean } | null;
  collabWorkspaceKind?: 'project' | 'dialogue';
}

interface PluginEnableUpdateResult {
  codexMcpRefreshed: boolean;
}

interface BrowserAvailability {
  detected: boolean;
  browserKind: string | null;
  executablePath: string | null;
  snapPackaged?: boolean;
}

type AndroidMcpErrorCode =
  | 'ADB_NOT_FOUND'
  | 'NO_DEVICE'
  | 'MULTIPLE_DEVICES'
  | 'DEVICE_UNAUTHORIZED'
  | 'DEVICE_OFFLINE'
  | 'UI_DUMP_FAILED'
  | 'SCREENSHOT_FAILED'
  | 'INVALID_NODE'
  | 'ANDROID_DRIVER_ERROR';

type AndroidAdbPathSource = 'custom' | 'env' | 'prepared' | 'bundled' | 'sdk' | 'path' | 'fallback';

interface AndroidConnectedDevice {
  device_serial: string;
  state: string;
  product?: string;
  model?: string;
  device?: string;
  transport_id?: string;
  usb?: string;
}

interface AndroidAdbPreparationState {
  supported: boolean;
  ready: boolean;
  platform: string;
  path: string | null;
  source: AndroidAdbPathSource | null;
  error?: string;
}

interface AndroidStatusSummary {
  adb_available: boolean;
  adb_path: string | null;
  adb_path_source?: AndroidAdbPathSource | null;
  adb_preparation?: AndroidAdbPreparationState;
  version: string | null;
  devices: AndroidConnectedDevice[];
  default_device_serial?: string | null;
  configured_default_device_serial?: string | null;
  issue?: AndroidMcpErrorCode | null;
  error?: string;
}

interface AndroidAutomationSettings {
  defaultDeviceSerial: string | null;
  adbPathOverride: string | null;
}

interface AndroidAutomationConfigState {
  value: AndroidAutomationSettings;
  isCustomized: boolean;
  defaults: AndroidAutomationSettings;
  customizedKeys: string[];
}

interface ProjectAutomationConsent {
  workingDir: string;
  consentedAt: number;
  configHash: string;
}

interface ProjectAutomationReconcileResult {
  workingDir: string;
  inserted: number;
  updated: number;
  deleted: number;
  skipped: 'no-file' | 'parse-error' | null;
  pendingImport?: ProjectAutomationImport;
}

interface ProjectAutomationImport {
  workingDir: string;
  configHash: string;
  schedules: Array<Record<string, unknown>>;
  removedNames: string[];
}

type ProjectAutomationEvent = {
  type: 'reconciled';
  workingDir: string;
  inserted: number;
  updated: number;
  deleted: number;
  isFirstTime: boolean;
  hashChanged: boolean;
} | { type: 'import-required'; pendingImport: ProjectAutomationImport };

type ApplicationMenuCommand = import('../shared/applicationMenuCommands').ApplicationMenuCommand;
type ApplicationMenuLocale = import('../shared/locale').SupportedLocale;
type AgentIslandDisplayOption = import('../shared/agentIsland').AgentIslandDisplayOption;
type AgentIslandDisplayTarget = import('../shared/agentIsland').AgentIslandDisplayTarget;
type AgentIslandMascotSkin = import('../shared/agentIsland').AgentIslandMascotSkin;
type AgentIslandSoundChoice = import('../shared/agentIsland').AgentIslandSoundChoice;
type AgentIslandSoundSettings = import('../shared/agentIsland').AgentIslandSoundSettings;
type AgentIslandSessionActivity = import('../shared/agentIsland').AgentIslandSessionActivity;
type AgentIslandRemoteSessionInput = import('../shared/agentIsland').AgentIslandRemoteSessionInput;

interface GoalStatusPayload {
  sessionId: string;
  status: 'active' | 'paused' | 'blocked' | 'complete' | 'budgetLimited' | 'usageLimited';
  objective: string;
  turnsUsed: number;
  tokensUsed: number;
  maxTurns: number | null;
  noProgressLimit: number | null;
  budgetTokens: number | null;
  usageResetAt: number | null;
  startedAt: number;
  lastReason: string | null;
  waitingSince?: number | null;
}

type ElectronLocalDbSessionListOptions = {
  before?: { updatedAt: number; id: string };
  includePinned?: boolean;
  fresh?: boolean;
  usageHistory?: boolean;
};
type ElectronLocalDbSessionListRegularOptions = Omit<
  ElectronLocalDbSessionListOptions,
  'usageHistory'
> & {
  usageHistory?: false | undefined;
};
type ElectronLocalDbSessionListUsageOptions = Omit<
  ElectronLocalDbSessionListOptions,
  'usageHistory'
> & {
  usageHistory: true;
};

interface ElectronAPI {
  workerPrefsOwnerScopeKey: (ownerId: string) => string;
  orcaSuggestWorkerLabels: (roles: readonly string[]) => Promise<import('../shared/orcaWorkerLabelSuggestion').OrcaWorkerLabelSuggestions>;
  orcaSavedTeams: {
    get: (owner: import('@cindy/maker-shared/orca-saved-teams').OrcaSavedTeamsOwner) =>
      Promise<import('@cindy/maker-shared/orca-saved-teams').OrcaSavedTeamsReadResult>;
    apply: (owner: import('@cindy/maker-shared/orca-saved-teams').OrcaSavedTeamsOwner,
      operation: import('@cindy/maker-shared/orca-saved-teams').OrcaSavedTeamsMutation) =>
      Promise<import('@cindy/maker-shared/orca-saved-teams').OrcaSavedTeamsApplyResult>;
    onChanged: (listener: () => void) => () => void;
  };

  hostClientMode?: boolean;
  firstServiceConnection?: boolean;
  unattendedService?: {
    readonly active: boolean;
    openAssistant(): Promise<'opened' | 'unavailable'>;
  };
  readonly mcpAppRetentionV2?: boolean;
  hostConnection?: import('@cindy/maker-shared/host-event-stream').HostConnectionApi;
  performanceTrace: import('../shared/performanceTrace').PerformanceTraceAPI;
  localAgent: import('../shared/localAgent').LocalAgentSettingsApi;
  mainConfirmation?: import('../shared/mainConfirmation').MainConfirmationApi;
  botMarket: import('../shared/botMarket').BotMarketApi;
  companionImport: import('@cindy/maker-shared/companion-import').CompanionImportApi;
  modelFavoritesHost: import('../shared/modelFavoritesSync').ModelFavoritesHostApi;
  setupMigration: import('../shared/setupMigration').SetupMigrationApi;
  platform: string;
  supportsBetaUpdateChannel?: boolean;
  windowBackdropMaterial: import('../shared/windowBackdrop').WindowsBackdropMaterial;
  gpuFallback?: boolean;
  onSoftwareCompositingChanged?: (listener: (software: boolean) => void) => () => void;
  onWindowBackdropMaterialChanged?: (
    cb: (material: import('../shared/windowBackdrop').WindowsBackdropMaterial) => void,
  ) => () => void;
  osRelease: string;
  macPermissionAppName?: string;
  appVersion: string;
  getArm64Translation?: () => Promise<boolean>;
  clientEndpoints: { websiteUrl: string };
  appDisplayVersion: string;
  appDisplayVersionDetail: string;
  preferredSystemLocale: ApplicationMenuLocale;
  restoreDisplayLanguage?: (legacy: import('../shared/locale').LocalePreference | null) => Promise<import('../shared/locale').LocalePreference | null>;
  saveDisplayLanguage?: (preference: import('../shared/locale').LocalePreference, onlyIfUnset?: boolean) => Promise<boolean>;
  onLocaleChanged?: (
    cb: (locale: import('../shared/locale').SupportedLocale) => void,
  ) => () => void;
  getDeviceId: () => Promise<string>;
  windowMinimize: () => void;
  windowMaximize: () => void;
  onWindowMaximizedChange?: (callback: (isMaximized: boolean) => void) => () => void;
  getWindowMaximizedState?: () => Promise<boolean>;
  windowSidebarExpansion?: (width: number, shrink?: number, adopt?: boolean, scope?: 'default' | 'partner' | 'group', scopeOnly?: boolean) => Promise<number | void>;
  onSidebarWindowUserResize?: (callback: () => void) => () => void;
  windowExitFullscreen: () => void;
  windowClose: (once?: 'quit' | 'tray' | 'minimize') => void;
  setForegroundLightboxOpen?: (layerId: number, open: boolean) => void;
  windowDragMoveStart: () => void;
  windowDragMoveStop: () => void;
  windowCloseSelf: () => void;
  anySessionInTurn: () => Promise<boolean>;
  pageZoomIn: () => Promise<{ ok: true; zoomFactor: number }>;
  pageZoomOut: () => Promise<{ ok: true; zoomFactor: number }>;
  pageZoomReset: () => Promise<{ ok: true; zoomFactor: number }>;
  accessibilitySupport: import('../shared/accessibilitySupport').AccessibilitySupportBridge;
  liveScreenEmbed?: import('../shared/remoteDesktopViewer').LiveScreenEmbedBridge;
  liveScreenRelay?: import('../shared/liveScreenView').LiveScreenRelayBridge;
  appPreferenceControl?: import('../shared/appPreferenceControl').AppPreferenceControlBridge;
  appearanceSettings: {
    loadPluginFont?: (role: string) => Promise<{ family: string; bytes: ArrayBuffer }>;
    onWallpaperPlaylistChanged: (listener: () => void) => () => void;
    wallpaperPlaylist: (action: import('../shared/wallpaperPlaylist').PlaylistAction) => Promise<import('../shared/wallpaperPlaylist').WallpaperPlaylist>;
    importWallpaper: () => Promise<import('../shared/appearanceSettings').AppearanceSettings | null>;
    ensureWallpaperVideo?: (id: import('../shared/appearanceSettings').WallpaperId) => Promise<string | null>;
    ensureWallpaperImage?: (id: import('../shared/appearanceSettings').WallpaperId) => Promise<string | null>;
    onWallpaperDownloadProgress?: (callback: (progress: import('../shared/appearanceSettings').WallpaperDownloadProgress) => void) => () => void;
    removeWallpaper: () => Promise<import('../shared/appearanceSettings').AppearanceSettings>;
    getSync: () => import('../shared/appearanceSettings').AppearanceSettings | null;
    get: () => Promise<unknown>;
    setPatch: (
      patch: Partial<import('../shared/appearanceSettings').AppearanceSettings>,
    ) => Promise<import('../shared/appearanceSettings').AppearanceSettings>;
    reset: () => Promise<import('../shared/appearanceSettings').AppearanceSettings>;
    selectTheme?: (selection: import('../shared/appearanceDefinition').ThemeSelection | null) => Promise<import('../shared/appearanceSettings').AppearanceSettings>;
    resetFields?: (fields: string[]) => Promise<import('../shared/appearanceSettings').AppearanceSettings>;
    onChanged: (
      callback: (settings: import('../shared/appearanceSettings').AppearanceSettings) => void,
    ) => () => void;
  };
  openSettingsNavigation?: (tab: import('@cindy/maker-shared/settings-tabs').VisibleSettingsTab) => Promise<{ ok: true; deviceId: string }>;
  companionWallpapers?: {
    getSync: () => import('../shared/companionWallpapers').CompanionWallpaperMap;
    get: () => Promise<import('../shared/companionWallpapers').CompanionWallpaperMap>;
    setPatch: (
      key: string,
      patch: import('../shared/companionWallpapers').CompanionWallpaperPatch,
    ) => Promise<import('../shared/companionWallpapers').CompanionWallpaperMap>;
    reset: (
      key: string,
    ) => Promise<import('../shared/companionWallpapers').CompanionWallpaperMap>;
    importWallpaper: (
      key: string,
    ) => Promise<import('../shared/companionWallpapers').CompanionWallpaperMap | null>;
    removeWallpaper: (
      key: string,
    ) => Promise<import('../shared/companionWallpapers').CompanionWallpaperMap>;
    deleteEntry: (key: string) => Promise<void>;
    onChanged: (
      callback: (map: import('../shared/companionWallpapers').CompanionWallpaperMap) => void,
    ) => () => void;
  };
  onApplicationMenuCommand: (callback: (command: ApplicationMenuCommand) => void) => () => void;
  setApplicationMenuLocale: (locale: ApplicationMenuLocale) => Promise<{ ok: true }>;
  setClassicalReplyStyle: (style: string) => Promise<{ ok: true }>;
  billing: import('../shared/billing').BillingRendererApi;
  cloudSettings?: import('../shared/cloudSettingsClient').CloudSettingsRendererApi;
  cloudLoginWindow?: import('../shared/cloudLoginWindow').CloudLoginWindowApi;
  hostSettings?: import('../shared/hostSettings').HostSettingsRendererApi;

  onSystemTransientNetworkError: (
    callback: (payload: { code: string; address?: string; port?: number }) => void,
  ) => () => void;

  logToMain: (
    level: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal',
    scope: string,
    msg: string,
  ) => void;

  reportStartupGateStall?: (snapshot: StartupGateStallSnapshot) => void;

  cindyFiles: {
    open: (request: import('../shared/cindyFile').CindyFileOpenRequest) => Promise<import('../shared/cindyFile').CindyFileOpenResult>;
  };

  localThemes: {
    listSync: () => LocalThemesResult;
    list: () => Promise<LocalThemesResult>;
    whenReady?: () => Promise<void>;
    write: (req: LocalThemeWriteRequest) => Promise<LocalThemeWriteResult>;
    openDir: () => Promise<LocalThemeOpenDirResult>;
    importExternal: () => Promise<import('../shared/theme-import/types').LocalThemeImportResult>;
    onChanged: (cb: (payload: LocalThemesResult) => void) => () => void;
  };

  terminal: import('../shared/terminal-bridge').TerminalBridge;

  appShortcuts: {
    getState: () => {
      overrides: import('../shared/appShortcuts').AppShortcutOverrides;
      platform: string;
      linuxX11?: boolean;
      globalFailures?: unknown;
      waylandGlobalShortcuts?: import('../shared/waylandGlobalShortcuts').WaylandGlobalShortcutsStatus;
    };
    configureWaylandGlobalShortcuts?: () => Promise<
      import('../shared/waylandGlobalShortcuts').WaylandGlobalShortcutsConfigureResult
    >;
    setOverride: (
      id: import('../shared/appShortcuts').AppShortcutId,
      combo: import('../shared/appShortcuts').AppShortcutCombo | null,
    ) => Promise<{ overrides: import('../shared/appShortcuts').AppShortcutOverrides }>;
    clearOverride: (
      id: import('../shared/appShortcuts').AppShortcutId,
    ) => Promise<{ overrides: import('../shared/appShortcuts').AppShortcutOverrides }>;
    resetAll: () => Promise<{ overrides: import('../shared/appShortcuts').AppShortcutOverrides }>;
    setRecording: (active: boolean) => void;
    onChanged: (
      callback: (payload: {
        overrides: import('../shared/appShortcuts').AppShortcutOverrides;
        globalFailures?: unknown;
        waylandGlobalShortcuts?: import('../shared/waylandGlobalShortcuts').WaylandGlobalShortcutsStatus;
      }) => void,
    ) => () => void;
  };

  layout: {
    getStateSync: () => { layout: import('../shared/layoutTree').Layout };
    set: (
      layout: import('../shared/layoutTree').Layout,
    ) => Promise<{ layout: import('../shared/layoutTree').Layout; persisted: boolean }>;
    reset: (tabGroupResetToken?: string) => Promise<{
      layout: import('../shared/layoutTree').Layout;
      persisted: boolean;
    }>;
    onChanged: (
      callback: (payload: { layout: import('../shared/layoutTree').Layout; tabGroupResetToken?: string }) => void,
    ) => () => void;
  };

  modelGroups: {
    commit: (decisionId: string) => Promise<boolean>;
    get: (options?: import('../shared/modelGroups').ModelGroupGetOptions) => Promise<import('../shared/modelGroups').ModelGroupsConfig>;
    set: (config: import('../shared/modelGroups').ModelGroupsSettingsUpdate) => Promise<import('../shared/modelGroups').ModelGroupsConfig>;
    resolve: (request: import('../shared/modelGroups').ModelGroupResolveRequest) => Promise<import('../shared/modelGroups').ModelGroupResolveResult>;
    decisions: () => Promise<import('../shared/modelGroupDecisions').ModelGroupDecision[]>;
    bindSession: (request: import('../shared/modelGroups').ModelGroupBindSessionRequest) => Promise<import('../shared/modelGroups').ModelGroupBindSessionResult>;
    unbindSession: (request: { sessionId: string }) => Promise<{ ok: boolean; unbound: boolean }>;
    getSessionBinding: (request: { sessionId: string }) => Promise<import('../shared/modelGroups').ModelGroupSessionBindingView | null>;
    alignmentPlan: (request: { routeId: string; activityWindow?: import('../shared/modelGroups').ModelGroupAlignmentActivityWindow }) => Promise<import('../shared/modelGroups').ModelGroupAlignmentPlanView>;
    alignmentApply: (request: { routeId: string; planId: string; activityWindow?: import('../shared/modelGroups').ModelGroupAlignmentActivityWindow }) => Promise<{ planId: string; pending: number }>;
    alignmentUndo: (request: { routeId: string; planId: string }) => Promise<{ undone: number }>;
    alignmentPending: (request: { routeId: string }) => Promise<import('../shared/modelGroups').ModelGroupAlignmentPendingView[]>;
    switchOffer: (request: { sessionId: string; providerGroupExhausted?: boolean; excludeCurrentModel?: boolean }) => Promise<import('../shared/modelGroups').ModelGroupSwitchOffer | null>;
    applySwitchOffer: (request: {
      sessionId: string;
      offer: import('../shared/modelGroups').ModelGroupSwitchOffer;
      providerGroupExhausted?: boolean;
      excludeCurrentModel?: boolean;
    }) => Promise<import('../shared/modelGroups').ModelGroupApplySwitchOfferResult>;
  },

  ghosts: {
    activateBrowser: (id: string) => Promise<{ ok: boolean }>;
    mailPreview: (sessionId: string, url: string, read: boolean, opened?: boolean, providerId?: string) => Promise<import('@cindy/maker-shared/mail-message').MailPreviewResult>;
    openRemoteSettings: (target: import('../shared/remotePluginSettings').RemotePluginSettingsTarget) => Promise<import('../shared/remotePluginSettings').RemotePluginSettingsView>;
    openRemotePreview: (target: import('../shared/remotePluginPreview').RemotePluginPreviewTarget) => Promise<{ ok: true; url: string }>;
    closeRemotePreview: (url: string) => Promise<void>;
    closeRemoteSettings: (id: string) => Promise<void>;
    onRemoteSettingsDirectory: (callback: (value: import('../shared/remotePluginSettings').RemotePluginSettingsDirectory) => void) => () => void;
    onRemoteSettingsStatus: (callback: (value: import('../shared/remotePluginSettings').RemotePluginSettingsStatus, ownerStamp?: unknown) => void) => () => void;
    answerRemoteSettingsDirectory: (answer: import('../shared/remotePluginSettings').RemotePluginSettingsDirectoryAnswer) => Promise<void>;
    recommendationsSync: () => import('../shared/homePluginRecommendations').HomePluginRecommendationsSnapshot;
    listSync: () => { ghosts: import('../shared/ghost').InstalledGhost[] };
    onForgeOidcInstallConfirmRequest: (
      callback: (payload: {
        requestId: string;
        ghostId: string;
        ghostName: string;
        hosts: string[];
        purpose?: 'debug';
      }) => void,
    ) => () => void;
    resolveForgeOidcInstallConfirm: (
      requestId: string,
      confirmed: boolean,
    ) => Promise<{ handled: boolean }>;
    onInstallConsentRequest: (
      callback: (
        payload: import('../shared/ghostInstallConsent').GhostInstallConsentRequest,
        ownerStamp?: unknown,
      ) => void,
    ) => () => void;
    onInstallConsentDismissed: (callback: (payload: { requestId: string }) => void) => () => void;
    resolveInstallConsent: (
      requestId: string,
      confirmed: boolean,
      options?: { deferAfterEngineTurns?: boolean },
    ) => Promise<{ handled: boolean }>;
    recentUsageSync: () => { ids: string[] };
    markUsed: (id: string) => Promise<{ ids: string[] }>;
    setupStatus: (id: string) => Promise<import('../shared/ghost').GhostSetupStatus>;
    onRecentUsageChanged: (callback: (payload: { ids: string[] }) => void) => () => void;
    install: (
      lizFilePath: string,
      opts: { enable?: boolean; expectedPackageSha256: string },
    ) => Promise<{ ghost: import('../shared/ghost').InstalledGhost }>;
    update: (
      lizFilePath: string,
      opts: {
        expectedPackageSha256: string;
        expectedInstalledApproval: string;
        expectedInstalledInstanceId: string;
        alwaysConfirm?: boolean;
      },
    ) => Promise<{ ghost: import('../shared/ghost').InstalledGhost }>;
    errandPrefsSync: (id: string) => {
      config: Record<string, unknown>;
      auxiliaryModelLabel?: string | null;
      ready?: boolean;
    };
    setErrandConfig: (
      id: string,
      config: Record<string, unknown> | null,
    ) => Promise<{ config: Record<string, unknown> }>;
    fileOpener: (id: string) => Promise<{ declared: boolean; enabled: boolean }>;
    setFileOpener: (id: string, enabled: boolean) => Promise<{ declared: boolean; enabled: boolean }>;
    githubRelease: (action: 'check' | 'update' | 'sign-in', instanceId: string, assetId?: number) =>
      Promise<import('../shared/githubPluginRelease').GithubPluginReleaseResult | boolean>;
    onGithubReleaseProgress: (callback: (event: import('../shared/githubPluginRelease').GithubPluginReleaseProgress, ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void) => () => void;
    installGithubRelease: (action: 'install' | 'sign-in', url?: string, requestId?: string) =>
      Promise<import('../shared/githubPluginRelease').GithubPluginReleaseInstallResult | boolean>;
    pickFile: () => Promise<{ canceled: true } | { filePath: string }>;
    inspect: (
      lizFilePath: string,
      opts?: { expectedInstalledInstanceId: string; expectedInstalledApproval: string },
    ) => Promise<{
      manifest: import('../shared/ghost').GhostManifest;
      trust: import('../shared/ghost').GhostTrustInfo;
      packageSha256: string;
      unsupportedSlots: string[];
      iconDataUrl?: string;
    }>;
    uninstall: (id: string, confirmed?: import('../shared/ghost').ConfirmedGhostUninstall) => Promise<{ ok: true }>;
    export: (
      id: string,
    ) => Promise<{ status: 'saved'; savedPath: string } | { status: 'canceled' }>;
    openRetirement: (id: string) => Promise<{ ok: true }>;
    onRetirementOpen: (callback: (id: string) => void) => () => void;
    acknowledgeRetirement: (id: string) => Promise<{ ok: true }>;
    setEnabled: (id: string, enabled: boolean, expectedInstalledApproval?: string) => Promise<{ ok: true }>;
    uiPrompts: () => Promise<Array<{id: string; name: string; version: string}>>;
    deferUiPrompt: (id: string, version: string) => Promise<void>;
    onUiPromptsChanged: (callback: () => void) => () => void;
    requestUiApproval: (id: string) => Promise<{ granted: boolean }>;
    requestTaskApproval: (id: string, capability?: 'observe' | 'companions' | 'checks') => Promise<{ granted: boolean }>;
    getControlPoints: (id: string) => Promise<import('../shared/ghost').GhostControlPointInfo[]>;
    listControlPointCandidates: (point: import('../shared/ghost').GhostControlPointId) => Promise<import('../shared/ghost').GhostControlPointCandidate[]>;
    listEventSources: () => Promise<import('../shared/ghost').GhostEventSourceCandidate[]>;
    companionPayloadPlugins: (botId: string, pluginId?: string, enabled?: boolean, scope?: import('../shared/pluginRuntime').CompanionPayloadScope) => Promise<string[]>;
    runtimePlugins: (sessionId: string, settings?: import('../shared/pluginRuntime').RuntimePluginSettings) => Promise<import('../shared/pluginRuntime').RuntimePluginSettings>;
    listPickerModels: () => Promise<import('../shared/ghost').GhostPickerModel[]>;
    routeNewTask: (pluginId: string, data: import('../shared/ghost').GhostStartTaskPointData) => Promise<import('../shared/ghost').GhostStartTaskRouteResult>;
    listBackgroundTasks: (id: string) => Promise<{
      items: Array<{ taskId: string; title: string; status: 'active' | 'archived'; updatedAt: number; running: boolean }>;
    }>;
    revealBackgroundTask: (id: string, taskId: string) => Promise<{ ok: true }>;
    workdirPrefsSync: (workdir: string) => { disabled: string[]; workdirKey?: string };
    workdirPrefs: (workdir: string) => Promise<{ disabled: string[]; workdirKey?: string }>;
    onWorkdirPrefsChanged: (callback: (payload: { workdirKey: string; disabled: string[] }, ownerStamp?: unknown) => void) => () => void;
    onErrandPrefsChanged: (callback: (payload: { ghostId: string | null }, ownerStamp?: unknown) => void) => () => void;
    setWorkdirDisabled: (
      workdir: string,
      id: string,
      disabled: boolean,
    ) => Promise<{ disabled: string[] }>;
    peekPendingInstall: () => Promise<(import('../shared/cindyFile').PendingCindyFileInstall & { channel?: 'meka' | null }) | null>;
    onChanged: (
      callback: (payload: {
        ghosts: import('../shared/ghost').InstalledGhost[];
        rosterChanged?: boolean;
      }) => void,
    ) => () => void;
    onSetupNavigate: (
      callback: (
        payload:
          | { sessionId: string; target: 'plugin_settings'; ghostId: string }
          | { sessionId: string; target: 'client_settings' },
      ) => void,
    ) => () => void;
    onInstallRequested: (callback: () => void) => () => void;
    onLibraryReplaced: (callback: (payload: { id: string; phase: 'start' | 'done' }) => void) => () => void;
    onRuntimeChanged: (
      callback: (payload: { states: Record<string, string> }) => void,
    ) => () => void;
    onPreviewMedia: (
      callback: (payload: { ghostId: string; src: string; kind: 'image' | 'video' }) => void,
    ) => () => void;
    resolvePanelMedia: (
      uri: string,
      purpose?: 'attach' | 'menu',
      instanceId?: string,
      sourceToken?: string,
    ) => Promise<
      | { url: string; kind?: 'image' }
      | {
          url: string;
          kind: 'video';
          absPath: string;
          size: number;
          name: string;
          ext: string;
          mimeType: string;
        }
    >;
    acquirePanelSlot?: (
      instanceKey: string,
      requestId?: string,
      scope?: string,
    ) => Promise<{ acquired: boolean; token: string | null }>;
    releasePanelSlot?: (
      instanceKey: string,
      token: string,
      scope?: string,
    ) => Promise<{ released: boolean }>;
    onCardUpdated: (
      callback: (payload: {
        callId: string;
        sessionId?: string | null;
        ghostId: string;
        logicalGhostId?: string;
        toolUseId: string | null;
        html: string;
        animatedHtml: string | null;
        height: number;
        state?: 'working' | 'done' | null;
      }) => void,
    ) => () => void;
    onCardPending: (
      callback: (payload: { callId: string; pending: import('@cindy/maker-shared/ghost-card-action').GhostCardPendingView | null }) => void,
    ) => () => void;
    getCardPendingSnapshot: () => Promise<Record<string, import('@cindy/maker-shared/ghost-card-action').GhostCardPendingView>>;
    onSessionActivity: (
      callback: (payload: { sessionId: string; busy: boolean }) => void,
    ) => () => void;
    getCard: (callId: string) => Promise<{
      card: { callId: string; ghostId: string; html: string; height: number; v: number } | null;
    }>;
    getRemoteCard: (deviceId: string, sessionId: string, callId: string) => Promise<{
      card: { ghostId: string; html: string; height: number; revision: string; externalLinks: boolean; mailUpload?: boolean;
        pending?: import('@cindy/maker-shared/ghost-card-action').GhostCardPendingView | null } | null;
      unsupported?: true;
      failed?: true;
    }>;
    uploadRemoteMailAttachment: (deviceId: string) => Promise<{ ok: boolean; attachment: { url: string; name: string } | null }>;
    reportCardHeight: (callId: string, height: number) => Promise<{ ok: true }>;
    dispatchCardAction: (
      callId: string,
      actionId: string,
      prompt?: string,
      formValues?: Record<string, string>,
      formChange?: boolean,
      modelSelection?: import('@cindy/device-link').PluginModelSelection & { agentDeviceId?: string },
    ) => Promise<{ ok: boolean }>;
    onUserMessageBlocked: (
      callback: (payload: {
        sessionId: string;
        clientId: string;
        ghostId: string;
        ghostName: string;
        reason: string;
        text: string;
      }) => void,
    ) => () => void;
    onUserMessageRewritten: (
      callback: (payload: {
        sessionId: string;
        clientId: string;
        ghostId: string;
        ghostName: string;
        text: string;
        originalText: string;
      }) => void,
    ) => () => void;
    onAssistantMessageRewritten: (
      callback: (payload: {
        sessionId: string;
        clientId: string;
        ghostId: string;
        ghostName: string;
        text: string;
      }) => void,
    ) => () => void;
    onAssistantMessagePending: (
      callback: (payload: { sessionId: string; clientId: string; pending: boolean }) => void,
    ) => () => void;
    taskArchiveStatus: (id: string) => Promise<import('@cindy/maker-shared/ghost-card-task-archive').TaskArchiveSnapshot>;
    listCardsBySession: (sessionId: string) => Promise<{
      cards: Array<{ callId: string; ghostId: string; html: string; height: number; v: number }>;
    }>;
    noteSessionFocused: (sessionId: string | null) => void;
    onHookFused: (callback: (payload: { ghostId: string; name: string }) => void) => () => void;
    onNotify: (
      callback: (payload: {
        ghostId: string;
        name: string;
        iconDataUrl?: string;
        text?: string;
        textKey?: string;
        textArgs?: Record<string, string>;
        tone: 'info' | 'success' | 'warning' | 'error';
      }) => void,
    ) => () => void;
    onBadge: (
      callback: (payload: {
        ghostId: string;
        unread: boolean;
        summary?: string;
        at?: number;
      }) => void,
    ) => () => void;
    onUnreadSnapshot: (
      callback: (payload: {
        entries: Array<{ ghostId: string; summary?: string; at: number }>;
      }) => void,
    ) => () => void;
    unreadSync: () => { entries: Array<{ ghostId: string; summary?: string; at: number }> };
    clearUnread: (id: string, seenAt?: number) => Promise<{ ok: boolean }>;
    onConfirmRequest: (
      callback: (payload: {
        requestId: string;
        ghostId: string;
        ghostName: string;
        iconDataUrl?: string;
        title?: string;
        body: string;
        download?: import('../shared/ghost').GhostDownloadConfirmDetails;
        confirmText: string | null;
        cancelText: string | null;
        danger: boolean;
      }) => void,
    ) => () => void;
    onConfirmDismissed?: (callback: (payload: { requestId: string }) => void) => () => void;
    resolveConfirm: (requestId: string, confirmed: boolean) => Promise<{ handled: boolean }>;
    ackConfirm?: (requestId: string) => Promise<{ handled: boolean }>;
    onFormRequest?: (
      callback: (payload: {
        requestId: string;
        ghostId: string;
        ghostName: string;
        iconDataUrl?: string;
        spec: import('../shared/ghostForm').GhostFormSpec;
      }) => void,
    ) => () => void;
    onFormDismissed?: (callback: (payload: { requestId: string }) => void) => () => void;
    resolveForm?: (requestId: string, answer: import('../shared/ghostForm').GhostFormAnswer) => Promise<{ handled: boolean }>;
    onModelPickerRequest: (callback: (request: import('../shared/pluginModelPicker').PluginModelPickerPresentation) => void) => () => void;
    onModelPickerDismissed: (callback: (request: { requestId: string }) => void) => () => void;
    resolveModelPicker: (
      requestId: string,
      route: import('../shared/pluginTasks').PluginTaskRoute | null,
      options?: {
        cleared?: true;
        decisionChoice?: import('../shared/pluginModelPicker').PluginDecisionModelPickerChoice;
      },
    ) => Promise<{ handled: boolean; accepted: boolean }>;
    answerRemoteModelPicker: (viewId: string, requestId: string, route: import('../shared/pluginTasks').PluginTaskRoute | null) => Promise<{ handled: boolean; accepted: boolean }>;
    onTaskViewOpen: (
      callback: (payload: { instanceId: string; sessionId: string; focus?: true;
        usageActivation?: import('../shared/pluginUsage').PluginViewUsageActivation }) => void,
    ) => () => void;
    onPreviewOpen: (
      callback: (payload: {
        ghostId: string;
        name: string;
        iconDataUrl?: string;
        sessionId: string;
        url: string;
        reuseExisting?: true;
        slot?: string;
        reload?: true;
      }) => void,
    ) => () => void;
    onScheduleDraft: (
      callback: (payload: import('../shared/ghost').GhostScheduleDraftPush) => void,
    ) => () => void;
    runtimeStates: () => Promise<{ states: Record<string, string> }>;
    reload: (id: string) => Promise<{ state: string }>;
    usageSummary: (id: string) => Promise<import('../shared/pluginUsage').PluginUsageSummary | null>;
    recordViewActivation: (activation: import('../shared/pluginUsage').PluginViewUsageActivation) => Promise<void>;
    usageHistory: () => Promise<{ subjectId: string; ghostId: string; displayName: string; sourceKind: string }[]>;
    usageHistorySummary: (subjectId: string) => Promise<import('../shared/pluginUsage').PluginUsageSummary | null>;
    readme: (id: string, locale?: string) => Promise<import('@cindy/plugin-protocol').GhostReadmeContent | null>;
    libraryOverview: (id: string) => Promise<import('../shared/ghost').GhostLibraryOverview>;
    reusableAccounts: (id: string) => Promise<import('../shared/pluginAccountReuse').GhostAccountReuseGroup[]>;
    reuseAccount: (id: string, request: import('../shared/pluginAccountReuse').GhostAccountReuseAction) => Promise<import('../shared/pluginAccountReuse').GhostAccountReuseResult>;
    handoffList(id: string): Promise<import('../shared/ghost').GhostHandoffFile[]>;
    handoffList(id: string, releaseSource: string): Promise<void>;
    handoffList(id: string, withSource: true): Promise<{ files: import('../shared/ghost').GhostHandoffFile[]; source: string | null }>;
    handoffFolder: (id: string, source?: string, open?: true) => Promise<string | null>;
    handoffDelete: (id: string, ref: string) => Promise<{ existed: boolean }>;
    libraryPickLocation: (id: string) => Promise<{
      ok: boolean;
      cancelled?: boolean;
      candidate?: string;
      warnings?: string[];
      message?: string;
    }>;
    libraryBind: (
      id: string,
      candidate: string,
    ) => Promise<{ ok: boolean; message?: string; warnings?: string[] }>;
    libraryRelocate: (id: string, candidate: string) => Promise<{ ok: boolean; message?: string }>;
    libraryRevertDefault: (id: string) => Promise<{ ok: boolean; message?: string }>;
    libraryUnbind: (id: string) => Promise<{ ok: boolean; message?: string }>;
    libraryDelete: (id: string) => Promise<{ ok: boolean; cancelled?: boolean; message?: string }>;
    libraryReattachLegacy: (id: string) => Promise<{ ok: boolean; cancelled?: boolean; message?: string }>;
    legacyRecoveryStatus: () => Promise<
      import('../shared/legacyGhostRecovery').LegacyGhostRecoveryStatus
    >;
    retryLegacyRecovery: () => Promise<
      import('../shared/legacyGhostRecovery').LegacyGhostRecoveryStatus
    >;
    devRuntime: (
      action: 'status' | 'spawn' | 'stop' | 'crash',
      id?: string,
    ) => Promise<{ states?: Record<string, string>; state?: string }>;
    devCall: (id: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;
    onContentReloaded: (callback: (payload: { id: string }) => void) => () => void;
  };

  pluginMarket: {
    reviewTarget: (request: import('../shared/pluginMarket').PluginReviewTargetRequest) => Promise<import('../shared/pluginMarket').PluginReviewTarget>;
    reviews: (target: import('../shared/pluginMarket').PluginReviewTarget, cursor?: string | null) => Promise<import('@cindy/plugin-protocol').PluginReviewsPage>;
    myReview: (target: import('../shared/pluginMarket').PluginReviewTarget) => Promise<import('@cindy/plugin-protocol').MyPluginReviewResponse>;
    putMyReview: (target: import('../shared/pluginMarket').PluginReviewTarget, input: Pick<import('@cindy/plugin-protocol').PutMyPluginReview, 'anonymous' | 'stars' | 'text'>) => Promise<import('@cindy/plugin-protocol').PutMyPluginReviewResponse>;
    deleteMyReview: (target: import('../shared/pluginMarket').PluginReviewTarget) => Promise<void>;
    cancelOfficialModelPlugins: () => Promise<void>;
    officialModelPlugins: (cursor: string | null) => Promise<import('../shared/pluginMarket').OfficialModelPluginPage>;
    query: (input: import('../shared/pluginMarket').PluginMarketQuery) => Promise<import('../shared/pluginMarket').PluginMarketPage>;
    lookup: (ghostIds: string[]) => Promise<import('../shared/pluginMarket').PluginMarketSnapshot>;
    recommendations: (pluginIds?: string[]) => Promise<import('../shared/pluginMarket').PluginMarketItem[]>;
    snapshot: () => Promise<import('../shared/pluginMarket').PluginMarketSnapshot>;
    detail: (pluginId: string, options?: { includeReadme?: boolean; includeUpdates?: boolean }) => Promise<import('../shared/pluginMarket').PluginMarketDetail>;
    prepareShare: (pluginId: string, options?: import('../shared/share').ShareOptions) => Promise<import('../shared/share').ShareContent>;
    prepareLocalShare: (instanceId: string, operationId: string, options: import('../shared/share').ShareOptions, expected: import('../shared/share').LocalPluginShareBinding, uploadConfirmed: boolean) => Promise<import('../shared/share').SharePreparation>;
    localShareDetail: (snapshotId: string) => Promise<import('@cindy/plugin-protocol').LocalPluginShareSnapshot>;
    installLocalShare: (snapshotId: string, expected: import('@cindy/plugin-protocol').LocalPluginShareSnapshot) => Promise<{ ghost: import('../shared/ghost').InstalledGhost }>;
    releaseLocalShare: (operationId: string) => Promise<void>;
    localIcons: (
      requests: import('../shared/pluginMarket').PluginMarketLocalIconRequest[],
    ) => Promise<import('../shared/pluginMarket').PluginMarketLocalIconResult[]>;
    cachedServerIcon?: (request: {
      sha256: string;
      variant: 'thumb' | 'full';
      url?: string | null;
      fetch?: boolean;
    }) => Promise<string | null>;
    install: (
      pluginId: string,
      options: import('../shared/pluginMarket').PluginMarketInstallOptions,
    ) => Promise<import('../shared/pluginMarket').PluginMarketInstallResult>;
    uninstall: (pluginId: string, confirmed?: import('../shared/ghost').ConfirmedGhostUninstall) => Promise<{ ok: true }>;
    consumeRemovalNotice: () => Promise<
      import('../shared/pluginMarket').PluginRemovalUserNotice | null
    >;
    onRemovalNoticeAvailable: (callback: () => void) => () => void;
    onUpdateConsentHoldsChanged: (callback: () => void) => () => void;
    onInstallProgress: (
      callback: (
        progress: import('../shared/pluginMarket').PluginMarketInstallProgress,
        ownerStamp?: unknown,
      ) => void,
    ) => () => void;
    listSources: () => Promise<import('../shared/pluginMarket').MarketSourceSummary[]>;
    pickLocalSource: (
      defaultPath?: string,
    ) => Promise<
      | { canceled: true }
      | { canceled: false; summary: import('../shared/pluginMarket').MarketSourceSummary }
    >;
    addSource: (input: {
      source: string;
      ref?: string;
      sparsePaths?: string[];
    }) => Promise<import('../shared/pluginMarket').MarketSourceSummary>;
    removeSource: (name: string) => Promise<{ ok: true }>;
    refreshSource: (name: string) => Promise<import('../shared/pluginMarket').MarketSourceSummary>;
    gitPreflight: () => Promise<{ ok: boolean; version: string | null }>;
    markLocalInstall: (ghostId: string, expectedOwnerId: string) => Promise<{ ok: true }>;
  };
  mekaDevPlugins: {
    list: () => Promise<{ items: import('../shared/mekaDevPlugin').MekaDevPluginItem[] }>;
    pick: () => Promise<import('../shared/mekaDevPlugin').MekaDevPluginPickResult>;
    install: (
      request: import('../shared/mekaDevPlugin').MekaDevPluginInstallRequest,
    ) => Promise<import('../shared/mekaDevPlugin').MekaDevPluginInstallResult>;
    sync: (id: string) => Promise<import('../shared/mekaDevPlugin').MekaDevPluginInstallResult>;
    setAutoAccept: (request: {
      id: string;
      enabled: boolean;
    }) => Promise<{ item: import('../shared/mekaDevPlugin').MekaDevPluginItem }>;
    package: (id: string) => Promise<import('../shared/mekaDevPlugin').MekaDevPluginPackageResult>;
    uploadInfo: (id: string) => Promise<import('../shared/mekaDevPlugin').MekaDevPluginUploadInfo>;
    upload: (
      request: import('../shared/mekaDevPlugin').MekaDevPluginUploadRequest,
    ) => Promise<import('../shared/mekaDevPlugin').MekaDevPluginUploadResult>;
    remove: (id: string) => Promise<{ ok: true }>;
    onChanged: (
      callback: (payload: { items: import('../shared/mekaDevPlugin').MekaDevPluginItem[] }) => void,
    ) => () => void;
  };
  mekaPluginMarket: {
    snapshot: () => Promise<import('../shared/pluginMarket').PluginMarketSnapshot>;
    installedGhostIds: () => Promise<string[]>;
    pendingUpdates: () => Promise<import('../shared/pluginMarket').PluginPendingUpdate[]>;
    detail: (pluginId: string) => Promise<import('../shared/pluginMarket').PluginMarketDetail>;
    install: (
      pluginId: string,
      options: import('../shared/pluginMarket').PluginMarketInstallOptions & {
        operationId: string;
      },
    ) => Promise<import('../shared/pluginMarket').PluginMarketInstallResult>;
    onInstallProgress: (
      callback: (payload: import('../shared/pluginMarket').MekaPluginMarketInstallProgress) => void,
    ) => () => void;
    uninstall: (pluginId: string) => Promise<{ ok: true }>;
    markLocalInstall: (ghostId: string, expectedOwnerId: string) => Promise<{ ok: true }>;
  };
  mekaSkills: {
    snapshot: (
      query?: string,
    ) => Promise<import('../shared/mekaSkillMarket').MekaSkillMarketSnapshot>;
    detail: (skillId: string) => Promise<import('../shared/mekaSkillMarket').MekaSkillMarketDetail>;
    files: (skillId: string) => Promise<import('../shared/mekaSkillMarket').MekaSkillPreviewFile[]>;
    file: (
      skillId: string,
      filePath: string,
    ) => Promise<import('../shared/mekaSkillMarket').MekaSkillPreviewFile>;
    install: (
      request: import('../shared/mekaSkillMarket').MekaSkillInstallRequest,
    ) => Promise<import('../main/skillhub/installService').InstallResult>;
    managementInfo: (
      skillId: string,
    ) => Promise<import('../shared/mekaSkillMarket').MekaSkillManagementInfo>;
    updateAccess: (
      request: import('../shared/mekaSkillMarket').MekaSkillAccessUpdateRequest,
    ) => Promise<import('../shared/mekaSkillMarket').MekaSkillManagementInfo>;
    deletePublished: (
      request: import('../shared/mekaSkillMarket').MekaSkillDeleteRequest,
    ) => Promise<{ ok: true }>;
    pickSource: () => Promise<import('../shared/mekaSkillMarket').MekaSkillPublishInfo | null>;
    publishSource: (
      request: import('../shared/mekaSkillMarket').MekaSkillPublishRequest,
    ) => Promise<import('../shared/mekaSkillMarket').MekaSkillPublishResult>;
  };
  sidebarSettingsLoadPinnedOrderSync: () => string[];
  sidebarSettingsSavePinnedOrder: (order: readonly string[]) => Promise<void>;
  sidebarSettingsOnPinnedOrderChanged: (cb: (order: string[]) => void) => () => void;

  mekaSettings: {
    autoReview?: import('../shared/meka-automation-readiness').MekaAutomationReadinessBridge;
    getP4: () => Promise<import('../shared/meka-settings').MekaP4Settings>;
    setP4Root: (directoryPath: string) => Promise<import('../shared/meka-settings').MekaP4Settings>;
    setLocalServerPath: (directoryPath: string | null) => Promise<import('../shared/meka-settings').MekaP4Settings>;
    onP4Changed: (
      listener: (
        settings: import('../shared/meka-settings').MekaP4Settings,
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    setRevertP4AfterShelve: (enabled: boolean) => Promise<import('../shared/meka-settings').MekaP4Settings>;
    setRemoteProjectBackend: (backend: import('../shared/remoteProjectBackend').RemoteProjectBackend) =>
      Promise<import('../shared/meka-settings').MekaP4Settings>;
    router: {
      get: () => Promise<import('../shared/meka-router').MekaRouterSettingsView>;
      onOpenLogin: (callback: (requestId: string | null) => void) => () => void;
      reportLoginState: (requestId: string, state: 'presented' | 'cancelled') => Promise<boolean>;
      connect: (input: { routerUrl: string; username: string; password: string }) => Promise<void>;
      register: (input: { routerUrl: string; username: string; password: string }) => Promise<void>;
      disconnect: () => Promise<void>;
      listTools: () => Promise<{
        tools: import('../shared/meka-router').MekaRouterTool[];
        routes: import('../shared/meka-router').MekaRouterRoute[];
      }>;
      setRoute: (routeId: string, enabled: boolean) => Promise<void>;
      connectDesign: (endpoint: string) => Promise<void>;
      useRouterDesign: (conflictId: string) => Promise<void>;
      disconnectDesign: () => Promise<void>;
      listInstances: () => Promise<import('../shared/meka-router').MekaRouterInstance[]>;
      listTemplates: () => Promise<import('../shared/meka-router').MekaRouterTemplate[]>;
      createInstance: (
        templateId: string,
        name: string,
      ) => Promise<import('../shared/meka-router').MekaRouterInstance>;
      getProjectBindings: (projectId: string) => Promise<string[]>;
      setProjectBindings: (projectId: string, instanceIds: string[]) => Promise<void>;
    };
  };

  psbRemote: import('./features/remote-workspace/bridge').PsbRemoteBridge &
    import('../shared/psb-remote-project').PsbRemoteProjectBridge;
  mekaReviewSubmit?: MekaReviewDesktopSubmitBridge;
  mekaWorkspaceServerStart?: (
    input: import('../shared/meka-workspace-server-start').MekaWorkspaceServerStartRequest,
  ) => Promise<import('../shared/meka-workspace-server-start').MekaWorkspaceServerStartView>;
  readMekaLocalWorkspaceVcs?: (
    sessionId: string, readId: string,
  ) => Promise<import('../shared/meka-local-workspace-vcs').MekaLocalWorkspaceVcsResult>;
  cancelMekaLocalWorkspaceVcs?: (readId: string) => Promise<void>;
  mekaModelFilters?: {
    readForSession(): Promise<import('../shared/meka-model-filter').MekaModelFilterSelection | null>;
  };
  mekaModelSupply?: {
    activate(): Promise<import('../shared/meka-model-supply-action').MekaModelSupplyActivation>;
  };

  pluginContributions: import('../shared/pluginContributions').PluginContributionsApi;
  pluginPublisher: {
    startInstalled: (
      instanceId: string,
      expected?: import('../shared/pluginContributions').ContributionInstallationBinding,
    ) => Promise<{ transferId: string; uploadId: string | null }>;
    status: (transferId: string) => Promise<{ progress: unknown }>;
    cancel: (transferId: string) => Promise<{ cancelled: boolean }>;
    onProgress: (callback: (progress: unknown) => void) => () => void;
    onConfirm: (callback: (request: unknown) => void) => () => void;
    resolveConfirm: (
      requestId: string,
      confirmed: boolean,
      visibilityAudience?: import('../shared/pluginAuthor').AuthorVisibilityAudience,
    ) => Promise<{ handled: boolean }>;
  };
  pluginAuthor: import('../shared/pluginAuthor').PluginAuthorRendererApi;
  voiceConversation: import('../shared/voiceConversation').VoiceConversationApi;
  voiceInput: {
    supportsGlobalShortcut?: boolean;
    prewarm: (payload?: {
      sourceLanguage?: string;
      refinementEnabled?: boolean;
    }) => Promise<{ ok: true }>;
    prewarmOnPress?: (payload?: {
      sourceLanguage?: string;
      refinementEnabled?: boolean;
    }) => Promise<{ ok: true }>;
    discardPressPrewarm?: () => Promise<{ ok: true }>;
    getBenchmarkFixtureAudio: () => Promise<
      { ok: true; path: string; wav: ArrayBuffer } | { ok: false }
    >;
    getMicrophonePermissionCached: () =>
      { ok: true; status: string } | { ok: false; status: string; error: string };
    getSystemPermissionsCached: () => {
      microphone: { ok: true; status: string } | { ok: false; status: string; error: string };
      inputMonitoring: { ok: true; status: string } | { ok: false; status: string; error: string };
      accessibility: { ok: true; status: string } | { ok: false; status: string; error: string };
    };
    requestMicrophonePermission: () => Promise<{ ok: true } | { ok: false; error: string }>;
    setRendererMicrophonePermissionVerified: (verified: boolean) => Promise<{ ok: true }>;
    getSystemPermissions: () => Promise<{
      microphone: { ok: true; status: string } | { ok: false; status: string; error: string };
      inputMonitoring: { ok: true; status: string } | { ok: false; status: string; error: string };
      accessibility: { ok: true; status: string } | { ok: false; status: string; error: string };
    }>;
    openMicrophoneSettings: () => Promise<{ ok: true } | { ok: false; error: string }>;
    openInputMonitoringSettings: () => Promise<VoiceInputGlobalResult>;
    requestInputMonitoringPermission: () => Promise<{ ok: true; status: string }>;
    muteSystemAudio: (payload?: { recordingId?: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    restoreSystemAudio: (payload?: { recordingId?: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    testConnection: () => Promise<VoiceInputConnectionTestResult>;
    getReadiness: () => Promise<{
      ok: boolean;
      serviceMode: VoiceInputServiceModeData;
      provider: VoiceInputProviderKindData;
      providerModel: string;
      auth: 'api-key' | 'codex' | 'local';
      settingsTab: 'api-keys' | 'connections' | 'providers';
      error?: string;
      authErrorReason?: string;
      failureReason?:
        'custom-asr-config-missing' | 'custom-asr-key-missing' | 'codex-realtime-unsupported';
    }>;
    getReadinessCached: () => {
      ok: boolean;
      serviceMode: VoiceInputServiceModeData;
      provider: VoiceInputProviderKindData;
      providerModel: string;
      auth: 'api-key' | 'codex' | 'local';
      settingsTab: 'api-keys' | 'connections' | 'providers';
      error?: string;
      authErrorReason?: string;
      failureReason?:
        'custom-asr-config-missing' | 'custom-asr-key-missing' | 'codex-realtime-unsupported';
    } | null;
    getModelSelection: () => Promise<VoiceInputModelSelectionResultData>;
    getOverlayStartChecks?: () => Promise<{
      accessibility: ReturnType<ElectronAPI['voiceInput']['getSystemPermissionsCached']>['accessibility'];
      readiness: ReturnType<ElectronAPI['voiceInput']['getReadinessCached']>;
    }>;
    setModelSelection: (patch: {
      serviceMode?: VoiceInputServiceModeData | null;
      asrProvider?: string | null;
      refinerProvider?: string | null;
      refinerModel?: string | null;
      customAsr?: {
        protocol: 'openai-realtime' | 'qwen-realtime';
        websocketUrl: string;
        model: string;
      } | null;
      customAsrApiKey?: string | null;
      refinerProviderChain?: string[] | null;
    }) => Promise<VoiceInputModelSelectionResultData>;
    reloadModelSelection: () => Promise<VoiceInputModelSelectionResultData>;
    openSettings: (tab: 'voice-input' | 'providers') => Promise<{ ok: true }>;
    start: (params?: {
      recordingId?: string;
      sourceLanguage?: string;
      refinementEnabled?: boolean;
      refinementCacheScope?: string;
      refinementContext?: VoiceRefinementContext;
    }) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>;
    appendAudio: (chunk: { pcm16k: ArrayBuffer; trace?: VoiceAudioTrace }) => void;
    drainAudioQueue: () => Promise<{ ok: true }>;
    stop: () => Promise<{ ok: true } | { ok: false; error: string }>;
    cancel: (params?: { runId?: string }) => Promise<{ ok: true }>;
    onEvent: (callback: (event: VoiceInputRendererEvent) => void) => () => void;
    getDataSnapshot: () => VoiceInputDataSnapshot;
    migrateLegacyRendererData: (payload: {
      settingsRaw?: string | null;
      historyRaw?: string | null;
    }) => VoiceInputDataSnapshot;
    updateSettings: (patch: VoiceInputSettingsPatchData) => Promise<VoiceInputSettingsData>;
    updateShortcutSetting: (shortcut: VoiceInputShortcut | null) => Promise<
      | {
          ok: true;
          settings: VoiceInputSettingsData;
          pendingInputMonitoring?: boolean;
        }
      | { ok: false; error: string; errorCode?: VoiceInputGlobalErrorCode }
    >;
    deleteDictionaryEntries: (entryIds: string[]) => Promise<VoiceInputSettingsData>;
    addDictionaryEntry: (text: string) => Promise<VoiceInputSettingsData>;
    importDictionaryEntries: (texts: string[]) => Promise<VoiceInputSettingsData>;
    promoteDictionaryCandidate: (text: string) => Promise<VoiceInputSettingsData>;
    deleteDictionaryCandidate: (text: string) => Promise<VoiceInputSettingsData>;
    renameDictionaryEntry: (entryId: string, text: string) => Promise<VoiceInputSettingsData>;
    editDictionaryEntry: (
      entryId: string,
      text: string,
      aliases: string[],
    ) => Promise<VoiceInputSettingsData>;
    recordDictionaryLearningActions: (actions: VoiceInputDictionaryLearningAction[]) => Promise<{
      settings: VoiceInputSettingsData;
      newAutomaticEntries: Array<{ id: string; text: string }>;
    }>;
    getHistory: (limit?: number) => VoiceInputHistoryEntryData[];
    getHistoryForRefinement: () => VoiceInputHistoryEntryData[];
    recordHistory: (text: string) => string | null;
    recordOverlayHistory?: (text: string) => Promise<import('../shared/voiceInputData').VoiceInputHistoryWriteReceipt | null>;
    updateOverlayHistory?: (receipt: import('../shared/voiceInputData').VoiceInputHistoryWriteReceipt, text: string, rawText?: string) => Promise<void>;
    updateHistoryEntry: (id: string, text: string, rawText?: string) => void;
    deleteHistoryEntry: (id: string) => void;
    onDataChanged: (callback: (payload: VoiceInputDataSnapshot) => void) => () => void;
    speakerFilter: {
      getStatus: () => Promise<VoiceSpeakerFilterStatusData>;
      downloadModels: () => Promise<VoiceSpeakerFilterStatusData>;
      cancelDownload: () => Promise<VoiceSpeakerFilterStatusData>;
      enroll: (clips: ArrayBuffer[]) => Promise<VoiceSpeakerEnrollResultData>;
      deleteProfile: () => Promise<VoiceSpeakerFilterStatusData>;
      onStatusChanged: (callback: (status: VoiceSpeakerFilterStatusData) => void) => () => void;
    };
    localAsr: {
      getStatus: () => Promise<VoiceLocalAsrStatusData>;
      downloadModel: () => Promise<VoiceLocalAsrStatusData>;
      cancelDownload: () => Promise<VoiceLocalAsrStatusData>;
      onStatusChanged: (callback: (status: VoiceLocalAsrStatusData) => void) => () => void;
    };
    setGlobalShortcut: (
      shortcut: VoiceInputShortcut | null,
      options?: { suspend?: true },
    ) => Promise<VoiceInputGlobalResult>;
    startModifierShortcutRecording: () => Promise<VoiceInputGlobalResult>;
    stopModifierShortcutRecording: () => Promise<VoiceInputGlobalResult>;
    onModifierShortcutKeys: (callback: (payload: { keys: string[] }) => void) => () => void;
    onShortcutRecoveryFailed: (callback: () => void) => () => void;
    consumeShortcutRecoveryFailure: () => Promise<{ failed: boolean }>;
    onGlobalShortcutTrigger: (
      callback: (payload?: { id?: string; phase?: 'start' | 'tap' | 'end' }) => void,
    ) => () => void;
    claimGlobalShortcutTrigger: (id: string) => void;
    onGlobalOverlayCommand: (
      callback: (command: { type: 'start' | 'submit' | 'cancel' }) => void,
    ) => () => void;
    adviseDictionaryLearning: (payload: VoiceInputDictionaryAdviceInput) => Promise<
      | {
          ok: true;
          actions: VoiceInputDictionaryLearningAction[];
          elapsedMs: number;
          ignoreReason?: string | null;
        }
      | { ok: false; error: string }
    >;
    onDictionaryLearningEvidence: (
      callback: (payload: {
        evidence: Pick<
          VoiceInputDictionaryAdviceInput,
          'source' | 'rawTranscriptText' | 'beforeText' | 'afterText' | 'context'
        >;
      }) => void,
    ) => () => void;
    onPowerStateChange: (callback: (payload: VoiceInputPowerStatePayload) => void) => () => void;
    notifyGlobalOverlayReady: () => void;
    pasteIntoFocusedTarget: (
      text: string,
      rawTranscriptText?: string,
    ) => Promise<VoiceInputGlobalResult>;
    restoreGlobalPasteTargetFocus: () => Promise<VoiceInputGlobalResult>;
    closeGlobalOverlay: (options?: { preservePasteTarget?: boolean }) => Promise<{ ok: true }>;
    showGlobalOverlay: () => Promise<VoiceInputGlobalResult>;
    beginGlobalOverlayDrag: () => void;
    moveGlobalOverlayDrag: () => void;
    endGlobalOverlayDrag: () => void;
    resetGlobalOverlayPosition: () => Promise<{ ok: true }>;
    openAccessibilitySettings: () => Promise<VoiceInputGlobalResult>;
    showDictionaryToast: (payload: {
      entryId?: string;
      term?: string;
      entries?: Array<{ entryId: string; term: string }>;
    }) => Promise<{ ok: true } | { ok: false; error: string }>;
    closeDictionaryToast: () => Promise<{ ok: true }>;
  };

  windowBehavior: {
    getLoginItem: () => Promise<import('../shared/loginItem').LoginItemState>;
    setLoginItem: (enabled: boolean) => Promise<import('../shared/loginItem').LoginItemState>;
    getMenubarState: () => Promise<import('../shared/menubarQuota').MenubarState>;
    setMenubarEnabled: (enabled: boolean) => Promise<import('../shared/menubarQuota').MenubarState>;
    getAwayGuardState: () => Promise<import('../shared/awayGuard').AwayGuardState>;
    setAwayGuardEnabled: (enabled: boolean) => Promise<import('../shared/awayGuard').AwayGuardState>;
    setAwayGuardDelay: (
      delaySeconds: import('../shared/awayGuard').AwayGuardDelaySeconds | null,
    ) => Promise<import('../shared/awayGuard').AwayGuardState>;
    previewAwayGuard: () => Promise<import('../shared/awayGuard').AwayGuardPreviewResult>;
    setSwallowActivationClick: (enabled: boolean) => Promise<{ ok: true }>;
    getWindowsCloseBehavior: () => Promise<'quit' | 'tray' | null>;
    setWindowsCloseBehavior: (behavior: 'quit' | 'tray') => Promise<'quit' | 'tray'>;
    onWindowsCloseBehaviorRequested: (callback: () => void) => () => void;
    notifyWindowsCloseBehaviorPromptShown: () => void;
    getLinuxCloseBehavior: () => Promise<'quit' | 'minimize' | null>;
    setLinuxCloseBehavior: (behavior: 'quit' | 'minimize') => Promise<'quit' | 'minimize'>;
    onLinuxCloseBehaviorRequested: (callback: () => void) => () => void;
    notifyLinuxCloseBehaviorPromptShown: () => void;
  };

  codexMicroGuard: {
    getState: () => Promise<CodexMicroGuardState>;
    setEnabled: (enabled: boolean) => Promise<CodexMicroGuardState>;
    recover: () => Promise<CodexMicroGuardState>;
    onStateChanged: (callback: (state: CodexMicroGuardState) => void) => () => void;
  };

  workLouderCodex: {
    getState: () => Promise<WorkLouderAccessoriesState>;
    setSettings: (
      model: WorkLouderModel,
      patch: WorkLouderCodexSettingsPatch,
    ) => Promise<WorkLouderAccessoriesState>;
    resetSettings: (model: WorkLouderModel) => Promise<WorkLouderAccessoriesState>;
    openInputMonitoringSettings: () => Promise<void>;
    probe: () => Promise<WorkLouderAccessoriesState>;
    publishTasks: (
      tasks: import('../shared/workLouderCodex').WorkLouderCodexPublishedTask[],
    ) => Promise<void>;
    setLayoutPreviewActive: (active: boolean, model?: WorkLouderModel) => Promise<void>;
    onStateChanged: (callback: (state: WorkLouderAccessoriesState) => void) => () => void;
    onAction: (callback: (action: WorkLouderCodexRendererAction) => void) => () => void;
    onPreviewInput: (
      callback: (input: import('../shared/workLouderCodex').WorkLouderCodexPreviewInput) => void,
    ) => () => void;
  };

  xboxGamepad: {
    getState: () => Promise<import('../shared/xboxGamepad').GamepadAccessoriesState>;
    setSettings: (
      family: import('../shared/xboxGamepad').GamepadFamily,
      patch: import('../shared/xboxGamepad').XboxGamepadSettingsPatch,
    ) => Promise<import('../shared/xboxGamepad').GamepadAccessoriesState>;
    resetSettings: (
      family: import('../shared/xboxGamepad').GamepadFamily,
    ) => Promise<import('../shared/xboxGamepad').GamepadAccessoriesState>;
    probe: () => Promise<import('../shared/xboxGamepad').GamepadAccessoriesState>;
    setLayoutPreviewActive: (
      active: boolean,
      family?: import('../shared/xboxGamepad').GamepadFamily,
    ) => Promise<void>;
    onStateChanged: (
      callback: (state: import('../shared/xboxGamepad').GamepadAccessoriesState) => void,
    ) => () => void;
    onPreviewInput: (
      callback: (input: import('../shared/xboxGamepad').XboxGamepadPreviewInput) => void,
    ) => () => void;
  };

  rightSidebarWindow: {
    getState: () => Promise<{
      detached: boolean;
      lastOpen: boolean;
      open: boolean;
      hostSessionId?: string | null;
    }>;
    open: (options?: { userInitiated?: boolean; sessionId?: string }) => Promise<void>;
    close: () => Promise<void>;
    setDetached: (
      detached: boolean,
      handoff?: import('../shared/rightSidebarWindow').RsbWindowTabHandoff,
      phase?: import('../shared/sidebarTabWindow').SidebarReturnPhase,
    ) => Promise<{ detached: boolean; lastOpen: boolean; open: boolean }>;
    getContext: () => Promise<{
      sessionId: string | null;
      workdir: string | null;
      remoteHostId: string | null;
      deviceLinkDeviceId?: string | null;
      subagentsAvailable?: boolean;
      botOwner?: { botId: string; canonical: boolean } | null;
      available: boolean;
    } | null>;
    ready: () => Promise<void>;
    rendererReady: () => Promise<void>;
    presentationReady: () => Promise<void>;
    refreshContext: () => Promise<void>;
    onVisibilityChanged: (cb: (payload: { visible: boolean }) => void) => () => void;
    sendCommand: (
      request: import('../shared/rightSidebarWindow').RsbWindowCommandRouteRequest,
    ) => Promise<import('../shared/rightSidebarWindow').RsbWindowCommandRouteResult>;
    setContext: (ctx: {
      sessionId: string | null;
      workdir: string | null;
      remoteHostId: string | null;
      deviceLinkDeviceId?: string | null;
      subagentsAvailable?: boolean;
      botOwner?: { botId: string; canonical: boolean } | null;
      available: boolean;
    }) => void;
    onStateChanged: (
      cb: (state: {
        detached: boolean;
        open: boolean;
        hostSessionId?: string | null;
        userClose?: boolean;
      }) => void,
    ) => () => void;
    onContextChanged: (
      cb: (ctx: {
        sessionId: string | null;
        workdir: string | null;
        remoteHostId: string | null;
        deviceLinkDeviceId?: string | null;
        subagentsAvailable?: boolean;
        botOwner?: { botId: string; canonical: boolean } | null;
        available: boolean;
      }) => void,
    ) => () => void;
    onTabHandoff: (
      callback: (handoff: import('../shared/rightSidebarWindow').RsbWindowTabHandoff) => void,
    ) => () => void;
    onYieldToSecondaryWindow?: (
      callback: (payload: import('../shared/secondaryWindow').SecondaryWindowYieldRightSidebarPayload) => void,
    ) => () => void;
    handoffToSecondaryWindow?: (
      payload: import('../shared/secondaryWindow').SecondaryWindowRightSidebarHandoffPayload,
    ) => Promise<boolean>;
    onCommand: (cb: (cmd: RsbWindowCommand) => void) => () => void;
  };

  resourceUsageWindow: {
    open: () => Promise<void>;
    close: () => Promise<void>;
    rendererReady: () => Promise<void>;
    presentationReady: () => Promise<void>;
    onSamplingActiveChanged: (cb: (active: boolean) => void) => () => void;
    onLocaleChanged: (
      cb: (locale: import('../shared/locale').SupportedLocale) => void,
    ) => () => void;
  };


  sidebarTabWindow: {
    navigateGroupTopic?: (
      tabId: string,
      target: import('../shared/sidebarTabWindow').SidebarGroupTopicNavigation,
    ) => Promise<boolean>;
    getState: () => Promise<import('../shared/sidebarTabWindow').SidebarTabWindowsState>;
    open?: (
      request: import('../shared/sidebarTabWindow').SidebarTabWindowOpenRequest,
    ) => Promise<void>;
    focus: (
      tabId: string,
      options?: import('../shared/sidebarTabWindow').SidebarTabWindowFocusOptions,
    ) => Promise<import('../shared/sidebarTabWindow').SidebarTabWindowFocusResult | void>;
    closeForTab: (tabId: string) => Promise<void>;
    returnTab?: (tabId: string) => Promise<boolean>;
    beginDragPreview?: (
      label: string,
      palette: import('../shared/sessionDragPreview').SessionDragPreviewPalette,
    ) => Promise<void>;
    endDragPreview?: () => void;
    onStateChanged: (
      cb: (state: import('../shared/sidebarTabWindow').SidebarTabWindowsState) => void,
    ) => () => void;
    onTabReturned?: (
      cb: (payload: import('../shared/sidebarTabWindow').SidebarTabReturnedPayload) => void,
    ) => () => void;
    getAssignment?: () => Promise<
      import('../shared/sidebarTabWindow').SidebarTabWindowAssignmentPayload | null
    >;
    onAssigned?: (
      cb: (
        assignment: import('../shared/sidebarTabWindow').SidebarTabWindowAssignmentPayload,
      ) => void,
    ) => () => void;
    rendererReady?: () => Promise<void>;
    presentationReady?: () => Promise<void>;
    mergeBack?: (
      request: import('../shared/sidebarTabWindow').SidebarTabWindowMergeBackRequest,
    ) => Promise<void>;
    adoptTab?: (
      request: import('../shared/sidebarTabWindow').SidebarTabWindowAdoptRequest,
    ) => Promise<boolean>;
    onCloseRequested?: (cb: () => void) => () => void;
    onTeardown?: (cb: () => void) => () => void;
    teardownDone?: () => Promise<void>;
    onVisibilityChanged?: (cb: (payload: { visible: boolean }) => void) => () => void;
    onLocaleChanged?: (
      cb: (locale: import('../shared/locale').SupportedLocale) => void,
    ) => () => void;
  };

  agentIsland: {
    setCompanionChats: (snapshot: import('../shared/agentIsland').AgentIslandCompanionChatsInput) => Promise<{ ok: true }>;
    onCompanionChatRead: (cb: (chat: import('../shared/agentIsland').AgentIslandCompanionChatRead, stamp: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void) => () => void;
    setVisibleSession: (sessionId: string | string[] | null) => Promise<{ ok: true }>;
    setEnabled: (enabled: boolean) => Promise<{ ok: true }>;
    consumeEntryAlert: (sessionId: string, islandEntryId: string) => Promise<{ ok: true; consumed: boolean }>;
    setRemoteSessions: (sessions: AgentIslandRemoteSessionInput[]) => Promise<{ ok: true }>;
    setSidebarVisibility?: (snapshot: import('../shared/agentIsland').AgentIslandSidebarVisibilityInput) => Promise<{ ok: true }>;
    setSoundSettings: (settings: AgentIslandSoundSettings) => Promise<{ ok: true }>;
    setMascotSkin: (skin: AgentIslandMascotSkin) => Promise<{ ok: true }>;
    setSubtleReminders: (enabled: boolean) => Promise<{ ok: true }>;
    setLiveActivity?: (enabled: boolean) => Promise<{ ok: true }>;
    getLiveActivitySupport?: () => Promise<{ ok: true; supported: boolean }>;
    setDisplayTarget: (target: AgentIslandDisplayTarget) => Promise<{ ok: true }>;
    getDisplayOptions: () => Promise<{
      ok: true;
      options: AgentIslandDisplayOption[];
      target?: AgentIslandDisplayTarget;
    }>;
    previewSound: (sound: AgentIslandSoundChoice) => Promise<{ ok: true }>;
    selectSoundFile: () => Promise<{ ok: true; path: string | null; name: string | null }>;
    onSessionActivity: (cb: (list: AgentIslandSessionActivity[]) => void) => () => void;
  };

  findInPage: (params: {
    text: string;
    forward?: boolean;
    findNext?: boolean;
    matchCase?: boolean;
  }) => Promise<number | null>;
  stopFindInPage: (action?: 'clearSelection' | 'keepSelection' | 'activateSelection') => void;
  onFindInPageResult: (
    callback: (result: {
      requestId: number;
      activeMatchOrdinal: number;
      matches: number;
      finalUpdate: boolean;
    }) => void,
  ) => () => void;
  onSelectionContextMenuAddToChat: (callback: () => void) => () => void;
  safeStorageStore: (key: string, value: string) => Promise<boolean>;
  safeStorageRead: (key: string) => Promise<string | null>;
  safeStorageRemove: (key: string) => Promise<{ success: boolean; error?: string }>;
  builtinApiKeyHas: (providerId: string) => Promise<boolean>;
  builtinApiKeyStore: (providerId: string, value: string) => Promise<void>;
  builtinApiKeyRemove: (
    providerId: string,
    ownerScope?: { dataOwnerId: string | null; ownerGeneration: number },
  ) => Promise<void>;
  ccSetDebugNet: (enabled: boolean) => Promise<{ ok: true }>;
  modelAccess: {
    getByokGroupQuota: () => Promise<import('../shared/modelAccess').ByokGroupQuotaSnapshot | null>;
    getByokStatus: () => Promise<import('../shared/modelAccess').ByokStatus>;
    retryByok: (pluginId?: string) => Promise<import('../shared/modelAccess').ByokRetryStatus>;
    getStatus: () => Promise<ModelAccessStatusPayload>;
    retry: () => Promise<ModelAccessStatusPayload>;
    rotate: () => Promise<ModelAccessStatusPayload>;
    onStatusChange: (callback: (status: ModelAccessStatusPayload) => void) => () => void;
  };
  authHasPersistedSessionHintSync: () => boolean;
  authGetOrgSplashSync?: () => DesktopActiveOrgSplash | null;
  authInitialize: () => Promise<{
    user: AuthUser | null;
    mode: 'signed-out' | 'local' | 'cloud';
    dataOwnerId: string | null;
    ownerGeneration: number;
    ownerBoundaryPending?: boolean;
    canEnterApp: boolean;
    isAuthenticated: boolean;
    isCanary: boolean;
    deviceId: string;
    hasAccountDeletionReceipt: boolean;
    accountDeletionRestored: boolean;
    credentialStoreUnavailable?: boolean;
    edition: 'cn' | 'global' | 'dev';
    recoveringSession?: boolean;
    hostUnavailable?: { reason: string } | null;
  }>;
  authGetLoginState: () => Promise<DesktopLoginActionResult>;
  authDispatchLoginAction: (action: DesktopLoginAction) => Promise<DesktopLoginActionResult>;
  authQrHandoffCreate: () => Promise<import('../shared/authIpc').DesktopQrHandoffResult>;
  authQrHandoffState: (handoffId: string) => Promise<import('../shared/authIpc').DesktopQrHandoffStateResult>;
  authQrHandoffDecide: (
    handoffId: string,
    approve: boolean,
  ) => Promise<import('../shared/authIpc').DesktopQrHandoffDecisionResult>;
  authGetCaptchaChallengeUrl: () => Promise<string>;
  authLogout: () => Promise<void>;
  authListAccounts: () => Promise<DesktopAccountSwitcherSnapshot>;
  authSyncAccounts: () => Promise<DesktopAccountSwitcherSnapshot>;
  authSwitchAccount: (accountKey: string, options?: { interruptConfirmed?: boolean }) => Promise<void>;
  authBeginAddAccount: () => Promise<DesktopLoginActionResult>;
  authCancelAddAccount: () => Promise<void>;
  authEnterLocal: () => Promise<AuthStateChangePayload>;
  authExitLocal: () => Promise<AuthStateChangePayload>;
  authRefresh: () => Promise<boolean>;
  authGetAccountDeletionAvailability: () => Promise<DesktopAccountDeletionAvailabilityResult>;
  authRequestAccountDeletionChallenge: () => Promise<DesktopAccountDeletionChallengeResult>;
  authConfirmAccountDeletion: (
    input: DesktopAccountDeletionConfirmInput,
  ) => Promise<DesktopAccountDeletionConfirmResult>;
  authGetAccountDeletionStatus: () => Promise<DesktopAccountDeletionStatusResult>;
  authClearAccountDeletionReceipt: () => Promise<void>;
  authConsumeAccountDeletionRestoredNotice: () => Promise<boolean>;
  authGetContactChangeAvailability: () => Promise<DesktopContactChangeAvailability>;
  authRequestContactChangeCurrentCode: () => Promise<DesktopContactChangeResult<DesktopContactChangeCodeSent>>;
  authVerifyContactChangeCurrentCode: (
    code: string,
  ) => Promise<DesktopContactChangeResult<DesktopContactChangeVerified>>;
  authRequestContactChangeNewCode: (value: string) => Promise<DesktopContactChangeResult<null>>;
  authConfirmContactChange: (input: {
    value: string;
    code: string;
  }) => Promise<DesktopContactChangeResult<DesktopContactChangeCompleted>>;
  authCancelContactChange: () => Promise<void>;
  onAuthStateChange: (callback: (state: AuthStateChangePayload) => void) => () => void;
  onAuthSessionExpired: (callback: (state: AuthSessionExpiredPayload) => void) => () => void;

  getAnalyticsSettings: () => Promise<AnalyticsSettingsPayload>;
  setAnalyticsEnabled: (enabled: boolean) => Promise<AnalyticsSettingsPayload>;
  resetAnalyticsEnabled: () => Promise<AnalyticsSettingsPayload>;
  acceptPrivacyConsent: () => Promise<AnalyticsSettingsPayload>;
  acceptLegalTermsUpdate: () => Promise<AnalyticsSettingsPayload>;
  onAnalyticsSettingsChange: (callback: (payload: AnalyticsSettingsPayload) => void) => () => void;

  getCrashDiagnosis: () => Promise<import('../shared/crashDiagnosis').CrashDiagnosisSummary | null>;
  prepareCrashDiagnosis: () => Promise<import('../shared/crashDiagnosis').CrashDiagnosisEvidence | null>;
  dismissCrashDiagnosis: () => Promise<void>;
  consumeStartupResumeInterruptedTasks: () => Promise<boolean>;

  profileGetState: () => Promise<{
    name: string;
    avatarUrl: string | null;
  }>;
  profileChooseAvatar: (owner: import('../shared/dataOwnerPush').DataOwnerPushStamp) => Promise<{
    canceled: boolean;
    previewDataUrl?: string;
  }>;
  profileUpdate: (params: {
    name: string | null;
    avatar:
      | { type: 'keep' }
      | { type: 'set'; data: Uint8Array; mimeType: 'image/png' | 'image/jpeg' }
      | { type: 'reset' };
  }) => Promise<{ ok: true }>;

  feishuBot: {
    getState: () => Promise<{
      status: FeishuBotStatus;
      appId: string | null;
      appSecret: string | null;
      hasSecret: boolean;
      ownerOpenId: string | null;
      error?: string;
      lifecycleAnnouncement: boolean;
      service: 'feishu' | 'lark';
    }>;
    save: (payload: { appId: string; appSecret: string; service: 'feishu' | 'lark' }) => Promise<{
      verdict: 'connected' | 'conflict' | 'error' | 'pending';
    }>;
    reconnect: () => Promise<{
      verdict: 'connected' | 'conflict' | 'error';
    }>;
    clear: () => Promise<{ ok: true }>;
    setLifecycleAnnouncement: (enabled: boolean) => Promise<{ ok: true }>;
    registrationBegin: (service: 'feishu' | 'lark') => Promise<FeishuBotRegistrationBeginResult>;
    registrationCancel: (runId?: number) => Promise<{ ok: true }>;
    onStatusChange: (
      callback: (update: {
        status: FeishuBotStatus;
        error?: string;
        botAppId: string | null;
        ownerOpenId: string | null;
      }) => void,
    ) => () => void;
    onConflict: (callback: (payload: { appId: string }) => void) => () => void;
    onRegistrationStatus: (
      callback: (payload: FeishuBotRegistrationStatusPayload) => void,
    ) => () => void;
  };

  discordBot: {
    reconnect: () => Promise<{ status: DiscordBotTransportStatus; ownerUserId: string | null }>;
    getStatus: () => Promise<{
      status: DiscordBotTransportStatus;
      ownerUserId: string | null;
      lifecycleAnnouncement: boolean;
    }>;
    setConfig: (payload: { token: string; ownerUserId: string }) => Promise<{
      status: DiscordBotTransportStatus;
      saveErrorStatus?: DiscordBotTransportStatus;
      ownerUserId: string | null;
    }>;
    disconnect: () => Promise<{
      status: DiscordBotTransportStatus;
    }>;
    setLifecycleAnnouncement: (enabled: boolean) => Promise<{
      ok: boolean;
      lifecycleAnnouncement: boolean;
    }>;
    checkSessionAuth: () => Promise<DiscordBotSessionAuthCheckResult>;
    listChannels: () => Promise<DiscordBotChannelListing>;
    getChannelAccess: () => Promise<DiscordBotChannelAccess>;
    setChannelAccess: (access: DiscordBotChannelAccess) => Promise<DiscordBotChannelAccess>;
    onStatusChange: (
      callback: (update: { status: DiscordBotTransportStatus }) => void,
    ) => () => void;
  };

  telegramBot: {
    getStatus: () => Promise<{
      status: TelegramBotTransportStatus;
      ownerUserId: string | null;
      botUsername: string | null;
    }>;
    setConfig: (payload: { token: string; ownerUserId: string }) => Promise<{
      status: TelegramBotTransportStatus;
      saveErrorStatus?: TelegramBotTransportStatus;
      saveTimedOut?: boolean;
      ownerUserId: string | null;
      botUsername: string | null;
    }>;
    disconnect: () => Promise<{
      status: TelegramBotTransportStatus;
    }>;
    setOnline: (payload: { online: boolean }) => Promise<{
      status: TelegramBotTransportStatus;
    }>;
    checkSessionAuth: () => Promise<DiscordBotSessionAuthCheckResult>;
    getBehavior: () => Promise<TelegramBotBehavior>;
    setBehavior: (patch: Partial<TelegramBotBehavior>) => Promise<TelegramBotBehavior>;
    listGroups: () => Promise<{
      groups: Array<{ chatId: string; chatName: string | null; activation: 'mention' | 'always' }>;
    }>;
    setGroupActivation: (payload: {
      chatId: string;
      mode: 'mention' | 'always';
    }) => Promise<unknown>;
    getPersona: () => Promise<{ botName: string; soul: string }>;
    setPersona: (payload: {
      botName?: string;
      soul?: string;
      syncProfile?: boolean;
    }) => Promise<{ persona: { botName: string; soul: string }; profileSynced?: boolean }>;
    onStatusChange: (
      callback: (update: {
        status: TelegramBotTransportStatus;
        botUsername: string | null;
      }) => void,
    ) => () => void;
  };

  botImConnection: {
    getPersonalReplyTarget?: (payload: {
      channel: import('../shared/botImConnection').PersonalReplyTargetChannel;
    }) => Promise<import('../shared/botImConnection').PersonalReplyTargetState>;
    setPersonalReplyTarget?: (payload: {
      channel: import('../shared/botImConnection').PersonalReplyTargetChannel;
      companionBotId: string | null;
    }) => Promise<import('../shared/botImConnection').PersonalReplyTargetState>;
    onPersonalReplyTargetChanged?: (
      listener: (state: import('../shared/botImConnection').PersonalReplyTargetState) => void,
    ) => () => void;
    getPersonalChannel?: (payload: {
      channel: import('../shared/botImConnection').PersonalChannelState['channel'];
    }) => Promise<import('../shared/botImConnection').PersonalChannelState>;
    setPersonalChannelProject?: (payload: {
      channel: import('../shared/botImConnection').PersonalChannelState['channel'];
      projectDir: string | null;
    }) => Promise<import('../shared/botImConnection').PersonalChannelState>;
    onPersonalChannelChanged?: (
      listener: (state: import('../shared/botImConnection').PersonalChannelState) => void,
    ) => () => void;
    getIMessageConfig?: (payload: { id: string }) => Promise<import('../shared/botImConnection').BotIMessageConfig>;
    updateIMessageConfig?: (payload: { id: string; config: import('../shared/botImConnection').BotIMessageUpdateInput }) => Promise<import('../shared/botImConnection').BotImConnectionListPayload>;

    list: () => Promise<import('../shared/botImConnection').BotImConnectionListPayload>;
    add: (
      payload: import('../shared/botImConnection').BotImConnectionAddInput,
    ) => Promise<import('../shared/botImConnection').BotImConnectionAddResult>;
    remove: (payload: {
      id: string;
    }) => Promise<import('../shared/botImConnection').BotImConnectionRemoveResult>;
    listGroups: (payload: {
      id: string;
    }) => Promise<import('../shared/botImConnection').BotImConnectionGroupsPayload>;
    setGroupActivation: (payload: {
      id: string;
      chatId: string;
      mode: import('../shared/botImConnection').BotImGroupActivationMode;
    }) => Promise<import('../shared/botImConnection').BotImConnectionGroupsPayload>;
    setFeishuReplySetting?: (payload: import('../shared/botImConnection').FeishuReplySettingInput) => Promise<import('../shared/botImConnection').BotImConnectionListPayload>;
    listDiscordChannels?: (payload: {
      id: string;
    }) => Promise<import('../shared/botImConnection').BotImDiscordChannelsPayload>;
    setDiscordChannelAccess?: (payload: {
      id: string;
      access: import('../shared/botImConnection').BotImDiscordChannelAccess;
    }) => Promise<import('../shared/botImConnection').BotImDiscordChannelsPayload>;
    listLanes: (payload: {
      id: string;
    }) => Promise<import('../shared/botImConnection').BotImConnectionLanesPayload>;
    resetLane: (payload: {
      id: string;
      sessionId: string;
    }) => Promise<import('../shared/botImConnection').BotImConnectionLanesPayload>;
    archiveLane?: (payload: {
      id: string;
      sessionId: string;
    }) => Promise<import('../shared/botImConnection').BotImConnectionLanesPayload>;
    listAdoptable: () => Promise<import('../shared/botImConnection').BotImAdoptablePersonalBotsPayload>;
    adopt: (
      payload: import('../shared/botImConnection').BotImAdoptPersonalBotInput,
    ) => Promise<import('../shared/botImConnection').BotImConnectionAddResult>;
    feishuRegistrationBegin: (payload: {
      botId: string;
      service: 'feishu' | 'lark';
    }) => Promise<import('../shared/botImConnection').BotImFeishuRegistrationBeginResult>;
    feishuRegistrationCancel: (runId?: number) => Promise<{ ok: true }>;
    onFeishuRegistrationStatus: (
      listener: (
        payload: import('../shared/botImConnection').BotImFeishuRegistrationStatus,
      ) => void,
    ) => () => void;
    wecomRegistrationBegin?: (payload: {
      botId: string;
    }) => Promise<import('../shared/botImConnection').BotImWecomRegistrationBeginResult>;
    wecomRegistrationCancel?: (runId?: number) => Promise<{ ok: true }>;
    onWecomRegistrationStatus?: (
      listener: (
        payload: import('../shared/botImConnection').BotImWecomRegistrationStatus,
      ) => void,
    ) => () => void;
    onChanged: (
      listener: (payload: import('../shared/botImConnection').BotImConnectionListPayload) => void,
    ) => () => void;
  };

  dingtalkBot: {
    getState: () => Promise<{
      status: DingTalkBotTransportStatus;
      appKey: string | null;
      hasSecret: boolean;
      ownerUserId: string | null;
    }>;
    save: (payload: { appKey: string; appSecret: string }) => Promise<{
      status: DingTalkBotTransportStatus;
      appKey: string | null;
      hasSecret: boolean;
      ownerUserId: string | null;
    }>;
    reconnect: () => Promise<{
      status: DingTalkBotTransportStatus;
      appKey: string | null;
      hasSecret: boolean;
      ownerUserId: string | null;
    }>;
    clear: () => Promise<{ ok: true }>;
    onStatusChange: (
      callback: (update: { status: DingTalkBotTransportStatus }) => void,
    ) => () => void;
    onOwnerChange: (callback: (update: { ownerUserId: string }) => void) => () => void;
  };

  wecomBot: {
    getStatus: () => Promise<{
      status: WecomBotTransportStatus;
      botId: string | null;
      ownerUserId: string | null;
      lifecycleAnnouncement?: boolean;
    }>;
    setConfig: (payload: { botId: string; secret: string }) => Promise<{
      status: WecomBotTransportStatus;
      saveErrorStatus?: WecomBotTransportStatus;
      botId: string | null;
      ownerUserId: string | null;
      lifecycleAnnouncement?: boolean;
    }>;
    reconnect: () => Promise<{
      status: WecomBotTransportStatus;
      botId: string | null;
      ownerUserId: string | null;
      lifecycleAnnouncement?: boolean;
    }>;
    disconnect: () => Promise<{
      status: WecomBotTransportStatus;
      botId: string | null;
      ownerUserId: string | null;
      lifecycleAnnouncement?: boolean;
    }>;
    setLifecycleAnnouncement?: (
      enabled: boolean,
    ) => Promise<{ ok: true; lifecycleAnnouncement: boolean }>;
    registrationBegin?: () => Promise<WecomBotRegistrationBeginResult>;
    registrationCancel?: (runId?: number) => Promise<{ ok: true }>;
    onRegistrationStatus?: (
      callback: (payload: WecomBotRegistrationStatusPayload) => void,
    ) => () => void;
    onStatusChange: (
      callback: (update: {
        status: WecomBotTransportStatus;
        botId: string | null;
        ownerUserId: string | null;
        lifecycleAnnouncement?: boolean;
      }) => void,
    ) => () => void;
  };

  wechatBot: {
    getState: () => Promise<WechatBotState>;
    authorize: () => Promise<{ started: true }>;
    cancelAuthorization: () => Promise<{ ok: true }>;
    unbind: () => Promise<{ ok: true }>;
    getChannelSettings: () => Promise<WechatChannelSettingsState>;
    setCompanion: (botId: string | null, options?: { allowReassign?: boolean }) => Promise<WechatChannelSettingsState>;
    onChannelSettingsChange: (callback: (state: WechatChannelSettingsState) => void) => () => void;
    chooseWorkingDirectory: () => Promise<{
      canceled: boolean;
      state: WechatChannelSettingsState;
    }>;
    resetWorkingDirectory: () => Promise<WechatChannelSettingsState>;
    onStateChange: (callback: (state: WechatBotState) => void) => () => void;
  };

  appReadyForBot: () => Promise<{ ok: true }>;

  syncDesktopCcPrefs: (prefs: {
    model: string;
    effort: string;
    permissionMode: string;
    fastMode: boolean | 'ultrafast';
    providerId: string | null;
  }, owner: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void;

  syncNewMakerDraft: (snapshot: {
    appDefaultModelRequestId?: string;
    ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp;
    selectedRoute?: import('../shared/botModelChain').BotModelRoute;
    selectedAppDefaultRoute?: import('../shared/botModelChain').BotModelRoute;
    selectedOverlay?: import('../shared/appDefaultModelSelection').AppDefaultModelOverlay;
    selectedModelGroup?: import('../shared/modelGroups').ModelGroupSelection;
    permissionMode?: string;
    selectedPluginEngine?: import('../shared/pluginEngines').NewTaskPluginEngineSelection;
    lastByVendor: Partial<
      Record<
        'cc' | 'codex' | 'pi',
        { model?: string; effort?: string; permissionMode?: string; providerId?: string | null }
      >
    >;
    modelChosenByVendor: Partial<Record<'cc' | 'codex' | 'pi', boolean>>;
    fastModeByModel: Record<string, boolean | 'ultrafast'>;
    effortByModel: Record<string, string>;
    providerModelMemory?: Record<
      string,
      {
        effortByModel: Record<string, string>;
        fastByModel: Record<string, boolean | 'ultrafast'>;
      }
    >;
    agentDeviceModelMemory?: Record<
      string,
      Record<
        string,
        {
          effortByModel: Record<string, string>;
          fastByModel: Record<string, boolean | 'ultrafast'>;
        }
      >
    >;
    worktreeEnabled: boolean;
    worktreeMode?: import('@cindy/maker-shared/worktree-paths').WorktreeMode;
  }) => void;

  workerPermissionPreference: (request?: { kind: 'reset'; confirmedFullAccess: boolean }) => Promise<unknown>;
  syncWorkerCreationPrefs: (snapshot: {
    workerPermissionMode: 'auto' | 'bypassPermissions' | null;
    selection?: import('../shared/workerCreationSelection').WorkerCreationSelection | null;
    roles?: import('@cindy/device-link').OrcaWorkerRoles | null;
    ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp;
    resetRequestId?: string;
  }) => void;

  syncProviderModelMemory: (
    snapshot: Record<
      string,
      { effortByModel: Record<string, string>; fastByModel: Record<string, boolean | 'ultrafast'> }
    >,
  ) => void;

  setSessionModelPref: (pref: import('../shared/sessionModelPreference').SessionModelPreference) => Promise<void>;
  syncSessionModelPref: (receipt: import('../shared/sessionModelPreference').SessionPreferenceReceipt,
    result: import('../shared/sessionModelPreference').SessionPreferenceAck) => void;

  onMakerDraftPrefApply: (
    cb: (payload: {
      selectDraftAgent?: true;
      appDefaultSelection?: import('../shared/appDefaultModelSelection').AppDefaultModelSelection;
      agent?: 'claude-code' | 'codex' | 'pi' | 'acp';
      providerId?: string;
      modelId?: string;
      active: boolean;
      markModelChoice?: boolean;
      taskProviderId?: string;
      effort?: string;
      fast?: boolean | 'ultrafast';
      thinking?: boolean;
      modelGroup?: { type: 'route'; id: string } | null;
      permissionMode?: import('./lib/userPreferences.types').PermissionMode;
      deviceId?: string;
      agentDeviceId?: string;
      agentDeviceName?: string;
    }) => void,
  ) => () => void;

  onMakerWorktreePrefApply: (cb: (payload: { worktreeEnabled: boolean; worktreeMode?: 'on-demand' }) => void) => () => void;

  getNewMakerWorktreeBranchPreference: (
    baseRepo: string,
  ) => Promise<NewMakerWorktreeBranchPreferenceSnapshot | null>;

  applyNewMakerWorktreeBranchPreference: (
    baseRepo: string,
    sourceBranch: string,
  ) => Promise<NewMakerWorktreeBranchPreferenceSnapshot>;

  onNewMakerWorktreeBranchChanged: (
    cb: (snapshot: NewMakerWorktreeBranchPreferenceSnapshot) => void,
  ) => () => void;

  getPeerInboxSnapshot: () => Promise<import('../shared/peerInbox').PeerInboxSnapshot>;
  getPeerInboxThread: (
    threadId: string,
  ) => Promise<import('../shared/peerInbox').PeerInboxActionResult<import('../shared/peerInbox').PeerInboxThread>>;
  runPeerInboxAction: (
    action: import('../shared/peerInbox').PeerInboxAction,
  ) => Promise<import('../shared/peerInbox').PeerInboxActionResult>;
  onPeerInboxChanged: (cb: () => void) => () => void;
  onWorkerCreationPrefsApply: (
    cb: (payload: {
      workerPermissionMode: 'auto' | 'bypassPermissions' | null;
      ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp;
      resetRequest?: { id: string; confirmedFullAccess: boolean; expiresAt: number };
    }) => void,
  ) => () => void;

  onWorkerRolesApplyRequest: (
    cb: (payload: {
      mutation: import('@cindy/device-link').OrcaWorkerRolesMutation;
      ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp;
    }) => void,
  ) => () => void;

  onMakerSessionPrefApply: (cb: (payload: import('../shared/sessionModelPreference').SessionPreferencePush) => void) => () => void;

  binding: {
    resolveSession: (sessionId: string) => Promise<{
      attached: boolean;
      identity?: { channel: string; botContextId: string; userId: string; scopeKey?: string } | null;
      displayName?: string | null;
    }>;
    revoke: (sessionId: string) => Promise<{
      ok: true;
      alreadyDetached?: boolean;
    }>;
    listAttached: () => Promise<{ sessionIds: string[] }>;
    onChanged: (
      callback: (payload?: {
        sessionId: string | null;
        attached: boolean;
        channel: string | null;
        userId: string | null;
      } | { unavailable: true }) => void,
    ) => () => void;
  };

  checkEnvironment: () => Promise<EnvCheckResult>;
  onBinaryDownloadProgress: (
    callback: (payload: BinaryDownloadProgressPayload) => void,
  ) => () => void;
  checkAppUpdate: () => Promise<{
    hasUpdate: boolean;
    action?: 'relaunch' | 'none';
    version?: string;
    error?: 'manifest_failed' | 'download_failed';
  }>;
  onAppUpdateProgress: (callback: (payload: AppUpdateProgressPayload) => void) => () => void;
  fileBrowser: {
    listDir: (params: {
      includeIgnored?: boolean;
      remoteHostId?: string | null;
      workdir: string;
      relPath?: string;
      hideMetaFiles?: boolean;
      docMode?: boolean;
      showIgnoredDirs?: boolean;
    }) => Promise<
      Array<{
        name: string;
        relPath: string;
        type: 'file' | 'directory';
        size: number;
        mtimeMs: number;
        symlinkTarget?: string;
      }>
    >;
    listAllFiles: (params: {
      remoteHostId?: string | null;
      workdir: string;
      cap?: number;
    }) => Promise<{
      files: string[];
      truncated: boolean;
      elapsedMs: number;
      error?: string;
    }>;
    readFile: (params: {
      remoteHostId?: string | null;
      workdir: string;
      relPath: string;
    }) => Promise<
      | {
          ok: true;
          data: {
            relPath: string;
            content: string;
            size: number;
            mtimeMs: number;
            truncated: boolean;
            resolvedPath?: string;
          };
        }
      | { ok: false; code: 'BINARY_FILE' | 'READ_FAILED'; message?: string }
      | {
          ok: false;
          code: 'OVERSIZE';
          stat: { relPath: string; type: 'file'; size: number; mtimeMs: number };
        }
    >;
    writeFile: (params: {
      remoteHostId?: string | null;
      workdir: string;
      relPath: string;
      content: string;
      expectedResolvedPath?: string;
    }) => Promise<{ ok: true; size: number; mtimeMs: number; resolvedPath?: string } | { ok: false; message: string }>;
    createFile: (params: {
      remoteHostId?: string | null;
      workdir: string;
      relPath: string;
    }) => Promise<
      | {
          ok: true;
          stat: { relPath: string; type: 'file' | 'directory'; size: number; mtimeMs: number };
        }
      | { ok: false; message: string }
    >;
    createFolder: (params: {
      remoteHostId?: string | null;
      workdir: string;
      relPath: string;
    }) => Promise<
      | {
          ok: true;
          stat: { relPath: string; type: 'file' | 'directory'; size: number; mtimeMs: number };
        }
      | { ok: false; message: string }
    >;
    deleteEntry: (params: {
      remoteHostId?: string | null;
      workdir: string;
      relPath: string;
    }) => Promise<{ ok: true } | { ok: false; message: string }>;
    renameEntry: (params: {
      remoteHostId?: string | null;
      workdir: string;
      fromRel: string;
      toRel: string;
    }) => Promise<
      | {
          ok: true;
          stat: { relPath: string; type: 'file' | 'directory'; size: number; mtimeMs: number };
        }
      | { ok: false; message: string }
    >;
    stat: (params: {
      remoteHostId?: string | null;
      workdir: string;
      relPath: string;
      canonicalDirectory?: boolean;
    }) => Promise<{
      relPath: string;
      type: 'file' | 'directory';
      size: number;
      mtimeMs: number;
      resolvedPath?: string;
    }>;
    startWatch: (params: {
      remoteHostId?: string | null;
      workdir: string;
      hideMetaFiles?: boolean;
      showIgnoredDirs?: boolean;
    }) => Promise<{ ok: boolean }>;
    stopWatch: (params: {
      remoteHostId?: string | null;
      workdir: string;
    }) => Promise<{ ok: boolean }>;
    onEvent: (
      cb: (event: {
        workdir: string;
        type: 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir';
        relPath: string;
      }) => void,
    ) => () => void;
    fetchRemote: (params: {
      workdir: string;
      relPath: string;
      size: number;
      mtimeMs: number;
      remoteHostId?: string | null;
      deviceId?: string | null;
      requestId?: string;
    }) => Promise<{ ok: true; cachePath: string; stale: boolean } | { ok: false; message: string }>;
    readCached: (params: {
      cachePath: string;
    }) => Promise<
      | { ok: true; kind: 'text'; content: string; truncated: boolean }
      | { ok: true; kind: 'binary' }
      | { ok: false; message: string }
    >;
    cachePut: (params: {
      workdir: string;
      relPath: string;
      size: number;
      mtimeMs: number;
      content: string;
      remoteHostId?: string | null;
      deviceId?: string | null;
    }) => Promise<{ ok: boolean }>;
    onTransferProgress: (
      cb: (event: {
        workdir: string;
        relPath: string;
        received: number;
        total: number;
        phase?: 'pack' | 'upload' | 'download' | 'extract';
        requestId?: string;
      }) => void,
    ) => () => void;
    previewHtml: (params: {
      origin:
        | { kind: 'local' }
        | { kind: 'device'; deviceId: string; ssh?: { sessionId: string; remoteHostId: string } }
        | { kind: 'ssh'; remoteHostId: string };
      workdir: string;
      absPath: string;
      requestId?: string;
    }) => Promise<{ ok: true; url: string }>;
    cancelHtmlPreview: (requestId: string) => Promise<{ ok: true }>;
    chatFetch: (params: {
      origin:
        | { kind: 'device'; deviceId: string; ssh?: { sessionId: string; remoteHostId: string } }
        | { kind: 'ssh'; remoteHostId: string };
      workdir: string;
      absPath: string;
      requestId?: string;
    }) => Promise<
      | { ok: true; cachePath: string; stale: boolean; size: number }
      | {
          ok: false;
          code: 'BAD_ARGS' | 'OUTSIDE_WORKDIR' | 'FORBIDDEN' | 'NOT_FOUND' | 'FETCH_FAILED';
          message?: string;
        }
    >;
    chatDownload: (params: {
      origin:
        | { kind: 'device'; deviceId: string; ssh?: { sessionId: string; remoteHostId: string } }
        | { kind: 'ssh'; remoteHostId: string };
      workdir: string;
      absPath: string;
      requestId?: string;
    }) => Promise<
      | { ok: true; path: string; stale: boolean; skipped: number }
      | {
          ok: false;
          code:
            | 'BAD_ARGS'
            | 'OUTSIDE_WORKDIR'
            | 'FORBIDDEN'
            | 'NOT_FOUND'
            | 'FETCH_FAILED'
            | 'REMOTE_UNSUPPORTED'
            | 'NO_SPACE';
          message?: string;
        }
    >;
    chatCancel: (requestId: string) => Promise<void>;
    uploadChatFolder: (params: {
      deviceId: string;
      file: File;
      requestId: string;
    }) => Promise<
      | { ok: true; path: string; size: number }
      | { ok: false; code: 'REMOTE_UNSUPPORTED' | 'TRANSFER_FAILED' }
    >;
    chatStat: (params: {
      origin:
        | { kind: 'device'; deviceId: string; ssh?: { sessionId: string; remoteHostId: string } }
        | { kind: 'ssh'; remoteHostId: string };
      workdir: string;
      absPath: string;
      modifiedWindow?: { startMs: number; endMs: number | null };
    }) => Promise<import('../shared/chatFileStat').ChatFileStatResult>;
    chatResolveHome?: (params: {
      origin: { kind: 'ssh'; remoteHostId: string };
      href: string;
    }) => Promise<{ status: 'unique' | 'none'; candidates: string[]; kind?: 'file' | 'directory' }>;
  };
  search: {
    start: (params: {
      sessionId?: string | null;
      clientSearchId?: string;
      remoteHostId?: string | null;
      workdir: string;
      query: string;
      caseSensitive: boolean;
      maxMatches: number;
    }) => Promise<
      | {
          ok: true;
          searchId: string;
          replay?: Array<
            | {
                type: 'match';
                searchId: string;
                relPath: string;
                lineNumber: number;
                lineText: string;
                submatches: Array<{ start: number; end: number }>;
              }
            | {
                type: 'end';
                searchId: string;
                truncated: boolean;
                totalMatches: number;
                totalFiles: number;
              }
            | { type: 'error'; searchId: string; message: string }
          >;
        }
      | { ok: false; message: string; code?: string }
    >;
    cancel: (params: { searchId: string; remoteHostId?: string | null }) => Promise<{ ok: true }>;
    onEvent: (
      cb: (
        event:
          | {
              type: 'match';
              searchId: string;
              relPath: string;
              lineNumber: number;
              lineText: string;
              submatches: Array<{ start: number; end: number }>;
            }
          | {
              type: 'end';
              searchId: string;
              truncated: boolean;
              totalMatches: number;
              totalFiles: number;
            }
          | { type: 'error'; searchId: string; message: string },
      ) => void,
    ) => () => void;
  };
  showOpenDirectoryDialog: () => Promise<{ canceled: boolean; path?: string }>;
  openExternal: (url: string) => Promise<{ success: boolean }>;
  openChatGPTApp: () => Promise<{ success: boolean }>;

  openFileInBrowser: (filePathOrUrl: string) => Promise<{ success: true }>;

  notificationShowSessionEvent: (payload: {
    sessionId: string;
    title: string;
    kind: 'done' | 'error' | 'needs-reply';
    inputHandoffRequestId?: string;
    remoteDeviceId?: string;
    alertEventId?: string;
    channels?: { desktop?: boolean; feishu?: boolean; mobile?: boolean };
    markAttention?: boolean;
  }) => Promise<void>;
  notificationSetDesktopEnabled?: (enabled: boolean) => Promise<{ ok: true }>;
  wecomGroupNotification: {
    getState: () => Promise<{ configured: boolean; enabled: boolean; maskedKey?: string }>;
    saveAndTest: (
      webhookUrl: string,
      testMessage: string,
    ) => Promise<{ configured: boolean; enabled: boolean; maskedKey?: string }>;
    test: (testMessage: string) => Promise<{ ok: true }>;
    setEnabled: (
      enabled: boolean,
    ) => Promise<{ configured: boolean; enabled: boolean; maskedKey?: string }>;
    clear: () => Promise<{ configured: boolean; enabled: boolean }>;
  };
  notificationSetAppAttentionCount: (
    snapshot: import('../shared/sessionAttention').AppAttentionSnapshot,
  ) => Promise<void>;
  menubarSetDeviceIconPrefs: (
    prefs: import('../shared/menubarDeviceIcons').MenubarDeviceIconPrefs,
  ) => Promise<void>;
  notificationMarkSessionAttention: (sessionId: string) => Promise<void>;
  notificationMarkSessionUnread?: (sessionId: string) => Promise<{ marked: boolean; completionToken?: string }>;
  notificationListManualUnread?: () => Promise<string[]>;
  notificationClearSessionAttention: (
    sessionId: string,
    intent?: 'explicit' | 'passive',
    expectedCompletionToken?: string,
  ) => Promise<void>;
  onSessionAttentionCleared: (callback: (payload: unknown) => void) => () => void;
  onSessionAttentionMarked?: (callback: (payload: unknown) => void) => () => void;
  onNotificationFocusSession: (callback: (sessionId: string) => void) => () => void;

  onRsbBrowserPopup: (
    callback: (payload: {
      url: string;
      disposition: string;
      openerTabId?: string;
      openerSessionId?: string;
      nativePopupSurfaceId?: string;
    }) => void,
  ) => () => void;

  rsbNativePopup: {
    claim: (
      input: import('../shared/rsbNativePopup').RsbNativePopupClaimInput,
    ) => Promise<import('../shared/rsbNativePopup').RsbNativePopupClaimResult>;
    setBounds: (input: {
      surfaceId: string;
      bounds: import('../shared/rsbNativePopup').RsbNativePopupBounds;
      visible: boolean;
      focus?: boolean;
    }) => Promise<{ ok: true }>;
    command: (
      input: { surfaceId: string } & import('../shared/rsbNativePopup').RsbNativePopupCommand,
    ) => Promise<{ ok: true }>;
    close: (input: { surfaceId: string }) => Promise<{ ok: true }>;
    onEvent: (
      callback: (event: import('../shared/rsbNativePopup').RsbNativePopupEvent) => void,
    ) => () => void;
  };

  onRsbBrowserFocusUrlBar: (callback: () => void) => () => void;

  onRsbBrowserCommand: (
    callback: (payload: {
      command:
        | 'go-back'
        | 'go-forward'
        | 'reload'
        | 'close-tab'
        | 'right-tab-prev'
        | 'right-tab-next'
        | 'app-shortcut';
      shortcutId?: import('../shared/appShortcuts').AppShortcutId;
    }) => void,
  ) => () => void;

  onDeepLinkNavigate: (
    callback: (
      payload:
        | { type: 'session'; id: string; deviceId?: string; messageClientId?: string; islandEntryId?: string }
        | { type: 'chat-message'; groupId: string; messageId: string; threadRootId?: string; conversationKind?: 'direct' }
        | { type: 'project'; workingDir: string }
        | { type: 'new-session'; workingDir: string }
        | { type: 'share-import'; filePath: string }
        | { type: 'provider-import'; importId: string }
        | { type: 'shared-task-join'; invitation: string; server: string; link?: string }
        | { type: 'chat-invite'; token: string }
        | { type: 'chat-invite-malformed' }
        | { type: 'public-group'; address: string }
        | { type: 'provider-share-join'; link: string }
        | { type: 'plugin'; pluginId: string }
        | { type: 'local-plugin-share'; snapshotId: string }
        | { type: 'installed-plugin'; ghostId?: string }
        | { type: 'ask'; plugin?: string; namespace?: string | null; prompt?: string }
        | { type: 'gift-card'; code: string }
        | { type: 'settings-navigation'; target: import('@cindy/maker-shared/settings-navigation').SettingsNavigationTarget; orgImConnect?: 'wecom' | 'dingtalk' }
        | { type: 'plugin-engine-settings'; engineKey: string }
        | { type: 'device-management' }
        | { type: 'settings'; tab: 'voice-input' | 'providers' | 'billing' | 'remote-control' | 'builtin-tools' | 'im-bot' | 'model-groups'; focusDeviceId?: string; connect?: string; intent?: 'topup'; imGroup?: 'cindy' | 'personal'; imApp?: 'wechat' | 'feishu' | 'telegram' | 'slack' | 'discord' | 'wecom' | 'dingtalk' | 'x' },
    ) => void,
  ) => () => void;

  takePendingDeepLink: () => Promise<
    | { type: 'session'; id: string; deviceId?: string; messageClientId?: string; islandEntryId?: string }
        | { type: 'chat-message'; groupId: string; messageId: string; threadRootId?: string; conversationKind?: 'direct' }
    | { type: 'project'; workingDir: string }
    | { type: 'new-session'; workingDir: string }
    | { type: 'share-import'; filePath: string }
    | { type: 'provider-import'; importId: string }
    | { type: 'shared-task-join'; invitation: string; server: string; link?: string }
    | { type: 'chat-invite'; token: string }
    | { type: 'chat-invite-malformed' }
    | { type: 'public-group'; address: string }
    | { type: 'provider-share-join'; link: string }
    | { type: 'plugin'; pluginId: string }
    | { type: 'local-plugin-share'; snapshotId: string }
    | { type: 'installed-plugin'; ghostId?: string }
    | { type: 'ask'; plugin?: string; namespace?: string | null; prompt?: string }
    | { type: 'gift-card'; code: string }
    | { type: 'settings-navigation'; target: import('@cindy/maker-shared/settings-navigation').SettingsNavigationTarget; orgImConnect?: 'wecom' | 'dingtalk' }
    | { type: 'plugin-engine-settings'; engineKey: string }
    | { type: 'device-management' }
    | { type: 'settings'; tab: 'voice-input' | 'providers' | 'billing' | 'remote-control' | 'builtin-tools' | 'im-bot' | 'model-groups'; focusDeviceId?: string; connect?: string; intent?: 'topup'; imGroup?: 'cindy' | 'personal'; imApp?: 'wechat' | 'feishu' | 'telegram' | 'slack' | 'discord' | 'wecom' | 'dingtalk' | 'x' }
    | null
  >;

  regionScreenshotCompose?: {
    onWake: (callback: () => void) => () => void;
    take: () => Promise<import('../shared/regionScreenshot').RegionScreenshotComposeRequest | null>;
    start: (target: import('../shared/regionScreenshot').RegionScreenshotComposeTarget) => Promise<boolean>;
  };

  readTextFilePreview: (params: { filePath: string }) => Promise<{
    success: boolean;
    error?: string;
    reason?: 'oversize' | 'not_found' | 'forbidden' | 'read_failed';
    data?: string;
    size: number;
    limitMb?: number;
  }>;
  listFileOpeners: (filePath: string) => Promise<import('../shared/openPathResult').PluginFileOpener[]>;
  openWithPlugin: (filePath: string, instanceId: string) => Promise<boolean>;
  openPath: (filePath: string) => Promise<import('../shared/openPathResult').OpenPathResult>;

  listOpenWithApps: (params: { filePath: string }) => Promise<{
    success: boolean;
    apps: Array<{ id: string; label: string; iconDataUrl?: string }>;
    error?: string;
  }>;
  openFileWithApp: (params: { filePath: string; appId: string }) => Promise<void>;

  stageChatAttachment: (params: { sourcePath: string; suggestedName: string }) => Promise<
    | { success: true; path: string }
    | {
        success: false;
        code:
          | 'invalid_source'
          | 'forbidden'
          | 'not_found'
          | 'not_file'
          | 'unsupported_type'
          | 'copy_failed';
      }
  >;

  cleanupStagedChatAttachments: (filePaths: readonly string[]) => Promise<void>;

  saveChatAttachmentAs: (params: { sourcePath: string; suggestedName: string }) => Promise<
    | { status: 'saved'; savedPath: string }
    | { status: 'canceled' }
    | {
        status: 'error';
        code:
          | 'invalid_source'
          | 'forbidden'
          | 'not_found'
          | 'not_file'
          | 'dialog_failed'
          | 'copy_failed';
      }
  >;

  openLogsDir: () => Promise<{ success: boolean; error?: string }>;
  openSubagentRunsDir?: () => Promise<{ success: boolean }>;

  openCindyMakeToolsDir: () => Promise<{ success: boolean }>;
  getCindyMakeSourceStatus: () => Promise<import('../shared/cindyMakeDoctor').MakeSourceStatus>;
  cindyMakeMerge: (
    input: import('../shared/cindyMakeMerge').CindyMakeMergeRequest,
  ) => Promise<import('../shared/cindyMakeMerge').CindyMakeMergeState | undefined>;
  cindyMakePersonalRemote: (
    action: import('../shared/cindyMakePersonalRemote').CindyMakePersonalRemoteAction,
  ) => Promise<import('../shared/cindyMakePersonalRemote').CindyMakePersonalRemoteState>;
  cindyMakeSync?: (
    request: import('../shared/cindyMakeSync').CindyMakeSyncRequest,
  ) => Promise<import('../shared/cindyMakeSync').CindyMakeSyncState>;
  cindyMakeContribution: {
    (request: { action: 'status' }): Promise<
      import('../shared/cindyMakeContribution').CindyMakeContributionView[]
    >;
    (request: { action: 'draft'; runId: string }): Promise<
      import('../shared/cindyMakeContribution').CindyMakeContributionDraft
    >;
    (
      request: Extract<
        import('../shared/cindyMakeContribution').CindyMakeContributionRequest,
        { action: 'submit' }
      >,
    ): Promise<import('../shared/cindyMakeContribution').CindyMakeContributionView>;
  };
  getCindyMakeSettings: () => Promise<import('../shared/cindyMakeSettings').CindyMakeSettings>;
  setCindyMakeSyncLatestBeforeBuild: (
    enabled: boolean,
  ) => Promise<import('../shared/cindyMakeSettings').CindyMakeSettings>;
  getCindyMakeHistory: (
    selected?: string,
  ) => Promise<import('../shared/cindyMakeHistory').CindyMakeHistoryState>;
  actCindyMakeHistory: (
    runId: string,
    action: import('../shared/cindyMakeHistory').MakeHistoryAction,
  ) => Promise<import('../shared/cindyMakeHistory').CindyMakeHistoryState>;
  generateCindyMakePersonal: (
    selection?: import('../shared/cindyMakeHistory').MakeHistoryBuildSelection[],
  ) => Promise<import('../shared/cindyMakeHistory').CindyMakeHistoryState>;
  cancelCindyMakePersonal: (
    buildId: string,
  ) => Promise<import('../shared/cindyMakeHistory').CindyMakeHistoryState>;
  openCindyMakeHistoryBuild: () => Promise<void>;
  getCindyMakeState: () => Promise<import('../shared/cindyMakeDoctor').CindyMakeGlobalState>;
  manageCindyMakeTask: (sessionId: string, action: 'end' | 'finish' | 'delete') => Promise<void>;
  cindyMakeTest: (
    sessionId: string,
    completionId: string,
    action: import('../shared/cindyMakeSession').CindyMakeTestAction,
  ) => Promise<import('../shared/cindyMakeSession').CindyMakeCompletionMeta>;
  getCindyVersions: () => Promise<import('../shared/cindyVersions').CindyVersionsState>;
  actCindyVersion: (
    action: import('../shared/cindyVersions').CindyVersionAction,
    id: string,
  ) => Promise<import('../shared/cindyVersions').CindyVersionsState>;
  openCindyMakeSourceDir: () => Promise<{ success: boolean }>;
  onCindyMakeState: (
    listener: (state: import('../shared/cindyMakeDoctor').CindyMakeGlobalState) => void,
  ) => () => void;
  onCindyMakeHistoryChanged: (
    listener: (ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void,
  ) => () => void;
  onCindyMakeSourceStatus: (
    listener: (status: import('../shared/cindyMakeDoctor').MakeSourceStatus) => void,
  ) => () => void;
  cancelCindyMakeSource: () => Promise<{ success: boolean }>;
  prepareCindyMakeWorkspace: (
    runId: string,
  ) => Promise<import('../shared/cindyMakeDoctor').MakeTaskWorkspace>;
  startCindyMakeTask: (
    input: import('../shared/cindyMakeDoctor').CindyMakeTaskStart,
  ) => Promise<string>;
  cancelCindyMakeTask: (runId: string) => Promise<{ success: boolean }>;

  showItemInFolder: (params: {
    url?: string;
    filePath?: string;
  }) => Promise<{ success: boolean; error?: string }>;

  copyPngToClipboard: (
    params: import('../shared/pngClipboard').CopyPngToClipboardParams,
  ) => Promise<void>;

  readImageFromClipboard?: () => Promise<ArrayBuffer | null>;
  copyTextToClipboard: (
    params: import('../shared/textClipboard').CopyTextToClipboardParams,
  ) => Promise<void>;

  copyMediaToClipboard: (params: {
    url?: string;
    filePath?: string;
  }) => Promise<{ success: boolean; error?: string }>;

  openMediaWithDefaultApp: (params: { url: string }) => Promise<void>;

  saveMediaAs: (params: { url: string }) => Promise<{ canceled: boolean; savedPath?: string }>;

  cacheMediaForSession: (params: {
    url: string;
    sessionId: string;
  }) => Promise<{ url: string; name: string; ext: string; mimeType: string; size: number }>;

  readImageBytes: (params: { url: string }) => Promise<{ base64: string; mimeType: string }>;

  openSystemPreview: (filePath: string) => Promise<boolean>;

  getFileThumbnail: (params: {
    path: string;
    size: number;
    revalidate?: boolean;
  }) => Promise<{ dataUrl: string | null; byteSize: number } | null>;

  resolvePath: (params: { href: string; workingDir: string }) => Promise<{
    status: 'unique' | 'multiple' | 'none';
    candidates: string[];
    kind?: 'file' | 'directory';
  }>;

  resolvePathBatch: (params: {
    hrefs: string[];
    workingDir: string;
    revalidateNegative?: boolean;
  }) => Promise<
    Record<
      string,
      { status: 'unique' | 'multiple' | 'none'; candidates: string[]; kind?: 'file' | 'directory' }
    >
  >;

  fsBrowse: {
    listDir: (path: string) => Promise<{
      resolvedPath: string;
      entries: { name: string; kind: 'dir' | 'symlink'; path: string }[];
      parent: string | null;
    }>;
    statPath: (path: string) => Promise<{
      kind: 'dir' | 'file' | 'missing';
      resolvedPath: string;
      mtimeMs?: number;
      birthtimeMs?: number;
      sizeBytes?: number;
    }>;
    mkdirP: (path: string) => Promise<{ resolvedPath: string }>;
  };

  getFilePath: (file: File) => string;

  readFileForAttachment: (params: {
    filePath: string;
    encoding: 'base64' | 'utf8';
    maxSize?: number;
  }) => Promise<{
    success: boolean;
    error?: string;
    data?: string;
    size: number;
    truncated?: boolean;
  }>;

  readFileBytes: (params: {
    filePath: string;
    maxSize?: number;
  }) => Promise<{ bytes: Uint8Array; size: number }>;

  readSpreadsheetPreview: (params: {
    filePath: string;
    sheetIndex?: number;
    maxRows?: number;
    maxColumns?: number;
  }) => Promise<{
    sheetNames: string[];
    sheetIndex: number;
    sheetName: string;
    rows: string[][];
    totalRows: number;
    totalColumns: number;
    truncatedRows: boolean;
    truncatedColumns: boolean;
  }>;

  peekFileHeader: (params: { filePath: string; bytes?: number }) => Promise<{
    success: boolean;
    error?: string;
    data?: string;
    actualBytes: number;
    totalSize: number;
  }>;

  scanAtResources: (params: {
    workingDir: string;
    cap?: number;
    query?: string;
    agentKind?: 'claude-code' | 'codex' | 'pi';
  }) => Promise<{
    success: boolean;
    error?: string;
    items?: Array<
      | { type: 'file'; name: string; relPath: string; description?: string }
      | { type: 'dir'; name: string; relPath: string; description?: string }
      | { type: 'agent'; name: string; relPath: string; description?: string }
    >;
    truncated?: boolean;
  }>;

  learn: {
    start: (req: import('../shared/learnTypes').LearnStartRequest) => Promise<{ runId: string }>;
    listRuns: () => Promise<{
      runs: import('../shared/learnTypes').LearnRunPublic[];
      ready: boolean;
    }>;
    getProposalDiff: (params: {
      runId: string;
    }) => Promise<import('../shared/learnTypes').LearnProposalDiff>;
    apply: (params: {
      runId: string;
    }) => Promise<{ name: string; absolutePath: string; replacedBackupPath?: string }>;
    discard: (params: { runId: string }) => Promise<{ ok: boolean }>;
    cancel: (params: { runId: string }) => Promise<{ ok: boolean }>;
    onEvent: (
      callback: (payload: import('../shared/learnTypes').LearnEventPayload) => void,
    ) => () => void;
  };

  skillhub: {
    setEnabled: (params: {
      absolutePath: string;
      skillId?: string;
      enabled: boolean;
    }) => Promise<{ cindyEnabled: boolean }>;
    onLocalStateChanged: (callback: () => void) => () => void;
    scan: (params: { projects?: SkillhubProjectInput[] }) => Promise<{
      success: boolean;
      error?: string;
      skills?: SkillhubSkill[];
      sources?: SkillhubSourceReport[];
      pendingCleanups?: Array<{ token: string; name: string }>;
      learnSkillEnabled?: boolean;
    }>;
    readSkill: (params: { mdPath: string }) => Promise<{
      success: boolean;
      error?: string;
      content?: string;
    }>;
    listChildren: (params: { dirPath: string }) => Promise<{
      success: boolean;
      error?: string;
      entries?: SkillhubFileEntry[];
    }>;
    readSiblingFile: (params: { filePath: string }) => Promise<{
      success: boolean;
      error?: string;
      content?: string;
    }>;
    readRaw: (params: { filePath: string }) => Promise<{
      success: boolean;
      error?: string;
      content?: string;
    }>;
    writeFile: (params: { filePath: string; content: string }) => Promise<{
      success: boolean;
      error?: string;
    }>;
    validateFrontmatter: (params: {
      content: string;
      kind: 'skill' | 'command' | 'agent' | 'sibling';
    }) => Promise<
      | { success: true; issues: { field: string; message: string }[] }
      | { success: false; error: string }
    >;
    renameLocal: (params: {
      absolutePath: string;
      newName: string;
    }) => Promise<{ success: true; newAbsolutePath: string } | { success: false; error: string }>;
    sync: (
      params:
        | string[]
        | {
            slugs?: string[];
            skills?: Array<{ slug: string; catalogScope?: 'market' | 'team' }>;
          },
    ) => Promise<{
      success: boolean;
      error?: string;
      results?: SkillhubSyncResult[];
      availableUninstalledCount?: number;
    }>;
    listMarket: (params?: {
      cursor?: string;
      limit?: number;
      sort?: 'trending' | 'downloads' | 'updated_at' | 'created_at';
      q?: string;
      scope?: 'all' | 'market' | 'team';
      mine?: boolean;
      available?: boolean;
      category?: string;
      installedSkills?: Array<{ slug: string; version: string }>;
    }) => Promise<{
      success: boolean;
      error?: string;
      items?: Array<{
        name: string;
        icon?: string;
        displayName: string;
        description: string;
        authorId: string;
        authorName: string;
        publisherName?: string;
        authorAvatarUrl: string | null;
        isMine: boolean;
        canManage: boolean;
        latestVersion: string;
        visibility: 'PUBLIC' | 'DEPARTMENT_SCOPED';
        publishedVisibility?: 'private' | 'shared' | 'public';
        ownerType?: string;
        moderationStatus?: string;
        marketVersion?: string;
        pendingVersion?: {
          version: string;
          status?: string;
        };
        visibilityReview?: {
          requestedVisibility: 'public';
          status: 'pending' | 'rejected';
          reason?: string;
        };
        visibleDeptIds: string[];
        categories?: string[];
        tags?: Array<{ slug: string; name: string; source?: 'platform' }>;
        githubUrl?: string | null;
        publishedAt: string;
        downloads: number;
        latestPublishedFromDeviceId: string | null;
        catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
      }>;
      nextCursor?: string | null;
    }>;
    info: (
      name: string,
      catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope,
    ) => Promise<{
      success: boolean;
      error?: string;
      info?: SkillhubInfoResult;
      deleted?: boolean;
      errorCode?: string;
    }>;
    getPublishedFiles: (params: {
      name: string;
      version?: string;
      catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
    }) => Promise<{
      success: boolean;
      slug?: string;
      version?: string;
      files?: Array<{ path: string; size: number; language: string; truncated: boolean }>;
      error?: string;
      errorCode?: string;
    }>;
    readPublishedFile: (params: {
      name: string;
      path: string;
      version?: string;
      catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
    }) => Promise<{
      success: boolean;
      file?: { path: string; size: number; language: string; truncated: boolean; content: string };
      error?: string;
      errorCode?: string;
    }>;
    listPublishedVersions: (
      name: string,
      catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope,
    ) => Promise<{
      success: boolean;
      versions?: unknown[];
      error?: string;
      errorCode?: string;
    }>;
    updatePublished: (params: {
      name: string;
      fields: {
        displayName?: string;
        summary?: string;
        description?: string;
        tags?: string[];
        contentLocale?: import('../shared/locale').SupportedLocale;
        visibility?: 'private' | 'shared' | 'public';
        teamSlug?: string | null;
      };
    }) => Promise<{ success: boolean; result?: unknown; error?: string; errorCode?: string }>;
    deletePublished: (
      name: string,
    ) => Promise<{ success: boolean; result?: unknown; error?: string; errorCode?: string }>;
    unpublishPublished: (
      name: string,
    ) => Promise<{ success: boolean; result?: unknown; error?: string; errorCode?: string }>;
    setPublishedVisibility: (params: {
      name: string;
      visibility: 'private' | 'shared' | 'public';
      previousCatalogScope?: 'market' | 'team';
      teamSlug?: string;
      visibleSlugs?: string[];
    }) => Promise<{
      success: boolean;
      result?: {
        slug: string;
        visibility: 'private' | 'shared' | 'public';
        requestedVisibility?: 'public';
        reviewStatus?: 'pending';
      };
      error?: string;
      errorCode?: string;
    }>;
    getPublishedVisibility: (name: string) => Promise<{
      success: boolean;
      sharedTeams?: Array<{ id: number; slug: string; name: string }>;
      visibleDepts?: string[];
      error?: string;
      errorCode?: string;
    }>;
    comparePublished: (
      params: import('../shared/skillhubPublishComparison').SkillhubPublishComparisonParams,
    ) => Promise<import('../shared/skillhubPublishComparison').SkillhubPublishComparison>;

    getFolderHash: (absolutePath: string) => Promise<{
      success: boolean;
      error?: string;
      folderHash?: string;
      manifest?: Array<{ path: string; sha256: string }>;
    }>;
    getSnapshotDiff: (params: { absolutePath: string; name: string }) => Promise<{
      success: boolean;
      hasSnapshot?: boolean;
      changes?: Array<{
        path: string;
        kind: 'added' | 'removed' | 'modified';
        isBinary: boolean;
        oldContent: string;
        newContent: string;
        oldSize: number;
        newSize: number;
      }>;
      error?: string;
    }>;
    getUsageSummary: (params: {
      name: string;
      mdPath?: string;
    }) => Promise<
      | { success: true; summary: SkillUsageSummary; refreshing: boolean }
      | { success: false; error: string }
    >;
    onUsageAnalyticsRefreshed: (callback: () => void) => () => void;
    getUsageDiagnosisContext: (params: {
      name: string;
      mdPath?: string;
    }) => Promise<
      { success: true; context: SkillUsageDiagnosisContext } | { success: false; error: string }
    >;
    getMyDepts: () => Promise<{
      success: boolean;
      ids: string[];
      names: string[];
      error?: string;
    }>;
    listCategories: (params?: {
      scope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
      includeEmpty?: boolean;
    }) => Promise<{
      success: boolean;
      categories?: import('../shared/skillhubCategory').MarketCategory[];
      totalCount?: number;
      myTotalCount?: number;
      error?: string;
    }>;
    getScanStatus: (params: {
      slug: string;
      version?: string;
      catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
    }) => Promise<{
      success: boolean;
      status: string;
      rejectionReason?: string;
      gates?: Array<{ name: string; status: string; issues?: unknown[] }>;
      scorecard?: Record<string, unknown>;
      error?: string;
    }>;
    listUserTeams: () => Promise<{
      success: boolean;
      teams: Array<{
        slug: string;
        name: string;
        type: string;
        source?: string | null;
        isPersonal?: boolean;
        myRole?: 'admin' | 'publisher' | 'viewer';
      }>;
      error?: string;
    }>;
    publish: (params: SkillhubPublishParams) => Promise<{
      success: boolean;
      error?: string;
      result?: { name: string; version: string };
      errorCode?: string;
    }>;
    cancelPublish: () => Promise<{ success: boolean }>;
    startScanPoll: (params: { slug: string; version: string }) => Promise<{ success: boolean }>;
    stopScanPoll: () => Promise<{ success: boolean }>;
    onPublishProgress: (callback: (event: SkillhubPublishProgressEvent) => void) => () => void;

    install: (params: {
      name: string;
      version?: string;
      catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
      force?: boolean;
      installPath?: string;
      skipBackup?: boolean;
      destinationGrantToken?: string;
    }) => Promise<
      | { success: true; name: string; version: string; absolutePath: string }
      | { success: false; errorCode: string; message: string }
    >;

    registry: {
      getByName: (params: { name: string }) => Promise<{
        success: boolean;
        manifest?: StoredManifest | null;
        error?: string;
      }>;
    };
    reconcileMineRegistry: (
      items: Array<{
        name: string;
        absolutePath: string;
        version: string;
        authorId: string;
        folderHash?: string;
      }>,
    ) => Promise<{
      success: boolean;
      added: number;
      flipped: number;
      failures: Array<{ name: string; error: string }>;
    }>;
    cancelInstall: (name: string) => Promise<{ success: boolean }>;
    uninstall: (
      absolutePath: string,
      skillId?: string,
    ) => Promise<
      | { success: true; cleanupToken?: string }
      | { success: false; errorCode: string; message: string }
    >;
    retryUninstallCleanup: (token: string) => Promise<{ complete: boolean }>;

    pickLocal: () => Promise<
      | { success: true; canceled: true }
      | {
          success: true;
          canceled: false;
          grantToken: string;
          name: string;
          description: string;
          version: string;
        }
      | { success: false; errorCode: string; message: string }
    >;
    pickDestination: (name: string) => Promise<
      | { success: true; canceled: true }
      | { success: true; canceled?: false; installPath: string; destinationGrantToken?: string }
    >;
    importLocal: (params: { grantToken: string; installPath?: string; destinationGrantToken?: string; force?: boolean }) => Promise<
      | {
          success: true;
          name: string;
          description: string;
          version: string;
          absolutePath: string;
        }
      | { success: false; errorCode: string; message: string }
    >;
    onInstallProgress: (
      callback: (event: {
        phase:
          | 'fetching-info'
          | 'downloading'
          | 'verifying'
          | 'extracting'
          | 'registering'
          | 'done'
          | 'failed';
        name: string;
        download?: import('../shared/downloadProgress').DownloadProgress;
        version?: string;
        absolutePath?: string;
        errorCode?: string;
        message?: string;
      }) => void,
    ) => () => void;
  };

  cacheImageFromPath: (params: {
    sessionId: string;
    sourcePath: string;
    originalName: string;
  }) => Promise<{ url: string; filename: string }>;
  cacheImageFromBuffer: (params: {
    sessionId: string;
    buffer: Uint8Array;
    mimeType: string;
    suggestedName?: string;
  }) => Promise<{ url: string; filename: string }>;
  readCachedImageAsBase64: (params: {
    url: string;
  }) => Promise<{ base64: string; mimeType: string }>;
  cleanupSessionImages: (sessionId: string) => Promise<void>;
  cleanupCachedImages: (urls: string[]) => Promise<void>;

  worktreeRecycle: {
    list(): Promise<import('../shared/worktreeRecycle').WorktreeRecycleStatus[]>;
    control(input: import('../shared/worktreeRecycle').WorktreeRecycleAction): Promise<void>;
  };
  dialogueWorkspace: {
    open(): Promise<{ success: boolean }>;
    get(): Promise<import('../shared/dialogueWorkspaceSettings').DialogueWorkspaceSettingsState>;
    choose(): Promise<import('../shared/dialogueWorkspaceSettings').DialogueWorkspaceSettingsState>;
    reset(): Promise<import('../shared/dialogueWorkspaceSettings').DialogueWorkspaceSettingsState>;
  };
  buddyWorkspace?: {
    open(): Promise<{ success: boolean }>;
    get(): Promise<import('../shared/buddyWorkspaceSettings').BuddyWorkspaceSettingsState>;
    choose(): Promise<import('../shared/buddyWorkspaceSettings').BuddyWorkspaceSettingsState>;
    reset(): Promise<import('../shared/buddyWorkspaceSettings').BuddyWorkspaceSettingsState>;
  };
  projectsRoot: {
    get(): Promise<import('../shared/projectsRoot').ProjectsRootState>;
    choose(): Promise<import('../shared/projectsRoot').ProjectsRootState>;
    reset(): Promise<import('../shared/projectsRoot').ProjectsRootState>;
  };
  taskExportDirectory?: {
    get(): Promise<import('../shared/taskExportDirectory').TaskExportDirectoryState>;
    choose(): Promise<import('../shared/taskExportDirectory').TaskExportDirectoryState>;
    reset(): Promise<import('../shared/taskExportDirectory').TaskExportDirectoryState>;
  };
  createProjectFromTask: {
    prepare(sessionId: string): Promise<import('../shared/projectsRoot').PreparedProjectFromTask>;
    chooseParent(): Promise<string | null>;
    create(
      input: import('../shared/projectsRoot').CreateProjectFromTaskInput,
    ): Promise<import('../shared/projectsRoot').CreateProjectFromTaskResult>;
  };

  composerDraft?: {
    get: (sessionKey: string) => Promise<import('@cindy/device-link').ComposerDraftGetResult>;
    list: () => Promise<import('@cindy/device-link').ComposerDraftListResult>;
    mutate: (
      mutation: import('@cindy/device-link').ComposerDraftMutation,
      owner?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => Promise<import('@cindy/device-link').ComposerDraftMutateResult>;
    onChanged: (
      callback: (
        event: import('@cindy/device-link').ComposerDraftChangedEvent,
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
  };

  remoteOutbox?: {
    list: () => Promise<import('../main/maker-host/remoteOutboxStoreCore').DesktopRemoteOutboxRecord[]>;
    upsert: (
      record: import('../main/maker-host/remoteOutboxStoreCore').DesktopRemoteOutboxRecord,
    ) => Promise<import('../main/maker-host/remoteOutboxStoreCore').DesktopRemoteOutboxRecord>;
    remove: (params: {
      sessionId: string;
      clientId: string;
      kind?: 'message' | 'creation';
    }) => Promise<boolean>;
    removeSession: (sessionId: string) => Promise<number>;
  };

  cindyMediaStorage: {
    reportDraftUrls: (urls: string[]) => void;
    openLegacyImagesDir: () => Promise<{ opened: boolean }>;
    clearLegacyImagesDir: () => Promise<{ cleared: boolean }>;
    openChatAttachmentsDir: () => Promise<{ opened: boolean }>;
    clearChatAttachmentsDir: () => Promise<{ cleared: boolean }>;
    stats: () => Promise<{
      success: boolean;
      error?: string;
      blobs: { totalCount: number; totalBytes: number; cacheCount: number; cacheBytes: number };
      remoteMedia?: { bytes: number; fileCount: number };
      legacy: { bytes: number; fileCount: number };
      fixedCaches: {
        legacyImages: { bytes: number; fileCount: number };
        chatAttachments: { bytes: number; fileCount: number };
      };
      deadDirs: Array<{
        name: string;
        exists: boolean;
        bytes: number;
        fileCount: number;
        newestMtimeMs: number;
        eligible: boolean;
      }>;
    }>;
    scan: (params: { draftUrls: string[]; scope?: 'remote-media' }) => Promise<{
      success: boolean;
      error?: string;
      protectionComplete?: boolean;
      zeroRef: { count: number; bytes: number; hashes: string[]; protectedCount: number };
      cache: {
        totalBytes: number;
        count: number;
        limitBytes: number;
        excessBytes: number;
        evictable: Array<{ hash: string; ext: string; bytes: number }>;
      };
      tmpFileCount: number;
      deadDirs: Array<{
        name: string;
        exists: boolean;
        bytes: number;
        fileCount: number;
        newestMtimeMs: number;
        eligible: boolean;
      }>;
    }>;
    cleanup: (params: {
      draftUrls: string[];
      scope?: 'remote-media';
      zeroRefHashes: string[];
      evictCacheHashes: string[];
      deadDirNames: string[];
      cleanTmpFiles: boolean;
    }) => Promise<{
      protectionComplete?: boolean;
      zeroRef: { deleted: number; freedBytes: number; skipped: number };
      cacheEvicted: { deleted: number; freedBytes: number; skipped: number };
      deadDirs: { removed: string[]; skipped: string[]; freedBytes: number };
      tmpFilesRemoved: number;
      tmpFilesSkipped?: number;
      freedBytes: number;
    }>;
    reconcile: () => Promise<{
      success: boolean;
      error?: string;
      orphanCount: number;
      orphanBytes: number;
      orphanScanIncomplete?: boolean;
      missingCount: number;
      strayCount: number;
      tmpFileCount: number;
      orphanSamples: string[];
      missingSamples: string[];
    }>;
  };

  onUpdateStatus: (callback: (payload: UpdateStatusPayload) => void) => () => void;
  getUpdateStatus: () => Promise<{ status: string; version?: string; errorCode?: string }>;
  getAutoUpdateSettings: () => Promise<AutoUpdateSettingsPayload>;
  setAutoUpdateSettings: (settings: {
    autoRelaunchOnIdle?: boolean;
    autoUpdateWindow?: AutoUpdateWindowPayload | null;
    scheduledRelaunch?: { hour: number; weekdays: number[] } | null;
  }) => Promise<AutoUpdateSettingsPayload>;
  resetAutoUpdateSettings: () => Promise<AutoUpdateSettingsPayload>;
  getUpdateChannelSettings: () => Promise<{
    enableBeta: boolean;
    isCustomized?: boolean;
  }>;
  setUpdateChannelSettings: (settings: { enableBeta: boolean }) => Promise<{
    enableBeta: boolean;
    isCustomized?: boolean;
  }>;
  resetUpdateChannelSettings: () => Promise<{
    enableBeta: boolean;
    isCustomized?: boolean;
  }>;
  relaunchForChannelChange: () => Promise<void>;
  prepareHarnessUpdate: (kind: 'claude-code' | 'codex', version: string) => Promise<{ ready: true; applied?: boolean }>;
  relaunchForHarnessUpdate: (kind: 'claude-code' | 'codex', preparedVersion?: string) => Promise<{ accepted: true }>;
  probeBetaChannel: () => Promise<{ available: boolean }>;
  betaRecovery: (action: import('../shared/betaRecovery').BetaRecoveryAction) => Promise<import('../shared/betaRecovery').BetaRecoveryResult>;
  onUpdateChannelSettings: (
    callback: (payload: { enableBeta: boolean; isCustomized?: boolean }) => void,
  ) => () => void;
  setUpdateRelaunchTheme: (theme: 'light' | 'dark') => void;
  theme: {
    setSidebarWidth: (width: number) => void;
    applyVibrancy: (
      familyId: string,
      isDark: boolean,
      mode: 'system' | 'light' | 'dark',
      systemModeFollowsSystem: boolean,
      wallpaperCovered?: boolean,
      desktopBlur?: number | null,
    ) => void;
  };
  checkForUpdate: () => Promise<{
    result:
      | 'ready'
      | 'idle'
      | 'downloading'
      | 'manifest_failed'
      | 'download_failed'
      | 'manual_download'
      | 'apply_exhausted'
      | 'no_asset'
      | 'versionless';
  }>;
  anyActivityBlockingRelaunch: (opts?: { silent?: boolean }) => Promise<boolean>;
  describeRelaunchBlockingActivity: () => Promise<{
    busy: boolean;
    categories: Array<'companion' | 'conversation' | 'background-command' | 'scheduled-task' | 'generation' | 'subtask'>;
    companionNames: string[];
  }>;
  relaunchToUpdate: (theme: 'light' | 'dark') => void;
  autoRelaunchToUpdate: (theme: 'light' | 'dark') => Promise<{
    accepted: boolean;
    blockReason?: string;
  }>;

  moveToApplicationsFolder: () => Promise<{ moved: boolean }>;

  onFullscreenChange: (callback: (isFullscreen: boolean) => void) => () => void;
  getFullscreenState: () => Promise<boolean>;
  toggleFullscreen: () => Promise<boolean>;

  onWallpaperOcclusionChange?: (callback: (occluded: boolean) => void) => () => void;
  onWindowHiddenChange: (callback: (hidden: boolean, windowHidden?: boolean) => void) => () => void;

  onWindowNavigationGesture?: (
    callback: (event: import('../shared/navigationGestures').WindowNavigationGestureEvent) => void,
  ) => () => void;

  fetchReleaseNotes: (version: string) => Promise<RawReleaseNotesPayload | null>;

  fetchReleaseNotesIndex: () => Promise<string[] | null>;

  openRemoteDesktop: (target: { deviceId: string; name: string; handoff?: string }) => Promise<void>;
  remoteDesktopViewer: import('../shared/remoteDesktopViewer').RemoteDesktopViewerApi;
  openDeviceTerminal: (target: { deviceId: string; name: string }) => Promise<void>;
  deviceTerminal: import('../shared/deviceTerminal').DeviceTerminalApi;
  remoteDesktop: import('../shared/remoteDesktop').RemoteDesktopApi;
  aiVirtualDisplay: import('../shared/aiVirtualDisplay').AiVirtualDisplayApi;
  localNetwork: import('../shared/localNetwork').LocalNetworkApi;
  selfHostedRelay: import('../shared/selfHostedRelay').SelfHostedRelayApi;
  sharedTask: {
    host(command: import('@cindy/device-link').SharedTaskHostCommand): Promise<unknown>;
    account(command: import('@cindy/device-link').SharedTaskAccountCommand): Promise<unknown>;
  };
  providerShare: {
    readReceivedNotes(owner: import('../shared/dataOwnerPush').DataOwnerPushStamp): Promise<Record<string, string>>;
    setReceivedNote(owner: import('../shared/dataOwnerPush').DataOwnerPushStamp, shareId: string, note: string): Promise<void>;
    onReceivedNotesChanged(cb: (owner: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void): () => void;
    exportRoster(providerId: string, owner: import('../shared/dataOwnerPush').DataOwnerPushStamp): Promise<void>;
    command<C extends import('../shared/providerShare').ProviderShareCommand>(
      command: C,
    ): Promise<import('../shared/providerShare').ProviderShareCommandResult[C['action']]>;
    onOwnedChanged(cb: () => void): () => void;
    onReceivedChanged(cb: (received: import('@cindy/device-link').ProviderShareReceived[]) => void): () => void;
    onRequested(cb: (event: import('../shared/providerShare').ProviderShareRequestedEvent) => void): () => void;
    onSettled(cb: (event: import('../shared/providerShare').ProviderShareSettledEvent) => void): () => void;
    onOpenJoin(cb: (event: { link: string }) => void): () => void;
    onOpenManage(cb: (event: { providerId: string }) => void): () => void;
    onReshareRequested(cb: () => void): () => void;
  };
  subscriptionAccounts: {
    existingLogins?(request: import('../shared/subscriptionAccounts').ExistingLoginRequest): Promise<import('../shared/subscriptionAccounts').ExistingLoginResult>;
    onChanged(cb: (event: { providerId: import('../shared/subscriptionAccounts').SubscriptionProvider; resetAccountId?: string; change?: 'usage' | 'load' }) => void): () => void;
    command(command: import('../shared/subscriptionAccounts').SubscriptionAccountCommand): Promise<import('../shared/subscriptionAccounts').SubscriptionPoolView>;
    sessionAccount?(query: import('../shared/subscriptionAccounts').SubscriptionSessionAccountQuery): Promise<unknown>;
  };
  providerGroup: {
    command<C extends import('../shared/providerGroup').ProviderGroupCommand>(
      command: C,
    ): Promise<import('../shared/providerGroup').ProviderGroupCommandResult<C>>;
    onChanged(cb: (event: { providerId: string }) => void): () => void;
  };
  deviceLink: {
    cloudComputerEntry(): Promise<unknown>;
    cloudComputerList(): Promise<import('../shared/cloudComputer').CloudComputerListResult>;
    cloudComputerPower(
      request: import('../shared/cloudComputer').CloudComputerPowerRequest,
    ): Promise<import('../shared/cloudComputer').CloudComputerPowerResult>;
    cloudComputerReconnect(
      computerId: string,
    ): Promise<import('../shared/cloudComputer').CloudComputerReconnectResult>;
    cloudComputerHostUpdateStatus(
      computerId: string,
    ): Promise<import('../shared/cloudComputer').CloudHostUpdateStatusResult>;
    cloudComputerHostUpdate(
      request: import('../shared/cloudComputer').CloudHostUpdateRequest,
    ): Promise<import('../shared/cloudComputer').CloudHostUpdateResult>;
    confirmSkillMutation: (deviceId: string, operationId: string) => Promise<import('../shared/remoteSkills').RemoteSkillReceipt>;
    pickPluginPackage: (deviceId: string) => Promise<{ attachment: string } | null>;
    taskMigration: (deviceId: string | null, request: import('@cindy/device-link').TaskMigrationRequest) => Promise<import('@cindy/device-link').TaskMigrationView>;
    getState: () => Promise<{
      remoteControlEnabled: boolean;
      remoteTerminalEnabled?: boolean;
      keepAwake: boolean;
      remotePowerControlEnabled?: boolean;
      linkStatus: 'stopped' | 'connecting' | 'online';
      directDataDeviceIds?: string[];
      connectionIssue: DeviceLinkConnectionIssuePayload | null;
      standby: boolean;
      identityConflict?: import('../shared/deviceLinkIpc').DeviceLinkIdentityConflict | null;
      controlledBy: Array<{ deviceId: string; name: string; activity?: 'viewing' | 'executing' }>;
      revokedControllers: string[];
      disabledControlDeviceIds: string[];
      unresponsiveDeviceIds: string[];
      untrustedTransportDeviceIds?: string[];
    }>;
    confirmMemberSettings: (id: string) => Promise<{ pending: boolean }>;
    setEnabled: (enabled: boolean) => Promise<{ remoteControlEnabled: boolean; pending?: true; confirmationId?: string }>;
    setRemoteTerminalEnabled?: (enabled: boolean) => Promise<{ remoteTerminalEnabled: boolean }>;
    setKeepAwake: (enabled: boolean) => Promise<{ keepAwake: boolean }>;
    setRemotePowerControlEnabled?: (
      enabled: boolean,
    ) => Promise<{ remotePowerControlEnabled: boolean }>;
    getWolStatus?: () => Promise<import('../shared/deviceLinkIpc').DeviceLinkWolStatusSnapshot>;
    wakeDevice?: (
      targetDeviceId: string,
      preferredProxyDeviceId?: string,
    ) => Promise<import('../shared/deviceLinkIpc').DeviceLinkWolWakeResult>;
    remotePowerDevice?: (
      targetDeviceId: string,
      action: import('../shared/deviceLinkIpc').DeviceLinkWolPowerAction,
    ) => Promise<import('../shared/deviceLinkIpc').DeviceLinkWolPowerResult>;
    setWolTrustedProxy?: (
      deviceId: string,
      trusted: boolean,
    ) => Promise<{ deviceId: string; trusted: boolean; trustedProxyDeviceIds: string[] }>;
    setDeviceControlEnabled: (
      deviceId: string,
      enabled: boolean,
    ) => Promise<{ deviceId: string; enabled: boolean; disabledControlDeviceIds: string[] }>;
    listDevices: () => Promise<{ devices: DeviceLinkDeviceView[]; stale?: boolean;
      partial?: boolean;
      accountDirectory?: true;
      displayBudget?: { remainingMs: number }; retryAtMs?: number }>;
    getPeerLinks: () => Promise<DeviceLinkPeerLinksSnapshot>;
    setPeerPathPreference?: (
      deviceId: string,
      preference: 'auto' | 'direct' | 'relay',
    ) => Promise<{ deviceId: string; preference: 'auto' | 'direct' | 'relay' }>;
    onPeerLinksChanged: (cb: (payload: DeviceLinkPeerLinksSnapshot) => void) => () => void;
    renameDevice: (
      deviceId: string,
      name: string | null,
    ) => Promise<{ deviceId: string; name: string; manualName?: string | null }>;
    deleteDevice: (deviceId: string) => Promise<{ deviceId: string; deleted: boolean }>;
    rejoin: () => Promise<{ agentNet: 'rejoined' | 'skipped' | 'failed' | 'requires-approval' }>;
    replaceDeviceIdentity: () => Promise<{ restarting: true }>;
    openLink: (deviceId: string) => Promise<{ appVersion: string; allowlistHash: string }>;
    closeLink: (deviceId: string) => Promise<{ ok: true }>;
    invoke: (deviceId: string, channel: string, args: unknown[], scheduling?: { background?: boolean; requireStructuredHistoryMiss?: boolean }) => Promise<unknown>;
    subscribe: (deviceId: string, topics: string[]) => Promise<{ ok: true }>;
    unsubscribe: (deviceId: string, topics: string[]) => Promise<{ ok: true }>;
    disconnectAll: () => Promise<{ ok: true }>;
    revoke: (deviceId: string) => Promise<{ ok: true } | { ok: false; pending: true; confirmationId: string }>;
    restore: (deviceId: string) => Promise<{ ok: true } | { ok: false; pending: true; confirmationId: string }>;
    onPresenceChanged: (cb: (snap: DeviceLinkPresenceSnapshot) => void) => () => void;
    onStatusChanged: (
      cb: (payload: { status: 'stopped' | 'connecting' | 'online'; directDataDeviceIds?: string[]; dataPathChangedDeviceId?: string }) => void,
    ) => () => void;
    onConnectionIssue: (
      cb: (payload: { issue: DeviceLinkConnectionIssuePayload | null }) => void,
    ) => () => void;
    onOwnershipChanged: (cb: (payload: { standby: boolean }) => void) => () => void;
    onIdentityConflict?: (
      cb: (payload: { conflict: import('../shared/deviceLinkIpc').DeviceLinkIdentityConflict | null }) => void,
    ) => () => void;
    onDeviceDirectoryInvalidated?: (cb: () => void) => () => void;
    onRemotePush: (
      cb: (
        payload: {
          deviceId: string;
          channel: string;
          payload: unknown;
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp;
        },
        localOwnerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    onControlledState: (
      cb: (payload: {
        controllers: Array<{ deviceId: string; name: string; activity?: 'viewing' | 'executing' }>;
      }) => void,
    ) => () => void;
    onAccessRevoked: (cb: (payload: { deviceId: string }) => void) => () => void;
    onControlTargetChanged: (
      cb: (payload: {
        deviceId: string;
        enabled: boolean;
        disabledControlDeviceIds: string[];
      }) => void,
    ) => () => void;
    onControlEnabledChanged?: (cb: (payload: { remoteControlEnabled: boolean; revokedControllers?: string[] }) => void) => () => void;
    onRemoteControlConsentRequest?: (
      cb: (request: import('../shared/deviceLinkIpc').RemoteControlConsentPrompt) => void,
    ) => () => void;
    onRemoteControlConsentDismissed?: (cb: (requestId: string) => void) => () => void;
    answerRemoteControlConsent?: (requestId: string, confirmed: boolean) => Promise<boolean>;
    requestRemoteControlConsent?: (
      deviceId: string,
      purpose: string,
    ) => Promise<import('../shared/deviceLinkIpc').RemoteControlConsentResult>;
    onRemoteTerminalEnabledChanged?: (cb: (payload: { remoteTerminalEnabled: boolean }) => void) => () => void;
    onKeepAwakeChanged: (cb: (payload: { keepAwake: boolean }) => void) => () => void;
    onRemotePowerControlChanged?: (cb: (payload: { remotePowerControlEnabled: boolean }) => void) => () => void;
    onPeerLinkReopened?: (cb: (payload: { deviceId: string }) => void) => () => void;
    onPeerLinkReset?: (cb: (payload: { deviceId: string; offline?: boolean }) => void) => () => void;
    onResponsivenessChanged: (
      cb: (payload: { deviceId: string; unresponsive: boolean; recovered?: boolean }) => void,
    ) => () => void;
    onUntrustedTransportChanged?: (
      cb: (payload: { deviceId: string; untrusted: boolean }) => void,
    ) => () => void;
    mirrorCache: {
      getMessages: (
        deviceId: string,
        sessionId: string,
      ) => Promise<{
        messages: Record<string, unknown>[];
        historyView?: string;
        invalidation?: number;
        ownerToken?: string;
        accountCounter?: number;
      }>;
      putMessages: (
        deviceId: string,
        sessionId: string,
        messages: readonly Record<string, unknown>[],
        expectedInvalidation?: number,
        expectedOwnerToken?: string,
        expectedAccountCounter?: number,
        historyView?: string,
        mergeListMessage?: boolean,
      ) => Promise<{ ok: true; invalidation?: number }>;
      getSessionList: () => Promise<{
        devices: Array<{
          deviceId: string;
          deviceName: string;
          projectAliases?: import('@cindy/maker-shared/project-alias-sync').CachedProjectAliases;
          sessions: Record<string, unknown>[];
        }>;
        ownerToken?: string;
        accountCounter?: number;
      }>;
      putSessionList: (
        devices: ReadonlyArray<{
          deviceId: string;
          deviceName: string;
          projectAliases?: import('@cindy/maker-shared/project-alias-sync').CachedProjectAliases;
          sessions: readonly Record<string, unknown>[];
        }>,
        expectedOwnerToken?: string,
        expectedAccountCounter?: number,
      ) => Promise<{ ok: true }>;
      clear: (deviceId: string) => Promise<{ ok: true }>;
      getPluginIcons?: (deviceId: string) => Promise<{ refs: string[]; icons: Record<string, string> }>;
      putPluginIcons?: (
        deviceId: string,
        refs: readonly string[],
        icons: Readonly<Record<string, string>>,
      ) => Promise<{ ok: true }>;
    };
    offlineInboxIntents: {
      list: () => Promise<import('@cindy/maker-shared/offline-inbox-intent').OfflineInboxIntent[]>;
      upsert: (
        intent: import('@cindy/maker-shared/offline-inbox-intent').OfflineInboxIntent,
      ) => Promise<import('@cindy/maker-shared/offline-inbox-intent').OfflineInboxIntent[]>;
      remove: (
        deviceId: string,
        sessionId: string,
      ) => Promise<import('@cindy/maker-shared/offline-inbox-intent').OfflineInboxIntent[]>;
      clearDevice: (
        deviceId: string,
      ) => Promise<import('@cindy/maker-shared/offline-inbox-intent').OfflineInboxIntent[]>;
      onChanged: (
        callback: (payload: {
          intents: import('@cindy/maker-shared/offline-inbox-intent').OfflineInboxIntent[];
        }) => void,
      ) => () => void;
    };
  };

  remoteSsh: {
    list: () => Promise<{
      hosts: RemoteHostSnapshot[];
      warningCount?: number;
      diagnostic?: { kind: 'io' | 'syntax' | 'limit' } | null;
    }>;
    reloadConfig: () => Promise<{
      hosts: RemoteHostSnapshot[];
      warningCount?: number;
      diagnostic?: { kind: 'io' | 'syntax' | 'limit' } | null;
    }>;
    add: (host: {
      id: string;
      displayName?: string;
      hostname: string;
      port?: number;
      user: string;
      authMethod?: 'agent' | 'key';
      identityFile?: string;
      agentProxy?: AgentProxyPrefPayload | null;
    }) => Promise<{ host: RemoteHostSnapshot }>;
    update: (host: {
      id: string;
      displayName?: string;
      hostname: string;
      port?: number;
      user: string;
      authMethod?: 'agent' | 'key';
      identityFile?: string;
      identityFileUnchanged?: boolean;
      agentProxy?: AgentProxyPrefPayload | null;
    }) => Promise<{ host: RemoteHostSnapshot }>;
    remove: (id: string) => Promise<{ ok: true }>;
    reviewHostKey: (id: string) => Promise<{ updated: boolean }>;
    connect: (id: string) => Promise<{ host: RemoteHostSnapshot | null }>;
    disconnect: (id: string) => Promise<{ host: RemoteHostSnapshot | null }>;
    onStatusChanged: (cb: (snap: RemoteHostSnapshot) => void) => () => void;
    onHostsChanged?: (cb: (result: RemoteSshListResult) => void) => () => void;
    probeAgent: (id: string, kind: RemoteAgentKind) => Promise<{ probe: RemoteAgentProbe }>;
    installAgent: (
      id: string,
      kind: RemoteAgentKind,
    ) => Promise<{ result: RemoteAgentInstallResult }>;
    uninstallAgent: (id: string, kind: RemoteAgentKind) => Promise<{ ok: true }>;
    runAgentOneShot: (
      id: string,
      kind: RemoteAgentKind,
      prompt: string,
    ) => Promise<{ result: RemoteAgentOneShotResult }>;
    statRemotePath: (
      id: string,
      path: string,
      intent?: 'select-project',
    ) => Promise<{ kind: 'dir' | 'file' | 'missing'; resolvedPath: string }>;
    mkdirPRemote: (id: string, path: string) => Promise<{ resolvedPath: string }>;
    setAutoConnect: (
      id: string,
      autoConnect: boolean,
    ) => Promise<{ ok: true; autoConnect: boolean }>;
    hasAnyAutoConnectHost: () => Promise<{ hasAny: boolean }>;
    listRemoteDir: (
      id: string,
      path: string,
    ) => Promise<{
      resolvedPath: string;
      entries: Array<{ name: string; kind: 'dir' | 'symlink' }>;
    }>;
    onInstallProgress: (cb: (payload: RemoteAgentInstallProgressPush) => void) => () => void;
    onSilentInstallStatus: (
      cb: (payload: RemoteAgentSilentInstallStatusPush) => void,
    ) => () => void;
    onCcMgrUpgradeAvailable: (
      cb: (payload: RemoteAgentCcMgrUpgradeAvailablePush) => void,
    ) => () => void;
    ccMgrForceUpgrade: (
      hostId: string,
      sessionId?: string,
      agent?: 'cc' | 'pi',
    ) => Promise<{ ok: true; daemonReady: boolean }>;
    ccMgrListPendingUpgrades: () => Promise<{
      pending: Array<{
        hostId: string;
        currentVersion: string;
        availableVersion: string;
        agent: 'cc' | 'pi';
      }>;
    }>;
    ccMgrDismissPendingUpgrade: (hostId: string, agent?: 'cc' | 'pi') => Promise<{ ok: true }>;
    listCodexModels: (id: string) => Promise<import('@cindy/model-providers').ProviderView[]>;
    checkCodexAuth: (id: string) => Promise<{
      localExists: boolean;
      remoteExists: boolean;
      remoteMtime: string | null;
    }>;
    syncCodexAuth: (id: string) => Promise<{
      ok: true;
      daemonRestart: { ok: true; deferred?: true } | { ok: false; reason: 'pkill_failed'; detail?: string };
    }>;
    listLocalKeys: () => Promise<{ keys: LocalSshKeyInfo[] }>;
    generateKey: (params?: { name?: string; comment?: string; passphrase?: string }) => Promise<{
      result: {
        privateKeyPath: string;
        pubkeyPath: string;
        pubkeyContent: string;
        fingerprintSha256: string | null;
      };
      agentLoaded: boolean;
      agentErrorHint: string | null;
      agentFailureReason: AgentFailureReason | null;
    }>;
    addKeyToAgent: (params: { privateKeyPath: string; passphrase?: string }) => Promise<{
      result: {
        success: boolean;
        failureReason: AgentFailureReason | null;
        errorHint: string | null;
        stderr: string;
      };
    }>;
    readPubkey: (pubkeyPath: string) => Promise<{ content: string }>;
    buildInstallCmd: (
      id: string,
      pubkeyPath: string,
    ) => Promise<{
      command: string;
      platform: NodeJS.Platform;
    }>;
    buildInstallCmdInline: (params: {
      user: string;
      hostname: string;
      port?: number;
      pubkeyPath: string;
    }) => Promise<{
      command: string;
      platform: NodeJS.Platform;
    }>;
  };

  worktreeCreate: (req: {
    sessionId: string;
    baseRepo: string;
    name: string;
    sourceBranch: string;
    sparseProfile?: string;
  }) => Promise<import('@/lib/worktree.types').CreateWorktreeResp>;
  worktreeDetectCwd: (req: {
    cwd: string;
  }) => Promise<import('@/lib/worktree.types').DetectCwdResp>;
  worktreeGetForSession: (
    sessionId: string,
  ) => Promise<import('@/lib/worktree.types').WorktreeMeta | null>;
  worktreeListAll: () => Promise<import('@/lib/worktree.types').WorktreeMeta[]>;
  worktreeReveal: (req: { path: string }) => Promise<import('@/lib/worktree.types').RevealResp>;
  worktreeSuggestName: (req: {
    baseRepo: string;
  }) => Promise<import('@/lib/worktree.types').SuggestNameResp>;
  worktreeGenerateName: (req: { taskText: string }) => Promise<{ name: string | null }>;
  worktreeCheckout: (req: import('../shared/worktreeCheckout').CheckoutRequest) => Promise<import('../shared/worktreeCheckout').CheckoutReply>;
  worktreeBranchSyncStatus: (req: import('../shared/worktreeBranchSync').BranchSyncRequest) => Promise<import('../shared/worktreeBranchSync').BranchSyncStatus>;
  worktreeSyncBranch: (req: import('../shared/worktreeBranchSync').BranchSyncRequest) => Promise<import('../shared/worktreeBranchSync').BranchSyncReply>;
  worktreeWorkspaceClutterSummary?: (req: import('../shared/worktreeWorkspaceClutter').WorkspaceClutterRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorkspaceClutterSummary>;
  worktreeWorkspaceClutterSummaryV2?: (req: import('../shared/worktreeWorkspaceClutter').WorkspaceClutterRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorkspaceClutterSummary>;
  worktreeWorkspaceClutterSummaryV3?: (req: import('../shared/worktreeWorkspaceClutter').WorkspaceClutterRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorkspaceClutterSummary>;
  worktreeCleanupCandidates?: (req: import('../shared/worktreeWorkspaceClutter').WorktreeCleanupCandidatesRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeCleanupCandidatesResponse>;
  worktreeCleanupCandidatesV2?: (req: import('../shared/worktreeWorkspaceClutter').WorktreeCleanupCandidatesRequest & { refreshSizes?: boolean; sizesStale?: boolean; cacheOnly?: boolean }) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeCleanupCandidatesResponse>;
  worktreeCleanupCandidatesV3?: (req: import('../shared/worktreeWorkspaceClutter').WorktreeCleanupCandidatesRequest & { refreshSizes?: boolean; sizesStale?: boolean; cacheOnly?: boolean; viewId?: string } & import('../shared/worktreeWorkspaceClutter').WorktreeStoragePageRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeCleanupCandidatesResponse>;
  worktreeOpenMultiboxUi?: (req: import('../shared/worktreeWorkspaceClutter').WorktreeOpenMultiboxUiRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeOpenMultiboxUiResult>;
  worktreeCurrentSize?: (request: { sessionId: string; viewId: string; cancel?: boolean }) => Promise<{ bytes: number; measuredAt: number } | null>;
  worktreeCleanupIdle?: (req: import('../shared/worktreeWorkspaceClutter').WorktreeDirectCleanupRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeDirectCleanupResult>;
  worktreeGetAutoCleanupPolicy?: () => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeAutoCleanupPolicy>;
  worktreeSetAutoCleanupPolicy?: (patch: import('../shared/worktreeWorkspaceClutter').WorktreeAutoCleanupPolicyPatch) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeAutoCleanupPolicy>;
  worktreeStorageOverview?: () => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeStorageOverviewResponse>;
  worktreeStorageOverviewV2?: (refreshSizes: boolean, cacheOnly?: boolean) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeStorageOverviewResponse>;
  worktreeStorageOverviewV3?: (refreshSizes: boolean, cacheOnly?: boolean, viewId?: string, baseRepo?: string, page?: import('../shared/worktreeWorkspaceClutter').WorktreeStoragePageRequest) => Promise<import('../shared/worktreeWorkspaceClutter').WorktreeStorageOverviewResponse>;
  worktreeListBranches: (req: {
    baseRepo: string;
  }) => Promise<import('@/lib/worktree.types').ListBranchesResp>;
  worktreeListSparseProfiles?: (req: {
    baseRepo: string;
  }) => Promise<import('@/lib/worktree.types').ListSparseProfilesResp>;
  worktreeRemovalPreview: (sessionId: string) => Promise<import('../shared/worktreeRecycle').WorktreeRemovalPreview>;
  worktreeRestoreStatus: (
    sessionId: string,
  ) => Promise<
    | { state: 'present'; worktreePath: string; hasSnapshot?: boolean }
    | { state: 'no-worktree' }
    | {
        state: 'restorable';
        worktreePath: string;
        hasSnapshot: boolean;
        autoRestoreFailed?: boolean;
        autoRestoreFailureReason?: 'git-error' | 'references-unverified' | 'in-use' | 'state-changed';
      }
    | { state: 'gone'; worktreePath: string }
  >;
  worktreeRestoreForSession: (sessionId: string) => Promise<{
    ok: boolean;
    snapshotApplied?: boolean;
    reason?: 'gone' | 'no-worktree' | 'git-error' | 'references-unverified' | 'in-use' | 'state-changed';
    detail?: string;
  }>;
  onWorktreeChanged: (callback: (payload: { sessionId: string }) => void) => () => void;
  worktreeListProvisioning?: () => Promise<
    import('../shared/worktreeProvisioning').WorktreeProvisioningSnapshot[]
  >;
  worktreeRetryProvisioning?: (sessionId: string) => Promise<{
    ok: boolean;
    snapshot?: import('../shared/worktreeProvisioning').WorktreeProvisioningSnapshot;
    errorCode?: string;
    message?: string;
  }>;
  onWorktreeProvisioningChanged?: (
    callback: (payload: {
      sessionId: string;
      snapshot: import('../shared/worktreeProvisioning').WorktreeProvisioningSnapshot | null;
    }) => void,
  ) => () => void;
  onWorktreeCreateProgress?: (
    callback: (payload: {
      sessionId: string;
      progress: import('../shared/worktreeProvisioning').WorktreeProvisioningProgress;
    }) => void,
  ) => () => void;

  hookControl: {
    get: () => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setEnabled: (
      enabled: boolean,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setLifecycleAnnouncement: (
      enabled: boolean,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setProviderEnabled: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
      enabled: boolean,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    addProject: (
      directory: string,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setXCompanion: (botId: string | null, expectedBotId: string | null) =>
      Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setProviderCompanion?: (
      provider: 'slack' | 'telegram' | 'feishu' | 'discord' | 'x' | 'wecom' | 'dingtalk',
      botId: string | null,
      expectedBotId: string | null,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setProviderDefaultWorkspace: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
      alias: string | null,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    bindRevoke: () => Promise<{ ok: true }>;
    addBinding: () => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    rebindTeam: (
      teamId: string,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    setSlackCommunications: (
      teamId: string,
      enabled: boolean,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    revokeTeam: (
      teamId: string,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    cancelPendingBind: () => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    providerBindStart: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
      scopeId?: string,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    providerBindCancel: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    providerBindSelect: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
      bindingId?: string,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    providerBindRevoke: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
      bindingId?: string,
    ) => Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    openProviderAction: (
      provider: 'telegram' | 'x' | 'feishu' | 'discord' | 'wecom' | 'dingtalk',
      action: import('../shared/hookControlIpc').ProviderOpenAction,
      scopeId?: string,
    ) => Promise<{ ok: true }>;
    getSharedProjectPrefs: () => Promise<{
      prefs: import('../shared/hookControlIpc').SharedProjectPrefsView;
    }>;
    setSharedProjectPrefs: (
      workspace: string,
      patch: import('../shared/hookControlIpc').HookPrefsPatch,
    ) => Promise<{ prefs: import('../shared/hookControlIpc').SharedProjectPrefsView }>;
    onSharedProjectPrefsChanged: (
      cb: (view: import('../shared/hookControlIpc').SharedProjectPrefsView) => void,
    ) => () => void;
    listFeishuGroups?: (appId: string) => Promise<{ groups: import('../shared/feishuGroupSettings').FeishuMentionedGroup[]; hook?: import('../shared/hookControlIpc').SlackHookView }>;
    setFeishuGroupSettings?: (appId: string, settings: import('../shared/feishuGroupSettings').FeishuGroupSettings) =>
      Promise<{ hook: import('../shared/hookControlIpc').SlackHookView }>;
    getTelegramBehavior: (bindingId: string) => Promise<{
      behavior: import('../shared/hookControlIpc').TelegramHookBehaviorState;
    }>;
    setTelegramBehavior: (
      bindingId: string,
      patch: import('../shared/hookControlIpc').TelegramHookBehaviorPatch,
    ) => Promise<{
      behavior: import('../shared/hookControlIpc').TelegramHookBehaviorState;
    }>;
    listTelegramGroups: (bindingId: string) => Promise<{
      groups: import('../shared/hookControlIpc').TelegramHookKnownGroup[];
    }>;
    setTelegramGroupActivation: (
      bindingId: string,
      chatId: string,
      mode: import('../shared/hookControlIpc').TelegramHookGroupActivationMode,
    ) => Promise<{
      behavior: import('../shared/hookControlIpc').TelegramHookBehaviorState;
    }>;
    getWorkspaceProviderSources: () => Promise<{
      entries: import('../shared/hookControlIpc').HookWorkspaceProviderSourceEntry[];
    }>;
    setWorkspaceProviderSource: (payload: {
      agentDeviceId?: string | null;
      channel: 'slack' | 'telegram' | 'x' | 'feishu' | 'shared';
      teamId: string | null;
      workspace: string;
      providerId: string | null;
      modelGroup?: string | null;
    }) => Promise<{
      entries: import('../shared/hookControlIpc').HookWorkspaceProviderSourceEntry[];
    }>;
    onWorkspaceProviderSourcesChanged: (
      listener: (
        entries: import('../shared/hookControlIpc').HookWorkspaceProviderSourceEntry[],
      ) => void,
    ) => () => void;
    onTelegramBehaviorChanged: (
      cb: (view: import('../shared/hookControlIpc').TelegramHookBehaviorState) => void,
    ) => () => void;
    onStatusChanged: (
      cb: (view: import('../shared/hookControlIpc').SlackHookView) => void,
    ) => () => void;
  };

  gitContext: {
    readGithub: (method: import('@cindy/maker-shared').GithubReadMethod, args: unknown) => Promise<Record<string, unknown>>;
    resolveGithubItem: (repository: string, number: number) => Promise<
      | { ok: true; kind: 'pr' | 'issue'; title: string; state: 'open' | 'closed' }
      | { ok: false; reason: 'not-connected' | 'not-found' | 'unavailable' }>;
    githubSetupStatus: () => Promise<import('../shared/githubSetup').GithubSetupState>;
    githubAppAccess: () => Promise<import('../shared/githubSetup').GithubAppAccess>;
    githubAppStatus: () => Promise<import('../shared/githubSetup').GithubAppConnectionState>;
    connectGithubApp: () => Promise<void>;
    installGithubApp: () => Promise<void>;
    disconnectGithubApp: () => Promise<void>;
    checkCindyStar: () => Promise<boolean | null>;
    starCindy: () => Promise<boolean | null>;
    githubConnection: () => Promise<import('../shared/githubSetup').GithubConnectionState>;
    startGithubSetup: (
      options?: import('../shared/githubSetup').GithubSetupStartOptions,
    ) => Promise<import('../shared/githubSetup').GithubSetupState>;
    cancelGithubSetup: () => Promise<import('../shared/githubSetup').GithubSetupState>;
    onGithubConnected: (cb: () => void) => () => void;
    onGithubSetupOpen?: (
      cb: (request?: import('../shared/githubSetup').GithubSetupOpenRequest) => void,
    ) => () => void;
    get: (workdir: string) => Promise<import('@/lib/gitContext.types').GitContextSnapshot>;
    getForSession: (input: {
      sessionId: string;
      workingDir: string | null;
      worktreePath: string | null;
      remoteHostId?: string | null;
    }) => Promise<import('@/lib/gitContext.types').SessionGitDirResult>;
    getForSshDraft: (input: { remoteHostId: string; workingDir: string }) =>
      Promise<import('@/lib/gitContext.types').GitHeadInfo | null>;
    findLinkedWorktree: (input: { sessionId: string }) => Promise<{
      workdir: string;
      branch: string | null;
    } | null>;
    watch: (workdir: string, consumer: string) => Promise<void>;
    unwatch: (workdir: string, consumer: string) => Promise<void>;
    listPrRefs: (sessionId: string) => Promise<import('@/lib/gitContext.types').SessionPrRef[]>;
    managePrRefs: (input: { sessionId: string } & (import('@cindy/maker-shared').SessionPrRefAction | { action: 'list' })) => Promise<import('@/lib/gitContext.types').SessionPrRef[]>;
    listAllPrRefs: () => Promise<import('@/lib/gitContext.types').SessionPrRef[] | null>;
    getPrStatuses: (
      queries: Array<{
        provider?: 'github' | 'gitlab';
        host?: string;
        owner: string;
        repo: string;
        prNumber: number;
      }>,
      options?: { refresh?: boolean },
    ) => Promise<import('@/lib/gitContext.types').PrStatusResult[]>;
    onChanged: (
      cb: (data: import('@/lib/gitContext.types').GitContextSnapshot) => void,
    ) => () => void;
    onPrRefsChanged: (cb: (data: { sessionId: string }) => void) => () => void;
    onPrStatusChanged: (
      cb: (
        data: import('@/lib/gitContext.types').PrStatusResult,
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
  };

  gitReview: {
    get: (params: {
      sessionId: string;
      ignoreWhitespace?: boolean;
    }) => Promise<import('@/lib/gitReview.types').ReviewData>;
    summary: (params: {
      sessionId: string;
    }) => Promise<import('@/lib/gitReview.types').ReviewDirtySummary>;
    commits: (params: {
      sessionId: string;
      baseRef?: string | null;
    }) => Promise<import('@/lib/gitReview.types').ReviewCommitListData>;
    commitDiff: (params: {
      sessionId: string;
      oid: string;
      ignoreWhitespace?: boolean;
    }) => Promise<import('@/lib/gitReview.types').ReviewCommitDiffData>;
    branchDiff: (params: {
      sessionId: string;
      baseRef?: string | null;
      ignoreWhitespace?: boolean;
    }) => Promise<import('@/lib/gitReview.types').ReviewBranchDiffData>;
    fileDiff: (
      params: { sessionId: string } & import('@/lib/gitReview.types').ReviewFileDiffRequest,
    ) => Promise<import('@/lib/gitReview.types').ReviewFileDiffData>;
    imagePreview: (params: {
      sessionId: string;
      diff: import('@/lib/gitReview.types').FileDiff;
      commitOid?: string | null;
      branchBaseRef?: string | null;
    }) => Promise<import('@/lib/gitReview.types').ReviewImagePreviewData>;
    markdownPreview: (params: {
      sessionId: string;
      diff: import('@/lib/gitReview.types').FileDiff;
      commitOid?: string | null;
      branchBaseRef?: string | null;
    }) => Promise<import('@/lib/gitReview.types').ReviewMarkdownPreviewData>;
    openFile: (params: { sessionId: string; path: string }) => Promise<void>;
    stageFile: (params: {
      sessionId: string;
      targets: import('@/lib/gitReview.types').ReviewFileTarget[];
    }) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    unstageFile: (params: {
      sessionId: string;
      targets: import('@/lib/gitReview.types').ReviewFileTarget[];
    }) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    discardFile: (params: {
      sessionId: string;
      targets: import('@/lib/gitReview.types').ReviewFileTarget[];
    }) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    stageHunk: (
      params: import('@/lib/gitReview.types').ReviewHunkOperationRequest,
    ) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    unstageHunk: (
      params: import('@/lib/gitReview.types').ReviewHunkOperationRequest,
    ) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    discardHunk: (
      params: import('@/lib/gitReview.types').ReviewHunkOperationRequest,
    ) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    stageAll: (params: {
      sessionId: string;
      targets: import('@/lib/gitReview.types').ReviewFileTarget[];
    }) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    unstageAll: (params: {
      sessionId: string;
      targets: import('@/lib/gitReview.types').ReviewFileTarget[];
    }) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    discardAll: (params: {
      sessionId: string;
      targets: import('@/lib/gitReview.types').ReviewFileTarget[];
    }) => Promise<import('@/lib/gitReview.types').ReviewStageOperationResult>;
    commit: (
      params: import('@/lib/gitReview.types').ReviewCommitRequest,
    ) => Promise<import('@/lib/gitReview.types').ReviewCommitResult>;
    push: (params: {
      sessionId: string;
      confirmForce?: import('@/lib/gitReview.types').ReviewPushConfirmForce;
      syncBeforePush?: boolean;
    }) => Promise<import('@/lib/gitReview.types').ReviewPushResult>;
  };

  sshAccess: import('../shared/sshAccess').SshAccessApi;
  sshDeviceHosts: import('../shared/sshAccess').SshDeviceHostsApi;
  taskManagement: import('../shared/taskManagement').TaskManagementApi;
  sidebarSettings: {
    claimLegacyRendererOwner: () => import('../shared/sidebarSettings').SidebarLegacyRendererOwnerClaim;
    loadSnapshot: () => import('../shared/sidebarSettings').SidebarSettingsSnapshot;
    mutatePinnedOrder: (
      mutation: import('../shared/sidebarSettings').SidebarPinnedOrderMutation,
      ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => Promise<string[]>;
    onPinnedOrderChanged: (
      cb: (
        order: string[],
        ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    setProjectHidden: (
      projectKey: string,
      hidden: boolean,
      ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => Promise<boolean>;
    onHiddenProjectKeysChanged: (
      cb: (
        projectKeys: string[],
        ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    setMainViewHidden: (
      ghostId: string,
      hidden: boolean,
      ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => Promise<string[]>;
    onHiddenMainViewGhostIdsChanged: (
      cb: (
        ghostIds: string[],
        ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    getProjectOrder: () => Promise<
      import('../shared/projectOrderSettings').SyncedProjectOrderSnapshot
    >;
    applyProjectOrder: (request: {
      manualProjectOrder: readonly string[];
      ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp;
      projectOrder: 'activity' | 'custom';
    }) => Promise<import('../shared/projectOrderSettings').SyncedProjectOrderSnapshot>;
    onProjectOrderChanged: (
      cb: (
        snapshot: import('../shared/projectOrderSettings').SyncedProjectOrderSnapshot,
        ownerStamp: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
  };

  remotePrecreatedWorktreeLedger: {
    list: () => Promise<RemotePrecreatedWorktreeLedgerSnapshot>;
    register: (record: PendingRemotePrecreatedWorktree) => Promise<{ persisted: boolean }>;
    forget: (target: PendingRemotePrecreatedWorktreeTarget) => Promise<{ persisted: boolean }>;
  };

  onUsageSessionSpendChanged: (
    cb: (
      data: {
        sessionId: string;
        totalMoney: import('../shared/regionalMoney').RegionalMoney;
        totalCostUsd?: number;
        totalCostUsdIsApproximate?: boolean;
      },
      ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => void,
  ) => () => void;
  onUsageSessionTokensChanged: (
    cb: (
      data: { sessionId: string; totalTokens: number },
      ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => void,
  ) => () => void;

  onUsageMessageTurnCost: (
    cb: (
      data: import('../shared/turnCostPayload').MessageTurnCostPayload,
      ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => void,
  ) => () => void;

  onUsageMessageModelMismatch: (
    cb: (
      data: {
        sessionId: string;
        clientId: string;
        modelMismatch: import('../shared/modelMismatch').ModelMismatchInfo;
      },
      ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
    ) => void,
  ) => () => void;

  legacyMigration: {
    onState: (
      cb: (data: {
        phase: 'confirm' | 'running' | 'done' | 'failed';
        stage?: 'db' | 'media' | 'dialogues' | 'browser' | null;
      }) => void,
    ) => () => void;
    getState: () => Promise<{
      phase: 'confirm' | 'running' | 'done' | 'failed' | null;
      stage?: 'db' | 'media' | 'dialogues' | 'browser' | null;
    }>;
    confirm: () => Promise<void>;
  };

  mekaCollab: import('../shared/mekaCollabIpc').MekaCollabInvoke & {
    invite(ownerGeneration: number, sessionId: string, personIds: readonly string[], options?: {
      sessionTitle?: string; jiraKey?: string; enableAccessMode?: 'exclusive' | 'free';
    }): Promise<void>;
    setInviteLink(ownerGeneration: number, sessionId: string, enabled: boolean, options?: {
      enableAccessMode?: 'exclusive' | 'free';
    }): Promise<string | null>;
    onPendingInvitesUpdated(callback: (payload: import('../shared/mekaCollabIpc').MekaCollabPendingInvites) => void): () => void;
    onSessionUpdated(callback: (payload: import('../shared/mekaCollabIpc').MekaCollabSessionUpdatedEvent & import('../shared/dataOwnerPush').DataOwnerPushStamp) => void): () => void;
    getAvailability(): Promise<boolean>;
    onAvailabilityChanged(listener: (available: boolean) => void): () => void;
  };
  mekaProviderHub: Omit<import('../shared/mekaProviderHub').MekaProviderHubBridge, 'onCatalogChanged'> & {
    onCatalogChanged: (
      callback: (
        snapshot: import('../shared/mekaProviderHub').MekaProviderHubCatalogSnapshot,
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
  };
  sessionDiscussion: {
    getMode(sessionId: string): Promise<import('../shared/sessionDiscussionMode').SessionDiscussionState>;
    setMode(sessionId: string, mode: import('../shared/sessionDiscussionMode').SessionDiscussionMode, expectedOwnerGeneration?: number): Promise<import('../shared/sessionDiscussionMode').SessionDiscussionState>;
    post(sessionId: string, payload: import('../shared/sessionDiscussionMode').SessionDiscussionPost): Promise<import('../shared/sessionDiscussionMode').SessionDiscussionPostResult>;
    onModeChanged(callback: (payload: { sessionId: string } & import('../shared/sessionDiscussionMode').SessionDiscussionState, ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void): () => void;
  };
  localDb: {
    onRuntimeCorruption?: (callback: (stamp: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void) => () => void;
    ensureReady: (userId: string, recovery?: import('../shared/dataOwnerPush').DataOwnerPushStamp) => Promise<
      | { ready: true }
      | {
          ready: false;
          error: {
            code: 'DB_INIT_FAILED' | 'DB_CORRUPT_NO_BACKUP' | 'MIGRATE_FAILED' | 'DB_SCHEMA_LOCKED' | 'DB_RUNTIME_CORRUPT';
            message: string;
          };
        }
    >;
    databaseSizeWarning: {
      getSettings: () => Promise<{
        thresholdGiB: number;
        disabled: boolean;
        isCustomized?: boolean;
        defaultThresholdGiB: number;
      }>;
      setSettings: (settings: { thresholdGiB?: number; disabled?: boolean }) => Promise<{
        thresholdGiB: number;
        disabled: boolean;
        isCustomized?: boolean;
        defaultThresholdGiB: number;
      }>;
      resetSettings: () => Promise<{
        thresholdGiB: number;
        disabled: boolean;
        isCustomized?: boolean;
        defaultThresholdGiB: number;
      }>;
      getStatus: () => Promise<{ databaseBytes: number | null }>;
      measure: () => Promise<{ databaseBytes: number | null }>;
      onChanged: (callback: () => void) => () => void;
    };
    maintenance: {
      scan: (
        input: import('../shared/localDbMaintenance').DbSlimmingScanInput,
      ) => Promise<import('../shared/localDbMaintenance').DbSlimmingScanResult>;
      chooseBackupDirectory: () => Promise<
        import('../shared/localDbMaintenance').DbSlimmingBackupDirectorySelection
      >;
      schedule: (
        input: import('../shared/localDbMaintenance').DbSlimmingScheduleInput,
      ) => Promise<import('../shared/localDbMaintenance').DbSlimmingScheduleResult>;
      restartOutcome: (
        attempt: string,
      ) => Promise<import('../shared/localDbMaintenance').DbSlimmingRestartOutcomeResult>;
      getLastResult: () => Promise<import('../shared/localDbMaintenance').DbSlimmingResult | null>;
      openLastBackupDirectory: () => Promise<{ opened: boolean }>;
      getStartupProgress: () => Promise<
        import('../shared/localDbMaintenance').DbSlimmingStartupProgress | null
      >;
      cancelStartup: () => Promise<
        import('../shared/localDbMaintenance').DbSlimmingStartupCancelResult
      >;
      onStartupProgress: (
        callback: (
          progress: import('../shared/localDbMaintenance').DbSlimmingStartupProgress | null,
        ) => void,
      ) => () => void;
    };
    migration: {
      observeHost?: import('../shared/localDbMigration').ObserveHostMigration;
      getStartupProgress: () => Promise<
        import('../shared/localDbMigration').DbMigrationStartupProgress | null
      >;
      onStartupProgress: (
        callback: (
          progress: import('../shared/localDbMigration').DbMigrationStartupProgress | null,
        ) => void,
      ) => () => void;
    };
    sessions: {
      list: {
        (
          limit?: number,
          status?: 'active' | 'archived' | 'all',
          options?: ElectronLocalDbSessionListRegularOptions,
        ): Promise<import('@/lib/ccAgent.types').Session[]>;
        (
          limit?: number,
          status?: 'active' | 'archived' | 'all',
          options?: ElectronLocalDbSessionListUsageOptions,
        ): Promise<import('@/lib/ccAgent.types').UsageHistorySession[]>;
        (
          limit?: number,
          status?: 'active' | 'archived' | 'all',
          options?: ElectronLocalDbSessionListOptions,
        ): Promise<
          | import('@/lib/ccAgent.types').Session[]
          | import('@/lib/ccAgent.types').UsageHistorySession[]
        >;
      };
      create: (body?: {
        id?: string;
        workingDir?: string;
        workspaceKind?: import('@/lib/ccAgent.types').WorkspaceKind;
        model?: string;
        effort?: string;
        permissionMode?: string;
        fastMode?: boolean | 'ultrafast';
        planModeEnabled?: boolean;
        agentKind?: 'cc' | 'codex' | 'pi' | 'acp';
        orcaRole?: import('@/lib/ccAgent.types').OrcaRole | null;
        extraDirs?: string[];
        writableDirs?: string[];
        remoteHostId?: string;
        agentDeviceId?: string;
        providerId?: string | null;
        mekaProjectId?: string | null;
        mekaRoleId?: string | null;
        isFormal?: boolean;
        formal?: import('../shared/meka-formal').FormalSessionData | null;
        source?: 'cindy-make';
        provisional?: boolean;
      }) => Promise<import('@/lib/ccAgent.types').Session>;
      get: (
        id: string,
        owner?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => Promise<import('@/lib/ccAgent.types').Session>;
      getMany: (ids: string[]) => Promise<import('@/lib/ccAgent.types').Session[]>;
      archiveLinkedSideChat: (id: string, parentId: string) => Promise<import('@/lib/ccAgent.types').Session>;
      resolveReferences: (
        sessionIds: string[],
      ) => Promise<import('../shared/sessionReference').SessionReference[]>;
      projectArchive: (request: import('../shared/projectArchive').ProjectArchiveRequest) =>
        Promise<import('../shared/projectArchive').ProjectArchiveMember[] | import('../shared/projectArchive').ProjectArchiveReceipt>;
      restoreIfArchived: (
        id: string,
        expected: {
          workingDir: string | null;
          workspaceKind: import('@/lib/ccAgent.types').WorkspaceKind;
          remoteHostId: string | null;
        },
      ) => Promise<import('@/lib/ccAgent.types').Session | null>;
      update: (
        id: string,
        patch: {
          title?: string;
          workingDir?: string;
          workspaceKind?: import('@/lib/ccAgent.types').WorkspaceKind;
          model?: string;
          effort?: string;
          permissionMode?: string;
          fastMode?: boolean | 'ultrafast';
          planModeEnabled?: boolean;
          sdkSessionId?: string | null;
          totalTokenUsage?: number;
          totalCostUsd?: number;
          contextTokens?: number;
          contextWindow?: number;
          clearedAt?: string | null;
          pinnedAt?: string | null;
          notificationsMuted?: boolean;
    snoozedUntil?: string | null;
          inboxHandled?: string | null | { reopen: string };
          status?: import('@/lib/ccAgent.types').SessionStatus;
          orcaRole?: import('@/lib/ccAgent.types').OrcaRole | null;
          extraDirs?: string[];
          writableDirs?: string[];
        },
      ) => Promise<import('@/lib/ccAgent.types').Session>;
      touchUserSend: (id: string, atMs: number | undefined, owner: import('../shared/dataOwnerPush').DataOwnerPushStamp) => Promise<void>;
      setPinnedCardSummaries: (enabled: boolean) => Promise<void>;
      interruptedPending: () => Promise<string[]>;
      interruptedAwaitingAnswer?: () => Promise<import('../shared/interruptedTurn').InterruptedAwaitingAnswer[]>;
      interruptedResumeCandidates: () => Promise<
        { sessionId: string; interruptedAt: number; activity: string | null }[]
      >;
      startupAutoResumeSummary?: () => Promise<{
        mode: 'resumed' | 'waiting-network' | 'disabled' | 'none';
        count: number;
      }>;
      errorTailPending: () => Promise<string[]>;
      dismissPendingAlerts: (
        sessionIds: string[], owner: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => Promise<{ dismissed: number; processed: string[]; failed: string[] }>;
      ackInterrupted: (id: string) => Promise<void>;
    };
    mekaProjects: {
      list: () => Promise<import('../shared/meka-projects').MekaProject[]>;
      get: (id: string) => Promise<import('../shared/meka-projects').MekaProject | null>;
      inspectPath: (
        path: string,
      ) => Promise<import('../shared/meka-projects').MekaProjectFile | null>;
      create: (input: {
        displayName: string;
        description?: string | null;
        path: string;
        additionalPaths?: readonly string[];
        tags?: readonly string[];
      }) => Promise<import('../shared/meka-projects').MekaProject>;
      resetBuiltin: (id: string) => Promise<import('../shared/meka-projects').MekaProject>;
      update: (input: {
        id: string;
        patch: {
          displayName?: string;
          description?: string | null;
          path?: string;
          tags?: readonly string[];
          formalWorkflowEnabled?: boolean;
          workflowType?: import('../shared/meka-projects').MekaWorkflowType;
          jiraProjectKey?: string | null;
          gitlabProjectUrl?: string | null;
        };
      }) => Promise<import('../shared/meka-projects').MekaProject>;
      delete: (id: string) => Promise<void>;
      resolvePath: (id: string) => Promise<{ resolvedPath: string | null }>;
    };
    mekaRoles: {
      list: (projectId: string) => Promise<import('../shared/meka-projects').MekaRole[]>;
      create: (input: {
        projectId: string;
        roleFile: Omit<
          import('../shared/meka-projects').MekaRoleManifestFile,
          'id' | 'name' | 'projectId'
        >;
        sortOrder?: number;
      }) => Promise<import('../shared/meka-projects').MekaRole>;
      update: (input: {
        projectId: string;
        roleFile: import('../shared/meka-projects').MekaRoleManifestFile;
        sortOrder?: number;
      }) => Promise<import('../shared/meka-projects').MekaRole>;
      delete: (id: string) => Promise<void>;
      readManifest: (
        id: string,
      ) => Promise<import('../shared/meka-projects').MekaRoleManifestFile | null>;
    };
    mekaProjectMetadata: {
      discover: (
        projectId: string,
      ) => Promise<import('../shared/meka-projects').MekaProjectMetadata[]>;
      list: (projectId: string) => Promise<import('../shared/meka-projects').MekaProjectMetadata[]>;
      loadProject: (
        projectId: string,
      ) => Promise<import('../shared/meka-projects').MekaProjectFile>;
      saveProject: (input: {
        projectId: string;
        project: import('../shared/meka-projects').MekaProjectFile;
      }) => Promise<import('../shared/meka-projects').MekaProjectFile>;
      gitRemote: (projectId: string) => Promise<string | null>;
    };
    mekaSkillCatalog: {
      list: () => Promise<import('../shared/meka-projects').MekaSkillCatalogEntry[]>;
    };
    mekaFormal: {
      providerList: () => Promise<string[]>;
      checkAuth: (input: {
        projectId: string;
        type: 'jira' | 'gitlab';
      }) => Promise<
        { ok: true } | { ok: false; reason: 'NOT_CONNECTED' | 'AUTH_EXPIRED' | 'NETWORK' }
      >;
      fetchIssues: (input: { projectId: string; type: 'jira' | 'gitlab' }) => Promise<
        | {
            ok: true;
            data: Array<{ ref: string; title: string; webUrl: string }>;
          }
        | { ok: false; error: string; detail?: string }
      >;
      prepare: (input: { projectId: string; type: 'jira' | 'gitlab'; link: string }) => Promise<
        | {
            ok: true;
            data: {
              formal: import('../shared/meka-formal').FormalSessionData;
              firstMessage: string;
              titlePrefix: string;
            };
          }
        | { ok: false; error: string; detail?: string }
      >;
    };

    bots: {
      ownsProject: (workingDir: string) => Promise<boolean>;
      projectRepository: (botId: string, retry: boolean) => Promise<import('../shared/botProjectMode').BotProjectRepositoryStatus>;
      workspaceMigration?: {
        getStatus: (
          botId: string,
        ) => Promise<import('../shared/workspaceMigration').WorkspaceMigrationStatus>;
        chooseTarget: (
          botId: string,
          useDefault?: boolean,
        ) => Promise<import('../shared/workspaceMigration').WorkspaceMigrationChooseTargetResult>;
        schedule: (
          input: import('../shared/workspaceMigration').WorkspaceMigrationScheduleInput,
        ) => Promise<import('../shared/workspaceMigration').WorkspaceMigrationScheduleResult>;
        cancel: (
          botId: string,
        ) => Promise<import('../shared/workspaceMigration').WorkspaceMigrationStatus>;
        restart: (
          botId: string,
        ) => Promise<import('../shared/workspaceMigration').WorkspaceMigrationRestartResult>;
        restartOutcome: (
          attempt: string,
        ) => Promise<import('../shared/workspaceMigration').WorkspaceMigrationRestartOutcomeResult>;
        getStartupProgress: () => Promise<
          import('../shared/workspaceMigration').WorkspaceMigrationStartupProgress | null
        >;
        onStartupProgress: (
          callback: (
            progress:
              | import('../shared/workspaceMigration').WorkspaceMigrationStartupProgress
              | null,
          ) => void,
        ) => () => void;
      };
      getModelChainSettings: () => Promise<{
        modelChain: import('../shared/botModelChain').BotModelRoute[];
        isCustomized: boolean;
      }>;
      resetModelChainSettings: () => Promise<{
        modelChain: import('../shared/botModelChain').BotModelRoute[];
        isCustomized: boolean;
      }>;
      setModelChainSettings: (body: {
        modelChain: import('../shared/botModelChain').BotModelRoute[];
      }) => Promise<{
        modelChain: import('../shared/botModelChain').BotModelRoute[];
        isCustomized: boolean;
      }>;
      list: (body?: {
        lastReadAtByBotId?: Record<string, number>;
        welcomeContext?: import('../shared/botWelcomeContext').BotWelcomeContext;
        locale?: import('../shared/locale').SupportedLocale;
      }) => Promise<unknown[]>;
      readState?: {
        get: () => Promise<{ ownerId: string | null; positions: Record<string, number>; acknowledgedPositions?: Record<string, number> }>;
        update: (body: {
          ownerId: string;
          mark?: Record<string, number>;
          seed?: Record<string, number>;
          prune?: { botIds?: string[]; groupIds?: string[] };
        }) => Promise<{ ownerId: string | null; positions: Record<string, number>; acknowledgedPositions?: Record<string, number> }>;
        onChanged: (
          callback: (payload: unknown, ownerStamp?: unknown) => void,
        ) => () => void;
      };
      get: (botId: string) => Promise<unknown>;
      generateDraft: (
        body: import('../shared/botCreation').BotCreationRequest,
      ) => Promise<import('../shared/botCreation').BotCreationDraft>;
      generateAvatar: (token: string) => Promise<{ avatarImageBase64: string }>;
      chooseAvatarSource: () => Promise<{ canceled: boolean; previewDataUrl?: string }>;
      chooseAvatar: (body: { botId: string; avatarImageBase64?: string; expectedAvatar?: string }) => Promise<{
        canceled: boolean;
        profile?: unknown;
      }>;
      searchHistory: (
        body: import('../shared/botLifecycle').BotHistorySearchRequest,
      ) => Promise<import('../shared/botLifecycle').BotHistorySearchResponse>;
      create: (body: unknown) => Promise<unknown>;
      update: (body: unknown) => Promise<unknown>;
      retryInvitation: (botId: string) => Promise<void>;
      createCanonicalSession: (body: {
        botId: string;
        expectedCanonicalSessionId: string | null;
        expectedProfileVersion: number;
        recoverMissingOnly?: boolean;
      }) => Promise<{
        created: boolean;
        canonicalSessionId: string;
        session: import('@/lib/ccAgent.types').Session;
      }>;
      history: (botId: string) => Promise<unknown[]>;
      dmThread: {
        ensure: (body: { botId: string; rootSessionId: string; rootClientId: string; title?: string }) => Promise<
          | { ok: true; sessionId: string; created: boolean }
          | { ok: false; errorCode: 'BOT_UNAVAILABLE' | 'NO_MODEL' | 'ROOT_UNAVAILABLE'; message: string }
        >;
        list: (body: { botId: string; rootSessionId: string }) => Promise<import('../shared/botDmThread').BotDmThreadSummary[]>;
      };
      projects: {
        list: (botId: string) => Promise<import('../shared/botWorkbench').BotProjectOption[]>;
        set: (botId: string, projectId: string, linked: boolean) => Promise<import('../shared/botWorkbench').BotProjectOption[]>;
      };
      workbench: {
        followScopes: () => Promise<Array<{ botId: string; sessionIds?: string[]; delegatedSessionIds?: string[] }>>;
      };
      listSkills: (botId: string, purpose?: 'config-sync') => Promise<import('../shared/botSkill').BotSkillListItem[]>;
      skills: {
        core: () => Promise<import('../shared/botSkill').BotCoreSkill>;
        read: (botId: string, slug: string) => Promise<import('../shared/botSkill').BotSkillDetail | null>;
        save: (botId: string, skill: import('../shared/botSkill').BotSkillSaveInput) => Promise<void>;
        setEnabled: (botId: string, slug: string, enabled: boolean) => Promise<void>;
        delete: (botId: string, slug: string) => Promise<void>;
      };
      memory: {
        list: (
          botId: string,
          query?: string,
        ) => Promise<import('../shared/botMemory').BotMemorySummary[]>;
        read: (
          botId: string,
          filename: string,
        ) => Promise<import('../shared/botMemory').BotMemoryDetail>;
        update: (
          body: import('../shared/botMemory').BotMemoryUpdateInput,
        ) => Promise<import('../shared/botMemory').BotMemoryDetail>;
        delete: (body: import('../shared/botMemory').BotMemoryDeleteInput) => Promise<void>;
      };
    };
    conversations: {
      search: (
        request: import('../shared/conversationSearch').ConversationSearchRequest,
      ) => Promise<import('../shared/conversationSearch').ConversationSearchResponse>;
    };
    recentWorkdirs: {
      list: () => Promise<
        Array<{
          path: string;
          lastUsedAt: string;
          exists: boolean;
          knownAgentKinds: string[];
        }>
      >;
      remove: (input: { path: string }) => Promise<{ deleted: boolean }>;
      onChanged: (
        callback: (
          data: { path: string },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
    };
    rightSidebarTabs: {
      list: (input: { sessionId: string }) => Promise<{
        tabs: Array<{
          id: string;
          sessionId: string;
          kind: string;
          position: number;
          state: unknown;
          isActive: boolean;
          createdAt: number;
          updatedAt: number;
        }>;
        activeTabId: string | null;
      }>;
      ensureSingleton: (input: { sessionId: string; kind: string; state?: unknown }) => Promise<{
        tab: {
          id: string;
          sessionId: string;
          kind: string;
          position: number;
          state: unknown;
          isActive: boolean;
          createdAt: number;
          updatedAt: number;
        } | null;
        created: boolean;
        persistable: boolean;
      }>;
      upsert: (input: {
        id: string;
        sessionId: string;
        kind: string;
        position: number;
        state?: unknown;
      }) => Promise<{ ok: true }>;
      close: (input: { id: string }) => Promise<{ ok: true }>;
      setActive: (input: { sessionId: string; id: string | null }) => Promise<{ ok: true }>;
      reorder: (input: { sessionId: string; orderedIds: string[] }) => Promise<{ ok: true }>;
      onChanged?: (cb: (payload: { sessionId: string }) => void) => () => void;
    };
    subagentRuns: {
      list: (
        input: import('@cindy/maker-shared/subagent-workspace').SubagentRunsListRequest,
      ) => Promise<import('@cindy/maker-shared/subagent-workspace').SubagentRunsListResponse>;
      detail: (
        input: import('@cindy/maker-shared/subagent-workspace').SubagentRunDetailRequest,
      ) => Promise<import('@cindy/maker-shared/subagent-workspace').SubagentRunDetailResponse>;
      transcript: (
        input: import('@cindy/maker-shared/subagent-workspace').SubagentTranscriptPageRequest,
      ) => Promise<import('@cindy/maker-shared/subagent-workspace').SubagentTranscriptPageResponse>;
      onChanged: (
        callback: (
          payload: import('@cindy/maker-shared/subagent-workspace').SubagentRunsChangedPayload,
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
    };
    taskTags: {
      onChanged: (
        cb: (
          payload: { tags: import('@cindy/maker-shared').TaskTag[] },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
      execute: (
        request: import('@cindy/maker-shared').TaskTagRequest,
      ) => Promise<import('@cindy/maker-shared').TaskTagResult>;
    };
    projectAliases: {
      autoIcon: (input: { projectKey: string }) => Promise<unknown>;
      iconImage: (input: { projectKey: string }) => Promise<string | null>;
      cachedAutoIcon?: (input: { deviceId?: string | null; projectKey: string; fetch?: boolean }) => Promise<import('../shared/deviceLinkIpc').CachedAutomaticProjectIcon | null>;
      cachedIconImage?: (input: { deviceId?: string | null; projectKey: string; icon: string; fetch?: boolean }) => Promise<string | null>;
      snapshot: (input?: { previewName: string }) => Promise<import('@cindy/maker-shared/project-alias-sync').HostProjectAliasesSnapshot>;
      updateInfo: (input: {projectKey: string; create?: boolean; asyncImport?: boolean; shallow?: boolean; replaceImportId?: string; repositoryUrl?: string; field: 'name' | 'icon' | 'notificationsMuted' | 'profile'; value: string | boolean | null | {name?: string; icon?: string | null; notificationsMuted?: boolean; directories?: readonly import('@cindy/maker-shared/project-alias-sync').ProjectDirectory[]}; dataOwnerId: string | null; ownerGeneration: number}) => Promise<import('@cindy/maker-shared/project-alias-sync').HostProjectAliasesSnapshot>;
      listImports?: () => Promise<import('@cindy/maker-shared/project-alias-sync').ProjectImportJob[]>;
      cancelImport?: (input: { importId: string; dataOwnerId: string | null; ownerGeneration: number }) => Promise<{ ok: boolean }>;
      dismissImport?: (input: { importId: string; dataOwnerId: string | null; ownerGeneration: number }) => Promise<{ ok: boolean }>;
      onImportsChanged?: (
        cb: (
          payload: import('@cindy/maker-shared/project-alias-sync').ProjectImportsChangedPayload,
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
      list: () => Promise<import('../shared/projectAliases').ProjectAlias[]>;
      set: (input: {
        projectKey: string;
        alias: string;
      }) => Promise<import('../shared/projectAliases').ProjectAlias | null>;
      delete: (projectKey: string) => Promise<void>;
      onChanged: (cb: () => void) => () => void;
    };
    sessionImport: {
      scan: (request?: { force?: boolean }) => Promise<import('../shared/sessionImport').ImportScanResult>;
      start: (keys: string[]) => Promise<import('../shared/sessionImport').ImportJobView>;
      status: (requestId?: string) => Promise<import('../shared/sessionImport').ImportJobView | null>;
      cancel: (requestId: string) => Promise<boolean>;
      relocate: (sessionId: string, workingDir: string) => Promise<{ ok: true }>;
      onProgress: (cb: (view: import('../shared/sessionImport').ImportJobView) => void) => () => void;
    };
    sessionShare: {
      export: (request: {
        sessionId: string;
        password?: string;
        excludeMedia?: boolean;
      }) => Promise<
        | {
            status: 'ok';
            filePath: string;
            fidelity: 'full' | 'partial' | 'db-only';
            missingTranscripts: string[];
            mediaMissing: number;
            orcaWorkers: number;
          }
        | { status: 'canceled' }
        | { status: 'oversize'; totalBytes: number; mediaBytes: number; limitBytes: number }
      >;
      inspect: (request?: {
        filePath?: string;
      }) => Promise<
        | { status: 'canceled' }
        | { draftId: string; encrypted: true }
        | { draftId: string; encrypted: false; preview: SessionSharePreview }
      >;
      unlock: (request: { draftId: string; password: string }) => Promise<SessionSharePreview>;
      commit: (request: {
        draftId: string;
        workingDir?: string;
        draftPrefs?: {
          model?: string;
          effort?: string;
          permissionMode?: string;
          planMode?: boolean;
          fastMode?: boolean | 'ultrafast';
          providerId?: string | null;
        };
        overwrite?: boolean;
        useWorktree?: boolean;
      }) => Promise<{
        sessionId: string;
        fidelity: 'full' | 'partial' | 'db-only';
        notes: string[];
        orcaWorkers: number;
      }>;
      cancel: (request: { draftId: string }) => Promise<{ ok: boolean }>;
      classifyPath: (request: {
        path: string;
      }) => Promise<{ kind: 'share' | 'directory' | 'other' }>;
    };
    orcaWorkflows: {
      projectContext: {
        (leadSessionId: string): Promise<import('../shared/orca-worker-project').WorkerProjectContext>;
        (leadSessionId: string, directory: string): Promise<import('../shared/orca-worker-project').WorkerProjectInfo>;
      };
      projectLabel: (workerSessionId: string) => Promise<{name: string; path: string} | null>;
      getByLeadSession: (leadSessionId: string) => Promise<OrcaTeamRecord | null>;
      getByWorkerSession: (workerSessionId: string) => Promise<OrcaTeamRecord | null>;
      listWorkersByLead: (leadSessionId: string) => Promise<OrcaWorkerRecord[]>;
      listWorkersByLeads?: (
        leadSessionIds: string[],
      ) => Promise<Record<string, OrcaWorkerRecord[]>>;
      updateWorkerStatus: (
        workerId: string,
        status: 'idle' | 'running' | 'done' | 'error',
      ) => Promise<void>;
      onHostMembersChanged?: (cb: (leads: string[] | null, stamp?: unknown) => void) => () => void;
      onOrcaWorkerChanged: (cb: (payload: unknown) => void) => () => void;
      createWorker: (input: Record<string, unknown>) => Promise<unknown>;
      switchFocus: (input: Record<string, unknown>) => Promise<unknown>;
      idleWorker: (
        leadSessionId: string,
        workerId: string,
        expectedStatus?: 'done',
      ) => Promise<unknown>;
      archiveWorker: (leadSessionId: string, workerId: string) => Promise<unknown>;
      updateWorker: (input: {
        leadSessionId: string;
        workerId: string;
        role?: string;
        label?: string;
      }) => Promise<unknown>;
      endTeam: (leadSessionId: string) => Promise<unknown>;
      getCollaborationSettings: () => Promise<unknown>;
      listExecutionDevices: () => Promise<unknown>;
      setCollaborationSetting: (key: string, value: number | import('@cindy/maker-shared/orca-team').OrcaRemoteWorkerDefault | null) => Promise<unknown>;
      resetCollaborationSettings: () => Promise<unknown>;
    };
    messages: {
      historyView: (
        sessionId: string,
        opts?: { before?: string | null; lazyDetails?: boolean },
      ) => Promise<
        import('@cindy/maker-shared/message-window').HistoryViewPage<
          import('@/lib/ccAgent.types').Message
        >
      >;
      workDetails: (
        sessionId: string,
        ref: import('@cindy/maker-shared/message-window').HistoryWorkReference,
        opts?: { after?: string | null },
      ) => Promise<
        import('@cindy/maker-shared/message-window').HistoryDetailPage<
          import('@/lib/ccAgent.types').Message
        >
      >;
      list: (
        sessionId: string,
        opts?: { limit?: number; before?: string; beforeTs?: number },
      ) => Promise<import('@/lib/ccAgent.types').Message[]>;
      navIndex: (
        sessionId: string,
        opts?: import('../shared/messageNavIndex').NavIndexPageOptions,
      ) => Promise<import('../shared/messageNavIndex').NavIndexPageResult>;
      estimatedSessionValue: (sessionId: string, options?: { includeBreakdown?: boolean; clientId?: string }) => Promise<{
        costBreakdown?: import('@cindy/maker-shared/usage-cost-details').UsageCostRow[];
        totalValueMoney?: import('../shared/regionalMoney').RegionalMoney | null;
        totalValueUsd?: number;
        entries: Array<{
          clientId: string;
          money?: import('../shared/regionalMoney').RegionalMoney;
          costUsd?: number;
          turnUsageDetails?: unknown;
        }>;
      }>;
      around: (
        sessionId: string,
        messageId: string,
        opts?: { radius?: number },
      ) => Promise<import('@/lib/ccAgent.types').Message[]>;
      aroundClientId: (
        sessionId: string,
        clientId: string,
        opts?: { radius?: number },
      ) => Promise<import('@/lib/ccAgent.types').Message[]>;
      create: (
        sessionId: string,
        body: {
          clientId: string;
          role: import('@/lib/ccAgent.types').MessageRole;
          content: unknown;
          toolUseId?: string;
          createdAt?: string;
          agentMeta?: import('@/lib/ccAgent.types').AgentMeta | null;
        },
      ) => Promise<import('@/lib/ccAgent.types').Message>;
      updateContent: (
        sessionId: string,
        clientId: string,
        content: unknown,
      ) => Promise<import('@/lib/ccAgent.types').Message>;
      dismissError: (
        sessionId: string,
        clientId: string,
      ) => Promise<import('@/lib/ccAgent.types').Message>;
      onCreated: (
        callback: (
          payload: {
            sessionId: string;
            message: import('@/lib/ccAgent.types').Message;
          },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
      onChanged: (
        callback: (
          payload: { sessionId: string; message: import('@/lib/ccAgent.types').Message },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
      onDeleted: (
        callback: (
          payload: { sessionId: string; clientId: string },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
      onErrorPersisted: (
        callback: (
          payload: { sessionId: string },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
    };
    sessionsPush: {
      onCreated: (
        callback: (
          payload: {
            sessionId: string;
            includeArchived?: boolean;
            silentPendingArchive?: boolean;
            session?: { status?: string };
          },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
      onPatched: (
        callback: (
          payload: {
            sessionId: string;
            patch: Partial<import('@/lib/ccAgent.types').Session>;
          },
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
    };
    onCorruptionRestored: (cb: (info: CorruptionRestoredPayload) => void) => () => void;
    onSchemaDriftWarning: (cb: (info: SchemaDriftWarningPayload) => void) => () => void;
  };

  rsbBrowserBridge: {
    reportPreviewOpener: (input: import('../shared/rsbBrowserBridge').RsbFilePreviewReportPayload) => Promise<unknown>;
    report: (input: {
      sessionId: string;
      tabId: string;
      webContentsId: number;
    }) => Promise<{ ok: true }>;
    release: (input: { tabId: string }) => Promise<{ ok: true }>;
    snapshot: (input: { liveTabIds: string[] }) => Promise<{
      ok: true;
      dropped: string[];
      kept: number;
      pinnedTabIds: string[];
    }>;
    captureScreenshot: (input: { tabId: string }) => Promise<{ ok: true }>;
    captureScreenshotData: (input: { tabId: string }) => Promise<{ ok: true; data: Uint8Array }>;
    onPin: (cb: (payload: { tabId: string }) => void) => () => void;
    onUnpin: (cb: (payload: { tabId: string }) => void) => () => void;
    onTabOpRequest: (
      cb: (req: import('../shared/rsbBrowserBridge').RsbBrowserBridgeTabOpRequest) => void,
    ) => () => void;
    tabOpResult: (
      result: import('../shared/rsbBrowserBridge').RsbBrowserBridgeTabOpResult,
    ) => Promise<{ ok: true } | { ok: false; error: string }>;
    setActiveSession: (input: { sessionId: string | null }) => Promise<{ ok: true }>;
    setForeground: (input: { tabId: string | null }) => Promise<{ ok: true }>;
    forceKill: (input: { tabId: string; webContentsId?: number }) => Promise<{ ok: true }>;
    onResourceEvent: (
      cb: (event: import('../shared/rsbBrowserBridge').RsbBrowserBridgeResourceEvent) => void,
    ) => () => void;
  };

  processMonitor: {
    subscribe: () => Promise<void>;
    unsubscribe: () => Promise<void>;
    terminate: (
      request: import('../shared/processMonitor').TerminateAgentProcessRequest,
    ) => Promise<import('../shared/processMonitor').TerminateAgentProcessResult>;
    onSample: (
      cb: (sample: import('../shared/processMonitor').ProcessMonitorSample) => void,
    ) => () => void;
  };

  browserBackend: {
    getState: () => Promise<{
      active: 'external' | 'rsb-webview' | 'user-browser';
      systemDefault: 'external' | 'rsb-webview' | 'user-browser';
      isOverride: boolean;
      useRealProfile: boolean;
    }>;
    setKind: (kind: 'external' | 'rsb-webview' | 'user-browser') => Promise<{
      ok: true;
      active: 'external' | 'rsb-webview' | 'user-browser';
    }>;
    reset: () => Promise<{ ok: true; active: 'external' | 'rsb-webview' | 'user-browser' }>;
    getHealth: () => Promise<BrowserBackendHealth>;
    recover: () => Promise<BrowserBackendRecoveryResult>;
    setUseRealProfile: (enabled: boolean) => Promise<{ ok: true; enabled: boolean }>;
    probeSourceRead: () => Promise<BrowserBackendSourceReadAccess>;
    openExtensionStore?: () => Promise<
      import('../shared/browserBackend').BrowserExtensionStoreOpenResult
    >;
  };

  dialog: {
    previewProjectImport: (params: { parent: string; name: string; projectGrantScope: string }) => Promise<string>;
    showOpenDirectory: (params?: {
      defaultPath?: string;
      writableGrantScope?: string;
      projectGrantScope?: string;
      sessionShareDraftId?: string;
    }) => Promise<{
      success: boolean;
      path: string | null;
    }>;
    authorizeRecentWritableDirectory: (params: {
      directory: string;
      writableGrantScope: string;
    }) => Promise<{ success: true }>;
    showOpenFile: (params?: {
      defaultPath?: string;
      filters?: Array<{ name: string; extensions: string[] }>;
    }) => Promise<{
      success: boolean;
      path: string | null;
    }>;
    showOpenResource: (params?: { defaultPath?: string }) => Promise<{
      success: true;
      path: string | null;
      kind: 'file' | 'directory' | null;
    }>;
  };

  maker: {
    listAvailableAgents: () => Promise<Array<'claude-code' | 'codex' | 'pi'>>;
    listPluginEngines: () => Promise<import('../shared/pluginEngines').PluginEngineView[]>;
    getPluginEngineUsage?: (key: string, task?: import('../shared/pluginEngines').PluginEngineUsageTask) => Promise<import('@cindy/plugin-protocol').GhostHarnessUsage | null>;
    refreshPluginEngines?: (targetGhostId?: string) => Promise<void>;
    setPluginEngineRemoteUse?: (key: string, enabled: boolean) => Promise<{ supported: boolean; enabled: boolean }>;
    setPluginEnginePrefs?: (
      input: import('../shared/pluginEngines').PluginEnginePrefsInput,
    ) => Promise<import('../shared/pluginEngines').PluginEngineView | null>;
    onPluginEnginesChanged: (
      cb: (engines: import('../shared/pluginEngines').PluginEngineView[]) => void,
    ) => () => void;
    onAgentsChanged: (cb: () => void) => () => void;
    getCapabilities: (agentKind: 'claude-code' | 'codex' | 'pi') => Promise<unknown>;
    listBotDelegations: (
      parentSessionId: string,
    ) => Promise<import('../shared/botDelegation').BotDelegationListResult>;
    getBotDirectMessageThread: (
      threadId: string,
      viewerBotId: string,
    ) => Promise<import('../shared/botDirectMessage').BotDirectMessageThreadResult>;
    chatServer: import('../shared/botGroupChat').ChatServerApi;
    groupBotSettingsList: (
      groupId: string,
    ) => Promise<Record<string, import('../shared/groupBotSettings').GroupBotSettingsEntry>>;
    groupBotSettingsGet: (
      input: { groupId: string; botId: string },
    ) => Promise<import('../shared/groupBotSettings').GroupBotSettingsView>;
    groupBotSettingsSet: (
      input: { groupId: string; botId: string; patch: import('../shared/groupBotSettings').GroupBotSettingsPatch },
    ) => Promise<import('../shared/groupBotSettings').GroupBotSettingsView>;
    groupBotSettingsResumeGuests: (
      input: { groupId: string; botId: string },
    ) => Promise<import('../shared/groupBotSettings').GroupBotSettingsView>;
    listBotGroups: () => Promise<import('../shared/botGroupChat').BotGroupListResult>;
    getBotGroup: (
      groupId: string,
      options?: import('../shared/botGroupChat').BotGroupGetOptions,
    ) => Promise<import('../shared/botGroupChat').BotGroupGetResult>;
    createBotGroup: (
      input: import('../shared/botGroupChat').BotGroupCreateInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupCreateResult>;
    updateBotGroup: (
      input: import('../shared/botGroupChat').BotGroupUpdateInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    setBotGroupMembers: (
      input: import('../shared/botGroupChat').BotGroupSetMembersInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    deleteBotGroup: (groupId: string) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    sendBotGroupMessage: (
      input: import('../shared/botGroupChat').BotGroupSendInput,
      execution?: import('../shared/botGroupOutboxStorage').BotGroupOutboxExecution,
    ) => Promise<import('../shared/botGroupChat').BotGroupSendResult>;
    chatDisplayCache: (request: import('../shared/chatDisplayCache').ChatDisplayCacheRequest) => Promise<unknown>;
    botGroupOutbox: (input: import('../shared/botGroupOutboxStorage').BotGroupOutboxStorageRequest) => Promise<import('../shared/botGroupOutboxStorage').BotGroupOutboxStoredEntry[]>;
    botGroupOutboxCommand: (input: import('../shared/botGroupOutboxStorage').BotGroupOutboxCommandRequest) => Promise<import('../shared/botGroupOutboxStorage').BotGroupOutboxCommandResult>;
    onBotGroupOutboxChanged: (callback: (event: import('../shared/botGroupOutboxStorage').BotGroupOutboxChanged) => void) => (() => void);
    botReadState: (input: import('../shared/botReadStateStorage').BotReadStateRequest) => Promise<import('../shared/botReadStateStorage').BotReadStateResult>;
    onBotReadStateChanged: (callback: (event: import('../shared/botReadStateStorage').BotReadStateChanged) => void) => (() => void);
    continueBotGroupRound: (groupId: string) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    stopBotGroupRound: (groupId: string, scope?: 'all') => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    startBotGroupPlan: (
      input: import('../shared/botGroupChat').BotGroupPlanActionInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    dismissBotGroupPlan: (
      input: import('../shared/botGroupChat').BotGroupPlanActionInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    continueBotGroupPlan: (
      input: import('../shared/botGroupChat').BotGroupPlanActionInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    retryBotGroupPlan: (
      input: import('../shared/botGroupChat').BotGroupPlanActionInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    editBotGroupPlanStep: (
      input: import('../shared/botGroupChat').BotGroupPlanEditInput,
    ) => Promise<import('../shared/botGroupChat').BotGroupMutationResult>;
    onBotGroupChanged: (
      cb: (
        payload: import('../shared/botGroupChat').BotGroupChangedPayload,
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    getCompanionCloudState: () => Promise<import('../shared/companionCloud').CompanionCloudSnapshot>;
    takeOverCompanion: (botId: string, options?: import('../shared/companionCloud').CompanionTakeOverOptions) => Promise<import('../shared/companionCloud').CompanionCloudActionResult>;
    deleteCompanion: (botId: string, options?: import('../shared/companionCloud').CompanionDeleteOptions) => Promise<import('../shared/companionCloud').CompanionCloudActionResult>;
    repairCompanionProfile: (botId: string, request: import('../shared/companionCloud').CompanionProfileRepairRequest) => Promise<import('../shared/companionCloud').CompanionProfileRepairResult>;
    switchCompanionHome: (botId: string, targetDeviceId: string, options?: import('../shared/companionCloud').CompanionSwitchOptions) => Promise<import('../shared/companionCloud').CompanionCloudActionResult>;
    getCompanionTranscript: (botId: string, before?: string) => Promise<import('../shared/companionCloud').CompanionTranscriptPage>;
    getCompanionHomeChoices: (botId: string) => Promise<import('../shared/companionCloud').CompanionHomeChoices>;
    getCompanionProfileSnapshot?: (
      botId: string,
    ) => Promise<import('../shared/companionCloud').CompanionProfileConfigResult>;
    setCompanionCloudSync: (
      botId: string,
      enabled: boolean,
      options?: import('../shared/companionCloud').CompanionCloudSyncOptions,
    ) => Promise<import('../shared/companionCloud').CompanionCloudActionResult>;
    listCindyCopies: () => Promise<import('../shared/companionCloud').CompanionCindyCopy[]>;
    getCompanionAttachment: (botId: string, mediaId: string) => Promise<import('../shared/botGroupChat').BotGroupAttachment>;
    dismissCompanionArrivalNotices: (botId: string) => Promise<void>;
    resolveCompanionAvatar: (request: { avatar: string; deviceId?: string | null; fetch?: boolean }) => Promise<string | null>;
    onCompanionCloudChanged: (
      cb: (
        payload: import('../shared/companionCloud').CompanionCloudSnapshot | null,
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    onBotProfileChanged: (
      cb: (payload: { botId: string; change: 'created' | 'updated' }) => void,
    ) => () => void;
    onBotWorkbenchChanged: (cb: (payload: { botId: string }) => void) => () => void;
    runBotLifecycleAction: (
      request: import('../shared/botLifecycle').BotLifecycleActionRequest,
    ) => Promise<import('../shared/botLifecycle').BotLifecycleActionResult>;
    onBotLifecycleChanged: (
      cb: (
        payload: {
          botId: string;
          action: import('../shared/botLifecycle').BotLifecycleAction;
        },
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => void,
    ) => () => void;
    getWorkflowProgress: (
      sessionId: string,
      taskId: string,
    ) => Promise<import('../shared/workflow-progress').WorkflowProgress | null>;
    readBackgroundTaskOutputTail: (
      sessionId: string,
      taskId: string,
    ) => Promise<import('../shared/backgroundTaskOutput').BackgroundTaskOutputTailResult>;

    setProviderPresentation: (input: {
      providerId?: string;
      action: 'rename' | 'resetName' | 'remove' | 'restore' | 'appearance';
      icon?: import('@cindy/model-providers/branding').ConnectionArtwork | null;
      name?: string;
      dataOwnerId: string | null;
      ownerGeneration: number;
    }) => Promise<void>;
    listProviders: () => Promise<{
      dataOwnerId: string | null;
      ownerGeneration: number;
      providers: import('@cindy/model-providers').ProviderView[];
      byokReadUnavailable?: boolean;
      providerOrder: string[];
      disabledProviders?: Record<string, boolean>;
      hiddenProviders?: Record<string, boolean>;
    }>;
    refreshBuiltinProviderModels: (
      providerId: import('../shared/providerModelRefresh').BuiltinRefreshableProviderId,
    ) => Promise<import('../shared/providerModelRefresh').ProviderModelRefreshResult>;
    requestProviderModelsAutoRefresh: (
      trigger: import('../shared/providerModelRefresh').ProviderModelAutoRefreshRendererTrigger,
    ) => Promise<import('../shared/providerModelRefresh').ProviderModelAutoRefreshResult>;

    createCustomProvider: (
      config: import('@cindy/model-providers').CustomProviderConfig,
      keys: Partial<Record<'claude-code' | 'codex' | 'pi', string>>,
      options?: CustomProviderUpdateOptions,
    ) => Promise<CustomProviderUpdateResult>;
    updateCustomProvider: (
      config: import('@cindy/model-providers').CustomProviderConfig,
      keys: Partial<Record<'claude-code' | 'codex' | 'pi', string>>,
      options?: CustomProviderUpdateOptions,
    ) => Promise<CustomProviderUpdateResult>;
    disconnectCustomProvider: (
      providerId: string,
      ownerScope?: { dataOwnerId: string | null; ownerGeneration: number },
      options?: CustomProviderUpdateOptions,
    ) => Promise<CustomProviderUpdateResult>;
    deleteCustomProvider: (
      providerId: string,
      ownerScope?: { dataOwnerId: string | null; ownerGeneration: number },
      options?: CustomProviderUpdateOptions,
    ) => Promise<CustomProviderUpdateResult>;
    localModelStatus: () => Promise<import('../shared/localModelRuntime').LocalRuntimeStatus>;
    llamaCppEnsure: () => Promise<void>;
    llamaCppStatus: () => Promise<import('../shared/llamaCpp').LlamaCppSnapshot>;
    llamaCppInstall: () => Promise<void>;
    llamaCppFiles: (repo: string) => Promise<import('../shared/llamaCpp').LlamaCppFile[]>;
    llamaCppDownload: (input: import('../shared/llamaCpp').LlamaCppDownloadInput) => Promise<void>;
    llamaCppStart: () => Promise<void>;
    llamaCppStop: () => Promise<void>;
    llamaCppCancel: (action?: 'cancel' | 'pause' | 'resume') => Promise<void>;
    localModelStart: () => Promise<import('../shared/localModelRuntime').LocalRuntimeStatus>;
    localModelList: () => Promise<{
      status: import('../shared/localModelRuntime').LocalRuntimeStatus;
      models: import('../shared/localModelRuntime').LocalInstalledModel[];
      recommended: import('../shared/localModelRuntime').RecommendedLocalModel | null;
      catalog: import('../shared/localModelRuntime').CuratedOllamaModel[];
      featured: import('../shared/localModelRuntime').CuratedOllamaModel[];
      memoryGb: number;
      recommendReason: import('../shared/localModelRuntime').LocalRecommendReason;
      appleSilicon: boolean;
      pull: import('../shared/localModelRuntime').LocalModelPullProgress | null;
      pulls: import('../shared/localModelRuntime').LocalModelPullProgress[];
      pausedPull: import('../shared/localModelRuntime').LocalModelPullProgress | null;
      detectedLocalPresetIds: string[];
      catalogDirty?: boolean;
    }>;
    localModelPull: (name: string) => Promise<{ ok: true; stopped?: 'pause' | 'cancel' }>;
    localModelAbort: (reason: 'pause' | 'cancel', name: string) => Promise<{ ok: true }>;
    localModelEnsure: () => Promise<{ ok: true; created: boolean }>;
    localModelDelete: (name: string) => Promise<{ ok: true; created: boolean }>;
    localModelDiscardPaused: (name: string) => Promise<{ ok: true }>;
    localModelInstall: (input: { consent: true }) => Promise<{
      ok: true;
      status?: import('../shared/localModelRuntime').LocalRuntimeStatus;
      created?: boolean;
      stopped?: 'cancel';
    }>;
    localModelInstallAbort: () => Promise<{ ok: true }>;
    onLocalModelStatus: (
      callback: (status: import('../shared/localModelRuntime').LocalRuntimeStatus) => void,
    ) => () => void;
    onLocalModelPullProgress: (
      callback: (progress: import('../shared/localModelRuntime').LocalModelPullProgress) => void,
    ) => () => void;
    onLocalModelInstallProgress: (
      callback: (
        progress: import('../shared/localModelRuntime').LocalRuntimeInstallProgress,
      ) => void,
    ) => () => void;
    listProviderPresets: () => Promise<{
      presets: import('@cindy/model-providers').ProviderPreset[];
      modelRegistry?: import('@cindy/model-providers').ModelRegistry;
    }>;
    testProviderConnection: (
      input: import('../shared/providerConnectionTest').ProviderConnectionTestRequest,
    ) => Promise<import('../shared/providerConnectionTest').ProviderConnectionTestResult>;
    onQianfanQuotaChanged?: (callback: () => void) => () => void;
    setQianfanQuotaConnection?: (input: { providerId: string; action: 'connect' | 'disconnect' }) =>
      Promise<import('../shared/providerAccountUsage').ProviderAccountUsageResult>;
    onBailianQuotaChanged?: (callback: (event?: { providerId?: string }) => void) => () => void;
    setBailianQuotaConnection: (input: { providerId: string; action: 'connect' | 'confirm' | 'disconnect'; confirmationId?: string }) =>
      Promise<import('../shared/providerAccountUsage').ProviderAccountUsageResult>;
    fetchProviderAccountUsage: (input: {
      providerId: string;
      forceRefresh?: boolean;
    }) => Promise<
      import('../shared/providerAccountUsage').ProviderAccountUsageResult
    >;
    detectProvider?: (input: ({ requestId: string; cancel: true } | {
      requestId: string; agent: 'claude-code' | 'codex' | 'pi'; baseUrl: string;
      authMethod: 'apiKey' | 'none'; apiKey?: string | null; headers?: Record<string, string>;
      wireProtocol?: import('@cindy/model-providers').ProviderWireProtocol;
    })) => Promise<import('../shared/providerDetection').DeploymentDetectionResult>;
    fetchProviderModels: (input: {
      allowEmpty?: boolean;
      redirect?: 'error';
      agent: 'claude-code' | 'codex' | 'pi';
      baseUrl: string;
      authMethod: 'apiKey' | 'oauth' | 'none';
      wireProtocol?: import('@cindy/model-providers').ProviderWireProtocol;
      modelsUrl?: string | null;
      apiKey?: string | null;
      headers?: Record<string, string>;
      refreshBatch?: string;
      catalogPresetId?: string;
      savedProviderId?: string;
    }) => Promise<{
      ok: boolean;
      models?: import('@cindy/model-providers').DiscoveredModel[];
      glmFlashProbe?: 'unknown' | 'unavailable';
      complete?: boolean;
      listingReceipt?: string;
      code?: import('../shared/providerErrors').ProviderErrorCode;
      status?: number;
      detail?: string;
    }>;
    scanLocalCli: () => Promise<{
      detections: import('../shared/localCliDetect').LocalCliDetection[];
    }>;
    rediscoverModels: (providerId: string) => Promise<{
      ok: boolean;
      failure?: import('@cindy/model-providers').ProviderModelDiscoveryFailureView;
    }>;
    onProvidersChanged: (cb: () => void) => () => void;

    mcpApps: (sessionId: string | null, input: unknown) => Promise<unknown>;
    answerPluginCall: (sessionId: string, request: import('@cindy/maker-shared/rich-answer').RichCallRequest) => Promise<import('@cindy/maker-shared/rich-answer').RichPluginCallResult>;
    redeemComposerAttachmentDrag: (input: { sessionId: string; ticket: string }) => Promise<void>;
    onMcpAppComposerAttachment: (cb: (input: import('../shared/mcpApps').McpAppComposerAttachment) => void) => () => void;
    onPluginUiAction: (callback: (input: unknown) => void) => () => void;
    onPluginUiState: (callback: (input: { epoch: string; updates: import('../shared/pluginUi').PluginUiStateChange[] }) => void) => () => void;
    listCustomMcpServers: (
      context?: import('../shared/customMcp').CustomMcpListContext,
    ) => Promise<import('../shared/customMcp').CustomMcpListResult>;
    createCustomMcpServer: (
      config: import('../shared/customMcp').CustomMcpConfig,
    ) => Promise<{ ok: true }>;
    updateCustomMcpServer: (
      config: import('../shared/customMcp').CustomMcpConfig,
    ) => Promise<{ ok: true }>;
    deleteCustomMcpServer: (mcpId: string) => Promise<{ ok: true }>;
    refreshCustomMcpCodex: () => Promise<{ ok: true }>;
    listMcpDuplicates: () => Promise<import('../shared/customMcp').McpDuplicateReport>;
    chooseMcpDuplicate: (input: { id: string; choice: import('../shared/customMcp').McpDuplicateChoice | null }) => Promise<{ ok: true }>;
    onMcpChanged: (cb: () => void) => () => void;
    providerOAuthLogin: (
      providerId: string,
      options?: { ownerId?: string; method?: 'browser' | 'device' | 'local' },
    ) => Promise<{ ok: boolean; reason?: string }>;
    providerOAuthLogout: (
      providerId: string,
      ownerScope?: { dataOwnerId: string | null; ownerGeneration: number },
      options?: CustomProviderUpdateOptions,
    ) => Promise<CustomProviderUpdateResult>;
    providerOAuthCancel: (
      providerId: string,
      options?: { releaseOwner?: boolean; ownerId?: string },
    ) => Promise<{ ok: true }>;
    importProviderFile: () => Promise<string | string[] | null>;
    scanLocalProviderImports: () => Promise<import('../shared/localProviderImport').LocalProviderImportScan>;
    editLocalProviderImport: (id: string, input: import('../shared/localProviderImport').LocalProviderImportEdit) => Promise<import('../shared/localProviderImport').LocalProviderImportItem>;
    previewProviderImport: (
      importId: string,
      targetProviderId?: string,
    ) => Promise<import('../shared/providerImport').ProviderImportPreview>;
    confirmProviderImport: (
      importId: string,
      targetProviderId?: string,
      interrupt?: true,
    ) => Promise<import('../shared/providerImport').ProviderImportConfirmResult>;
    cancelProviderImport: (importId: string) => Promise<{ ok: true }>;
    onProviderOAuthProgress: (
      cb: (
        progress:
          | {
              providerId: string;
              phase: 'device-code';
              verificationUrl: string;
              userCode: string;
              expiresAt: number;
            }
          | {
              providerId: string;
              ownerId: string;
              phase: 'browser-url';
              url: string | null;
            },
      ) => void,
    ) => () => void;
    onProviderUpstreamError: (
      cb: (event: {
        agent: 'claude-code' | 'codex' | 'pi';
        providerId: string;
        providerName?: string;
        sessionId?: string;
        code: import('../shared/providerErrors').ProviderErrorCode;
        retryable: boolean;
        status: number;
        detail?: string;
        errorType?: string;
        reqId?: number;
      }) => void,
    ) => () => void;
    onAutoPermissionFallback: (
      cb: (event: {
        sessionId: string;
        from: 'auto';
        to: 'ask';
        reason: 'classifier_unavailable';
        status: number;
      }) => void,
    ) => () => void;
    getSessionBackgroundActivity: (sessionId: string) => Promise<{ active: boolean }>;
    listSessionBackgroundActivity: () => Promise<{ sessionIds: string[] }>;
    stopSessionBackgroundTasks: (sessionId: string) => Promise<{ ok: true }>;
    onSessionBackgroundActivityChanged: (
      cb: (payload: { sessionId: string; active: boolean }) => void,
    ) => () => void;
    listSessionBackgroundWork: () => Promise<{ sessionIds: string[] }>;
    onSessionBackgroundWorkChanged: (
      cb: (payload: { sessionId: string; active: boolean }) => void,
    ) => () => void;
    stopAgentTask: (sessionId: string, taskId: string) => Promise<{ ok: true }>;
    controlPiSubagent: (input: {
      sessionId: string;
      taskId: string;
      action: 'stop' | 'steer' | 'follow_up' | 'resume';
      message?: string;
      childId?: string;
    }) => Promise<{ ok: boolean; controlled: number }>;
    listSessionBackgroundTasks: (sessionId: string) => Promise<{
      tasks: Array<{
        taskId: string;
        taskType?: string;
        toolUseId?: string;
        title?: string;
        provider?: 'pi' | 'claude-code';
        backgroundCommandKind?: 'work' | 'service';
      }>;
      pendingContinuations?: number;
    }>;
    syncModelVisibility: (
      dataOwnerId: string | null,
      ownerGeneration: number,
      map: Record<string, boolean>,
      policy?: import('../shared/modelVisibility').ModelVisibilityPolicy,
    ) => Promise<void>;
    claimLegacyModelVisibilityOwner: () => import('../shared/modelVisibility').ModelVisibilityLegacyOwnerClaim;
    setModelDisable: (
      input:
        | { kind: 'model'; providerId: string; modelIds: string[]; disabled: boolean }
        | { kind: 'provider'; providerId: string; disabled: boolean; remoteDeviceId?: string }
        | { kind: 'provider-hidden'; providerId: string; hidden: boolean; remoteDeviceId?: string }
        | { kind: 'reset'; providerId: string },
    ) => Promise<{ ok: true }>;
    setProviderRemoteAccess: (input: {
      providerId: string;
      enabled: boolean;
    }) => Promise<{ ok: true; enabled: boolean }>;
    setProviderRunLocation: (input: { providerId: string; location: string | null }) => Promise<{ ok: true }>;
    setProviderOrder: (
      dataOwnerId: string | null,
      ownerGeneration: number,
      providerIds: string[],
    ) => Promise<{ ok: true }>;
    getModelPriceOverride: (
      target: import('../shared/modelPriceOverride').ModelPriceOverrideTarget,
    ) => Promise<import('../shared/modelPriceOverride').ModelPriceOverrideView>;
    setModelPriceOverride: (
      target: import('../shared/modelPriceOverride').ModelPriceOverrideTarget,
      desired: import('../shared/modelPriceOverride').ModelPriceOverrideDesiredQuote,
    ) => Promise<import('../shared/modelPriceOverride').ModelPriceOverrideView>;
    resetModelPriceOverride: (
      target: import('../shared/modelPriceOverride').ModelPriceOverrideTarget,
    ) => Promise<import('../shared/modelPriceOverride').ModelPriceOverrideView>;
    getModelImageInputOverride: (
      target: import('../shared/modelImageInputOverride').ModelImageInputTarget,
    ) => Promise<import('../shared/modelImageInputOverride').ModelImageInputView>;
    setModelReasoningOverride: (
      target: import('../shared/modelContextLimit').ModelContextLimitTarget,
      value: import('../shared/modelReasoningOverride').ReasoningOverride | null,
      owner: import('../shared/modelImageInputOverride').ModelImageInputOwner,
    ) => Promise<{ ok: true }>;
    setModelImageInputOverride: (
      target: import('../shared/modelImageInputOverride').ModelImageInputTarget,
      value: boolean | null,
      owner: import('../shared/modelImageInputOverride').ModelImageInputOwner,
    ) => Promise<import('../shared/modelImageInputOverride').ModelImageInputView>;
    getModelContextLimit: (
      target: import('../shared/modelContextLimit').ModelContextLimitTarget,
    ) => Promise<import('../shared/modelContextLimit').ModelContextLimitView>;
    setModelCompaction: (
      target: import('../shared/modelContextLimit').ModelContextLimitTarget,
      pct: number | null,
      owner: import('../shared/modelContextLimit').ModelContextLimitOwner,
    ) => Promise<import('../shared/modelContextLimit').ModelContextLimitView>;
    getSessionContextWindowBounds: (
      sessionId: string,
      route?: import('../shared/sessionContextWindowBounds').SessionContextWindowBoundsRoute,
    ) => Promise<import('../shared/sessionContextWindowBounds').SessionContextWindowBounds | null>;
    setModelContextLimit: (
      target: import('../shared/modelContextLimit').ModelContextLimitTarget,
      limit: number | null,
      owner: import('../shared/modelContextLimit').ModelContextLimitOwner,
    ) => Promise<import('../shared/modelContextLimit').ModelContextLimitView>;
    resetModelContextLimit: (
      target: import('../shared/modelContextLimit').ModelContextLimitTarget,
      owner: import('../shared/modelContextLimit').ModelContextLimitOwner,
    ) => Promise<import('../shared/modelContextLimit').ModelContextLimitView>;

    openSessionInNewWindow: (
      sessionId: string, deviceId?: string | null, messageClientId?: string | null,
    ) => Promise<void>;
    openSessionInNewWindowIfDroppedOutside: (
      sessionId: string,
      deviceId?: string | null,
    ) => Promise<boolean>;
    notifySecondaryWindowRendererReady?: () => void;
    notifySecondaryWindowPresentationReady?: (assignmentId: number) => void;
    onSecondaryWindowAssign?: (
      callback: (assignment: import('../shared/secondaryWindow').SecondaryWindowAssignment) => void,
    ) => () => void;
    claimSecondaryWindowRightSidebar?: (
      sessionId: string,
    ) => Promise<import('../shared/secondaryWindow').SecondaryWindowRightSidebarClaimResult>;
    handoffSecondaryWindowRightSidebar?: (
      payload: import('../shared/secondaryWindow').SecondaryWindowRightSidebarHandoffPayload,
    ) => Promise<boolean>;
    onSecondaryWindowYieldRightSidebar?: (
      callback: (
        payload: import('../shared/secondaryWindow').SecondaryWindowYieldRightSidebarPayload,
      ) => void,
    ) => () => void;
    onSecondaryWindowRightSidebarHandoff?: (
      callback: (
        payload: import('../shared/secondaryWindow').SecondaryWindowRightSidebarHandoffPayload,
      ) => void,
    ) => () => void;
    beginSessionDragPreview: (
      label: string,
      sessionId: string,
      deviceId: string | null | undefined,
      palette: import('../shared/sessionDragPreview').SessionDragPreviewPalette,
    ) => Promise<void>;
    endSessionDragPreview: (dragEndAtMs?: number) => void;

    listDesktopCommands: (ctx?: { deviceId?: string }) => Promise<{
      success: boolean;
      error?: string;
      commands?: Array<{ kind: 'desktop'; name: string; description: string }>;
    }>;

    executeDesktopCommand: (
      name: string,
      ctx: {
        sessionId?: string;
        workingDir?: string;
        args?: string;
        deviceId?: string;
      } & import('../shared/cindyMakeDoctor').MakeDoctorCommandContext,
    ) => Promise<{
      success: boolean;
      error?: string;
      doctorReport?: import('../shared/cindyMakeDoctor').MakeDoctorReport;
    }>;

    captureReviewAction: (sourceId: string, dataOwnerId: string, generation: number) => string;
    startReview: (input: {
      reviewActionId?: string;
      sourceSessionId: string;
      focus?: string;
      attachments?: import('./lib/fileTypes').SerializedAttachedFile[];
    }) => Promise<{ ok: true; runId: string; reviewerSessionId: string }>;
    listAgentCommands: (
      agentKind: 'claude-code' | 'codex' | 'pi',
      params?: { sessionId?: string; allowManagedPiPackagePreview?: boolean },
    ) => Promise<{
      success: boolean;
      error?: string;
      commands?: Array<{ kind: 'agent-builtin'; name: string; description: string }>;
      runtimeStatus?: import('../shared/piPackages').PiPackageCommandRuntimeStatus;
    }>;

    listAgentSkills: (
      agentKind: 'claude-code' | 'codex' | 'pi' | 'acp',
      params: {
        workingDir?: string;
        remoteHostId?: string;
        forceReload?: boolean;
        sessionId?: string;
      },
    ) => Promise<{
      success: boolean;
      error?: string;
      skills?: Array<{
        kind: 'agent-skill';
        name: string;
        description?: string;
        builtIn?: boolean;
        cindyOfficial?: boolean;
        source: 'user' | 'skill';
        path?: string;
        scope?: string;
        enabled?: boolean;
        runtimeStatus?: 'discovered' | 'approved' | 'loaded' | 'failed' | 'unknown';
        runtimeCommandName?: string;
      }>;
    }>;

    listPiPackages: () => Promise<import('../shared/piPackages').PiPackageListResult>;

    mutatePiPackage: (
      request: import('../shared/piPackages').PiPackageMutationRequest,
    ) => Promise<import('../shared/piPackages').PiPackageMutationResult>;

    onPiPackagesChanged: (handler: () => void) => () => void;

    onDesktopCommandTriggered: (
      handler: (payload: {
        command: string;
        ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp;
        doctorReport?: import('../shared/cindyMakeDoctor').MakeDoctorReport;
        sessionId?: string;
        workingDir?: string;
        args?: string;
        result?: {
          cmdLine: string;
          cwd: string;
          exitCode: number;
          stdout: string;
          stderr: string;
          elapsedMs: number;
          timedOut: boolean;
          spawnError?: string;
        };
        error?: string;
        goalAction?: 'set' | 'cleared' | 'open-dialog';
      }) => void,
    ) => () => void;

    setGoal: (input: {
      sessionId: string;
      objective: string;
      limits?: {
        maxTurns: number | null;
        budgetTokens: number | null;
        noProgressLimit: number | null;
      };
    }) => Promise<{ ok: boolean }>;
    clearGoal: (sessionId: string) => Promise<{ ok: boolean }>;
    pauseGoal: (sessionId: string) => Promise<{ ok: boolean }>;
    resumeGoal: (sessionId: string) => Promise<{ ok: boolean }>;
    updateGoal: (
      sessionId: string,
      patch: {
        objective?: string;
        maxTurns?: number | null;
        budgetTokens?: number | null;
        noProgressLimit?: number | null;
      },
    ) => Promise<{ ok: boolean }>;
    getGoalStatus: (sessionId: string) => Promise<GoalStatusPayload | null>;
    onGoalStatusChanged: (
      handler: (payload: { sessionId: string; goal: GoalStatusPayload | null }) => void,
    ) => () => void;

    scanAtResources: (
      agentKind: 'claude-code' | 'codex' | 'pi',
      params: { workingDir: string; cap?: number; query?: string },
      requestSource?: string,
    ) => Promise<{
      success: boolean;
      error?: string;
      items?: Array<
        | { type: 'file'; name: string; relPath: string; description?: string }
        | { type: 'dir'; name: string; relPath: string; description?: string }
        | { type: 'agent'; name: string; relPath: string; description?: string }
      >;
      truncated?: boolean;
    }>;
    listAtContext: (params: {
      sessionId?: string;
      workingDir?: string;
      query?: string;
      limit?: number;
    }) => Promise<{
      success: true;
      browserTabs: Array<{ tabId: string; title: string; url: string }>;
      desktopWindows: Array<{
        windowId: number;
        pid: number;
        appName: string;
        title: string;
      }>;
      unavailable: Array<'browser-tabs' | 'desktop-windows'>;
    }>;

    resolveWorkspaceKind: (workingDir: string) => Promise<'project' | 'dialogue'>;

    createSession: (opts: {
      id?: string;
      agentKind: 'claude-code' | 'codex' | 'pi';
      workingDir: string;
      model: string;
      title?: string;
      parentSessionId?: string;
      orcaRole?: import('@/lib/ccAgent.types').OrcaRole | null;
      effort?: string;
      fastMode?: boolean | 'ultrafast';
      permissionMode?: string;
      planMode?: boolean;
      systemPrompt?: string;
      userPrompt?: string;
      makerMemoryEnabled?: boolean;
      extraDirs?: string[];
      writableDirs?: string[];
      displayReasoning?: 'off' | 'summarized' | 'full';
      remoteHostId?: string;
      vendorOptions?: Record<string, unknown>;
    }) => Promise<{
      sessionId: string;
      agentKind: string;
      workDir: string;
      capabilities: unknown;
      usedProjectContext?: boolean;
    }>;

    markOrcaRole: (
      sessionId: string,
      role: import('@/lib/ccAgent.types').OrcaRole,
    ) => Promise<void>;

    enableOrca: (
      leadSessionId: string,
      opts: {
        modelGroup?: string;
        routeTaskEffort?: string | null;
        workerAgent: 'claude-code' | 'codex' | 'pi' | 'acp';
        delegateTask?: string;
        role?: string;
        label?: string;
        model?: string;
        effort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent';
        fast?: boolean | 'ultrafast';
        providerId?: string | null;
        workerPermissionMode?: 'auto' | 'bypassPermissions';
        deferDelegateTask?: boolean;
        executionDeviceId?: string;
        workingDir?: string;
        remoteHostId?: string;
        worktree?: import('../shared/orca-worker-project').WorkerWorktreeRequest;
        projectPath?: string;
        workerDialogue?: true;
        agentDeviceId?: string | null;
        botId?: string;
        leadBotId?: string;
        sourceSessionId?: string;
        carrySourceContext?: boolean;
      },
    ) => Promise<{
      teamId: string;
      workerSessionId: string;
      workerId: string;
      dispatched: boolean;
      workerPermissionMode: 'auto' | 'bypassPermissions';
      firstWorkerPermissionMode?: 'auto' | 'bypassPermissions';
      firstWorkerPermissionModeUpgraded?: true;
      firstWorkerPermissionModeReason?: 'remote-worker-requires-full-access';
      uiAssignmentSnapshotBeforeMs: number;
    }>;

    dispatchOrcaUiAssignment: (
      leadSessionId: string,
      workerSessionId: string,
      initialTask: string,
      snapshotBeforeMs: number,
      waitForLeadHistory: boolean,
    ) => Promise<unknown>;

    disableOrca: (leadSessionId: string) => Promise<{ ok: true }>;

    send: (
      sessionId: string,
      message:
        string | { type: 'user'; content: string | Array<{ type: string; [k: string]: unknown }> },
      createOpts?: {
        agentKind: 'claude-code' | 'codex' | 'pi';
        workingDir: string;
        model: string;
        orcaRole?: import('@/lib/ccAgent.types').OrcaRole | null;
        effort?: string;
        fastMode?: boolean | 'ultrafast';
        permissionMode?: string;
        planMode?: boolean;
        userPrompt?: string;
        makerMemoryEnabled?: boolean;
        extraDirs?: string[];
        writableDirs?: string[];
        displayReasoning?: 'off' | 'summarized' | 'full';
        vendorOptions?: Record<string, unknown>;
        resumeSessionId?: string;
      },
      sendOpts?: {
        messageUuid?: string;
        userName?: string;
        throwOnStartFailure?: boolean;
        ackInterruptedTurnOnDispatch?: boolean;
      },
    ) => Promise<{ accepted: true } | { accepted: false; reason?: string }>;

    steer: (
      sessionId: string,
      message:
        string | { type: 'user'; content: string | Array<{ type: string; [k: string]: unknown }> },
      sendOpts?: {
        messageUuid?: string;
        userName?: string;
      },
    ) => Promise<void>;

    getContextUsage: (
      sessionId: string,
      createOpts?: {
        agentKind: 'claude-code' | 'codex' | 'pi';
        workingDir: string;
        model: string;
        orcaRole?: import('@/lib/ccAgent.types').OrcaRole | null;
        effort?: string;
        fastMode?: boolean | 'ultrafast';
        permissionMode?: string;
        planMode?: boolean;
        userPrompt?: string;
        makerMemoryEnabled?: boolean;
        extraDirs?: string[];
        writableDirs?: string[];
        displayReasoning?: 'off' | 'summarized' | 'full';
        vendorOptions?: Record<string, unknown>;
        remoteHostId?: string;
        resumeSessionId?: string;
      },
    ) => Promise<import('@cindy/maker-core').ContextUsageData>;

    getContextBreakdown: (
      sessionId: string,
      opts?: { reportedContextTokens?: number; reportedContextWindow?: number },
    ) => Promise<import('../shared/contextBreakdown').ContextBreakdownResult | null>;

    getSessionTurnActive: (sessionId: string) => Promise<{ inTurn: boolean }>;

    abortSession: (sessionId: string) => Promise<void>;
    closeSession: (sessionId: string, opts?: { preserveWorkspace?: boolean; onlyIfIdle?: boolean }) => Promise<void>;
    deleteMessage: (
      sessionId: string,
      clientId: string,
    ) => Promise<{ sessionId: string; clientId: string; clientIds: string[] }>;
    listActive: () => Promise<
      Array<{
        sessionId: string;
        agentKind: 'claude-code' | 'codex' | 'pi' | 'acp';
        workDir: string;
        capabilities: unknown;
        isTurnRunning: boolean;
      }>
    >;
    onInputProjection: (
      cb: (payload: import('../shared/agentInputQueue').AgentInputProjection) => void,
    ) => () => void;
    input: {
      getProjection: (
        sessionId: string,
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      enqueue: (
        sessionId: string,
        item: import('../shared/agentInputQueue').AgentInputQueuedMessage,
        opts?: { sendAtMs?: number; expectedClearBoundaryMs?: number | null; explicitDualAiChannel?: boolean },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      compact: (
        sessionId: string,
        createOpts: import('../shared/agentInputQueue').AgentInputCreateOpts,
        opts?: { userName?: string; expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      steer: (
        sessionId: string,
        item: import('../shared/agentInputQueue').AgentInputQueuedMessage,
        opts?: {
          removeFromQueue?: boolean;
          touchUserSend?: boolean;
          expectedClearBoundaryMs?: number | null;
          explicitDualAiChannel?: boolean;
        },
      ) => Promise<boolean>;
      stop: (
        sessionId: string,
        opts?: {
          keepQueue?: boolean;
          pauseQueue?: boolean;
          expectedClearBoundaryMs?: number | null;
        },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      resume: (
        sessionId: string,
        opts?: { expectedClearBoundaryMs?: number | null; resumeExecution?: boolean },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      retryImageDelivery: (sessionId: string, imageId: string) => Promise<void>;
      retryLastError: (
        sessionId: string,
        opts?: { expectedClearBoundaryMs?: number | null; expectedQueueHeadClientId?: string; expectedSwitchRevision?: number; ownerConfirmed?: boolean; confirmedRecoveryClientId?: string; expectedTailRecoveryId?: string },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      clearError: (
        sessionId: string,
        opts?: { expectedClearBoundaryMs?: number | null; expectedTailRecoveryId?: string },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      cancelUsageLimitWait: (
        sessionId: string,
        opts?: { expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      persistTurnErrorDeferred: (
        sessionId: string,
        errData: Record<string, unknown> | null,
        agentMeta?: import('@/lib/ccAgent.types').AgentMeta | null,
      ) => Promise<string | undefined>;
      remove: (
        sessionId: string,
        clientId: string | null,
        opts?: { expectedClearBoundaryMs?: number | null; unsentInput?: import('@cindy/device-link').UnsentInputMutation },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      updateText: (
        sessionId: string,
        clientId: string,
        newText: string,
        sessionRefs?: import('../shared/agentInputQueue').AgentInputSessionRef[],
        trustedContexts?: import('../shared/agentInputQueue').AgentInputSessionReferenceContext[],
        opts?: { expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      updateContent: (
        sessionId: string,
        clientId: string,
        item: import('../shared/agentInputQueue').AgentInputQueuedMessage,
        opts?: { expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      move: (
        sessionId: string,
        clientId: string,
        targetIndex: number,
        opts?: { expectedClearBoundaryMs?: number | null },
        windowOwner?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      setExpanded: (
        sessionId: string,
        expanded: boolean,
        opts?: { expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      setInteractionLock: (
        sessionId: string,
        lockId: string,
        locked: boolean,
        opts?: { expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      setEditLock: (
        sessionId: string,
        clientId: string,
        locked: boolean,
        opts?: { expectedClearBoundaryMs?: number | null },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      merge: (sessionId: string, clientIds: string[], opts?: { expectedClearBoundaryMs?: number | null }, windowOwner?: import('../shared/dataOwnerPush').DataOwnerPushStamp) =>
        Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      setHold: (
        sessionId: string,
        clientId: string | null,
        opts?: { expectedClearBoundaryMs?: number | null; releaseClientId?: string },
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
      clearSession: (
        sessionId: string,
        clearedAt?: string,
      ) => Promise<import('../shared/agentInputQueue').AgentInputProjection>;
    };

    resolveInteraction: (
      requestId: string,
      decision: Record<string, unknown>,
    ) => Promise<{ accepted: boolean }>;

    assistPluginOauth: (
      request: import('../shared/pluginOauth').LocalPluginOauthRequest,
    ) => Promise<{ accepted: boolean }>;
    submitRemotePluginSecret: (
      request: import('../shared/pluginOauth').LocalPluginSecretRequest,
    ) => Promise<{ accepted: boolean }>;
    submitRemotePluginConnection: (
      request: import('../shared/pluginOauth').LocalPluginConnectionRequest,
    ) => Promise<{ accepted: boolean }>;
    pluginOauthDeviceCode: (
      request: import('../shared/pluginOauthDeviceCode').PluginOauthDeviceCodeRequest,
    ) => Promise<import('../shared/pluginOauthDeviceCode').PluginOauthDeviceCodeView | null>;

    submitInputHandoff: (requestId: string, submission: unknown) => Promise<{ accepted: boolean }>;
    submitRemoteInputHandoff: (
      request: import('../shared/pluginOauth').LocalInputHandoffRequest,
    ) => Promise<{ accepted: boolean }>;
    getInputHandoffPicture: (
      requestId: string,
      revision: number,
    ) => Promise<import('@cindy/device-link').InputHandoffPicture | null>;
    raiseInputHandoff: (requestId: string) => Promise<boolean>;
    openRemoteInputHandoffPicture: (
      request: import('../shared/pluginOauth').LocalInputHandoffPictureRequest,
    ) => Promise<{ token: string; picture: import('@cindy/device-link').InputHandoffPicture }>;
    answerRemoteInputHandoffPicture: (token: string, submission: unknown) => Promise<{ accepted: boolean }>;

    submitPluginSetupInline: (request: {
      requestId: string;
      actionId: string;
      expectedRevision: number;
      value: string;
    }) => Promise<void>;

    getPendingInteractions: (sessionId: string) => Promise<
      Array<{
        request: { kind: string; requestId: string; [k: string]: unknown };
        persistId?: string;
      }>
    >;

    setModel: (
      sessionId: string,
      model: string,
      providerId?: string | null,
      expectedAgentSwitchRevision?: number,
      selection?: { effort: string | null; fastMode: boolean | 'ultrafast'; thinking?: boolean; taskChoice?: true },
    ) => Promise<{ deferred: boolean; superseded?: boolean } | undefined>;
    switchSessionAgent: (
      sessionId: string,
      targetAgentKind: 'claude-code' | 'codex' | 'pi' | 'acp',
      model: string,
      providerId?: string | null,
      effort?: string,
      fastMode?: boolean | 'ultrafast',
      options?: { agentDeviceId?: string | null; confirmedContextWindow?: number },
      thinking?: boolean,
    ) => Promise<{
      switched: boolean;
      agentKind: 'claude-code' | 'codex' | 'pi' | 'acp';
      model: string;
      engineReady: boolean;
      deferred?: boolean;
      sameEngineRevision?: number;
      pendingSwitchRevision?: number;
      sameEngineSuperseded?: boolean;
    }>;
    getSessionAgentSwitchIntent: (sessionId: string) => Promise<{
      targetAgentKind: 'claude-code' | 'codex' | 'pi';
      model: string;
      providerId: string | null;
      effort?: string;
      fastMode?: boolean | 'ultrafast';
    } | null>;
    setEffort: (sessionId: string, effort: string, options?: { taskChoice?: true }) => Promise<void>;
    prewarmSession?: (sessionId: string, createOpts: unknown) => Promise<{ accepted: boolean; piRuntimePrepared?: true }>;
    discardProvisionalSession?: (sessionId: string) => Promise<{ discarded: boolean; remaining?: boolean }>;
    commitProvisionalSession?: (sessionId: string) => Promise<{ committed: boolean }>;
    setPermissionMode: (sessionId: string, mode: string) => Promise<void>;
    getPluginWriteAccessRecovery: (sessionId: string) => Promise<{available: boolean}>;
    retryPluginWriteAccess: (sessionId: string) => Promise<{granted: boolean; mode?: 'acceptEdits' | 'auto'}>;
    setFastMode: (sessionId: string, enabled: boolean | 'ultrafast') => Promise<void>;
    setThinkingEnabled: (sessionId: string, enabled: boolean) => Promise<void>;
    setPlanMode: (sessionId: string, enabled: boolean) => Promise<void>;
    setContextWindowBudget: (sessionId: string, budget: number | null) => Promise<void>;
    exportSessionHtml: (sessionId: string) => Promise<string | null>;
    compactSession: (
      sessionId: string,
      instructions?: string,
    ) => Promise<{ tokensBefore?: number; estimatedTokensAfter?: number; noop?: boolean } | null>;
    getSessionTree: (sessionId: string) => Promise<MakerSessionTreeSnapshot | null>;
    navigateSessionTree: (
      sessionId: string,
      entryId: string,
      options?: { summarize?: boolean; customInstructions?: string },
    ) => Promise<{
      tree: MakerSessionTreeSnapshot;
      draftText?: string;
      cancelled?: boolean;
    } | null>;
    setExtraDirs: (sessionId: string, dirs: string[]) => Promise<string[] | undefined>;
    setWritableDirs: (sessionId: string, dirs: string[]) => Promise<string[] | undefined>;

    memoryGet: (agentKind: 'claude-code' | 'codex') => Promise<{
      enabled: boolean;
      source: 'agent-default' | 'host-runtime' | 'user-config';
      stats?: { entryCount?: number; sizeBytes?: number; storagePath?: string };
    }>;
    memorySet: (
      agentKind: 'claude-code' | 'codex',
      enabled: boolean,
    ) => Promise<{
      effective: 'immediate' | 'next-session';
      isCustomized: boolean;
      customizedKeys: string[];
      defaults: { maker: boolean; claudeCode: boolean; codex: boolean };
    }>;
    memoryReset: (agentKind: 'claude-code' | 'codex') => Promise<{
      removedEntries?: number;
      removedBytes?: number;
    }>;

    makerMemorySetEnabled: (enabled: boolean) => Promise<{
      effective: 'next-session';
      isCustomized: boolean;
      customizedKeys: string[];
      defaults: { maker: boolean; claudeCode: boolean; codex: boolean };
      codexRestartDeferred: boolean;
    }>;

    makerMemoryReset: () => Promise<{ removedCount: number }>;

    memoryEntries: {
      scopes: (
        task?: import('../shared/makerMemoryEntries').MakerMemoryTaskLocation,
      ) => Promise<import('../shared/makerMemoryEntries').MakerMemoryScopesResult>;
      list: (
        scopeKey: string,
        query?: string,
      ) => Promise<import('../shared/botMemory').BotMemorySummary[]>;
      read: (
        scopeKey: string,
        filename: string,
      ) => Promise<import('../shared/botMemory').BotMemoryDetail>;
      update: (
        body: import('../shared/makerMemoryEntries').MakerMemoryEntryUpdateInput,
      ) => Promise<import('../shared/botMemory').BotMemoryDetail>;
      delete: (body: import('../shared/makerMemoryEntries').MakerMemoryEntryDeleteInput) => Promise<void>;
    };

    memoryGetSettings: () => Promise<{
      maker: boolean;
      claudeCode: boolean;
      codex: boolean;
      legacyMigrationPending?: boolean;
    }>;
    memoryGetSettingsState: () => Promise<{
      legacyMigrationPending?: boolean;
      maker: boolean;
      claudeCode: boolean;
      codex: boolean;
      isCustomized: boolean;
      customizedKeys: string[];
      defaults: { maker: boolean; claudeCode: boolean; codex: boolean };
    }>;
    memoryPreserveLegacyMakerDisabled: (legacyRendererValue: boolean | null, expectedOwnerId?: string) => Promise<{
      maker: boolean;
      claudeCode: boolean;
      codex: boolean;
    }>;
    memoryResetSettings: () => Promise<{
      maker: boolean;
      claudeCode: boolean;
      codex: boolean;
      isCustomized: boolean;
      customizedKeys: string[];
      defaults: { maker: boolean; claudeCode: boolean; codex: boolean };
      codexRestartDeferred: boolean;
    }>;
    memoryTidyStatus: () => Promise<{
      cadence: 'weekly' | 'biweekly' | 'monthly' | 'off';
      isCustomCadence: boolean;
      running: boolean;
      lastRunAt: number | null;
      lastOutcome: 'idle' | 'updated' | 'skipped' | 'error' | null;
      lastSummary: string;
      lastTouchedBots: string[];
      nextEligibleAt: number | null;
    }>;
    memoryTidySetCadence: (
      cadence: 'weekly' | 'biweekly' | 'monthly' | 'off' | null,
    ) => Promise<{
      cadence: 'weekly' | 'biweekly' | 'monthly' | 'off';
      isCustomCadence: boolean;
      running: boolean;
      lastRunAt: number | null;
      lastOutcome: 'idle' | 'updated' | 'skipped' | 'error' | null;
      lastSummary: string;
      lastTouchedBots: string[];
      nextEligibleAt: number | null;
    }>;
    memoryTidyRun: () => Promise<{
      outcome: 'idle' | 'updated' | 'skipped' | 'error';
      summary: string;
      touchedBots: string[];
    }>;

    imDefaultSettingsGet: (channel?: ImDefaultSettingsChannel) => Promise<ImDefaultSettingsState>;
    imDefaultSettingsSet: (
      patch: ImDefaultSettingsPatch,
      channel?: ImDefaultSettingsChannel,
    ) => Promise<ImDefaultSettingsState>;
    imDefaultSettingsReset: (channel?: ImDefaultSettingsChannel) => Promise<ImDefaultSettingsState>;
    imChatSettingsList: (
      channel: import('../shared/imChatSettings').ImChatSettingsChannel,
      options?: {
        refresh?: boolean;
        summary?: boolean;
      },
    ) => Promise<import('../shared/imChatSettings').ImChatSettingsList>;
    imChatSettingsSet: (
      channel: import('../shared/imChatSettings').ImChatSettingsChannel,
      chatId: string,
      patch: import('../shared/imChatSettings').ImChatSettingsPatch,
      name: string | null,
    ) => Promise<import('../shared/imChatSettings').ImChatSettingsView>;
    imChatSettingsResumeMembers: (
      channel: import('../shared/imChatSettings').ImChatSettingsChannel,
      chatId: string,
      name: string | null,
    ) => Promise<import('../shared/imChatSettings').ImChatSettingsView>;

    subagentModelSettingsGet: () => Promise<SubagentModelSettingsState>;
    subagentModelSettingsSet: (
      patch: SubagentModelSettingsPatch,
    ) => Promise<SubagentModelSettingsWriteResult>;
    subagentModelSettingsReset: () => Promise<SubagentModelSettingsWriteResult>;
    auxiliaryModelSettingsGet: () => Promise<AuxiliaryModelSettingsState>;
    auxiliaryModelSettingsSet: (
      patch: AuxiliaryModelSettingsPatch,
    ) => Promise<import('../shared/auxiliaryModelSettings').AuxiliaryModelSaveResult>;
    auxiliaryModelSettingsTest: (
      patch: AuxiliaryModelSettingsPatch,
    ) => Promise<import('../shared/auxiliaryModelSettings').AuxiliaryModelSettingsTestResult>;
    auxiliaryModelHealthDismiss: (sessionId: string, noticeId: number) => Promise<void>;
    auxiliaryModelRouteHealthGet: (sessionId?: string) => Promise<import('../shared/auxiliaryModelHealth').AuxiliaryModelHealthSnapshot[]>;
    onAuxiliaryModelHealthChanged: (
      callback: (event: import('../shared/auxiliaryModelHealth').AuxiliaryModelHealthEvent) => void,
    ) => () => void;
    auxiliaryModelHealthGet: () => Promise<AuxiliaryModelHealth>;

    agentResourceSettingsGet: () => Promise<AgentResourceSettingsWire>;
    agentResourceSettingsSet: (
      key: 'maxConcurrentCommands' | 'processPriority' | 'capToolchainThreads',
      value: number | string | boolean,
    ) => Promise<AgentResourceSettingsWire>;
    agentResourceSettingsReset: () => Promise<AgentResourceSettingsWire>;

    silentEncryptedRetryGet: () => Promise<{
      enabled: boolean;
      isCustomized?: boolean;
      defaultEnabled?: boolean;
    }>;
    silentEncryptedRetrySet: (enabled: boolean) => Promise<{
      enabled: boolean;
      isCustomized: boolean;
      defaultEnabled: boolean;
      effective: 'immediate';
    }>;
    silentEncryptedRetryReset: () => Promise<{
      enabled: boolean;
      isCustomized: boolean;
      defaultEnabled: boolean;
      effective: 'immediate';
    }>;
    sessionRuntimeFallbackGet: () => Promise<{
      enabled: boolean;
      isCustomized?: boolean;
      defaultEnabled?: boolean;
    }>;
    sessionRuntimeFallbackSet: (enabled: boolean) => Promise<{
      enabled: boolean;
      isCustomized: boolean;
      defaultEnabled: boolean;
      effective: 'immediate';
    }>;
    sessionRuntimeFallbackReset: () => Promise<{
      enabled: boolean;
      isCustomized: boolean;
      defaultEnabled: boolean;
      effective: 'immediate';
    }>;

    codexCompactionGet: () => Promise<{ enabled: boolean; isCustomized: boolean }>;
    codexCompactionSet: (
      enabled: boolean | null,
      owner: { dataOwnerId: string | null; ownerGeneration: number },
    ) => Promise<{ enabled: boolean; isCustomized: boolean }>;
    compactionGetPct: () => Promise<number>;
    compactionGetState: () => Promise<{ pct: number; isCustomized: boolean; defaultPct: number }>;
    compactionSetPct: (
      pct: number,
      owner: { dataOwnerId: string | null; ownerGeneration: number },
    ) => Promise<{ pct: number; isCustomized: boolean; defaultPct: number }>;
    compactionResetPct: (owner: {
      dataOwnerId: string | null;
      ownerGeneration: number;
    }) => Promise<{ pct: number; isCustomized: boolean; defaultPct: number }>;

    piCompactionGetPct: () => Promise<number>;
    piCompactionGetState: () => Promise<{ pct: number; isCustomized: boolean; defaultPct: number }>;
    piCompactionSetPct: (
      pct: number,
      owner: { dataOwnerId: string | null; ownerGeneration: number },
    ) => Promise<{ pct: number; isCustomized: boolean; defaultPct: number }>;
    piCompactionResetPct: (owner: {
      dataOwnerId: string | null;
      ownerGeneration: number;
    }) => Promise<{ pct: number; isCustomized: boolean; defaultPct: number }>;

    lspModeGet: () => Promise<{ enabled: boolean }>;
    lspModeSet: (enabled: boolean) => Promise<{ effective: 'next-session' }>;

    chatEmbeddingGet: () => Promise<{
      enabled: boolean;
      isCustomized?: boolean;
      defaultEnabled?: boolean;
      available?: boolean;
      configuredEnabled?: boolean;
    }>;
    onChatEmbeddingChanged: (
      cb: (stamp: { dataOwnerId: string | null; ownerGeneration: number }) => void,
    ) => () => void;
    chatEmbeddingSet: (
      enabled: boolean,
      owner: { dataOwnerId: string | null; ownerGeneration: number },
    ) => Promise<{ enabled: boolean; isCustomized: boolean; defaultEnabled: boolean; available?: boolean; configuredEnabled?: boolean }>;
    chatEmbeddingReset: (owner: {
      dataOwnerId: string | null;
      ownerGeneration: number;
    }) => Promise<{
      enabled: boolean;
      isCustomized: boolean;
      defaultEnabled: boolean;
      available?: boolean;
      configuredEnabled?: boolean;
    }>;

    gitSafetyGet: () => Promise<{
      mode: 'off' | 'existing-git' | 'all-projects';
      autoSnapshotEnabled: boolean;
      autoInitProjectGit: boolean;
      isCustomized: boolean;
      defaultMode: 'off' | 'existing-git' | 'all-projects';
      defaultAutoSnapshotEnabled: boolean;
    }>;
    gitSafetySet: (mode: 'off' | 'existing-git' | 'all-projects' | boolean) => Promise<{
      mode: 'off' | 'existing-git' | 'all-projects';
      autoSnapshotEnabled: boolean;
      autoInitProjectGit: boolean;
      isCustomized: boolean;
      defaultMode: 'off' | 'existing-git' | 'all-projects';
      defaultAutoSnapshotEnabled: boolean;
    }>;
    gitSafetyReset: () => Promise<{
      mode: 'off' | 'existing-git' | 'all-projects';
      autoSnapshotEnabled: boolean;
      autoInitProjectGit: boolean;
      isCustomized: boolean;
      defaultMode: 'off' | 'existing-git' | 'all-projects';
      defaultAutoSnapshotEnabled: boolean;
    }>;

    codexRuntimeRouteGet: () => Promise<{
      authInjection: 'oauth-bearer' | 'env-key' | 'provider-oauth';
    }>;
    onCodexRuntimeRouteChanged: (
      cb: (payload: { authInjection: 'oauth-bearer' | 'env-key' | 'provider-oauth' }) => void,
    ) => () => void;

    onSessionCredentialSwitchApplied: (
      cb: (payload: { sessionId: string; model: string; providerId: string | null }) => void,
    ) => () => void;
    onSessionCredentialSwitchFailed: (
      cb: (payload: {
        sessionId: string;
        reason: 'apply-failed' | 'rollback-failed';
        previousSettingsRetained?: boolean;
      }) => void,
    ) => () => void;

    claudeSessionRouteGet: (sessionId: string) => Promise<'gateway' | 'subscription' | null>;
    onClaudeSessionRouteChanged: (
      cb: (payload: { sessionId: string; route: 'gateway' | 'subscription' }) => void,
    ) => () => void;

    claudeOAuthStatus: () => Promise<{ authorized: boolean }>;
    claudeOAuthLogin: (
      loginKey?: string,
    ) => Promise<{ ok: boolean; authorized: boolean; reason?: string }>;
    claudeOAuthLogout: (ownerScope?: {
      dataOwnerId: string | null;
      ownerGeneration: number;
    }) => Promise<{ authorized: boolean }>;
    claudeOAuthCancel: (loginKey?: string) => Promise<{ authorized: boolean }>;
    xaiOAuthLogin: (
      method?: 'browser' | 'device',
    ) => Promise<{ ok: boolean; authorized: boolean; reason?: string }>;
    xaiOAuthLogout: (ownerScope?: {
      dataOwnerId: string | null;
      ownerGeneration: number;
    }) => Promise<{ authorized: boolean }>;
    xaiOAuthCancel: () => Promise<{ authorized: boolean }>;

    listTurnChangeSets: (
      sessionId: string,
    ) => Promise<import('../shared/turnChangeSet').TurnChangeSetSummary[]>;
    getTurnChangeSets: (
      sessionId: string,
      ids: string[],
    ) => Promise<import('../shared/turnChangeSet').TurnChangeSetDetail[]>;
    applyTurnChangeSet: (
      sessionId: string,
      id: string,
      action: import('../shared/turnChangeSet').TurnChangeAction,
    ) => Promise<import('../shared/turnChangeSet').TurnChangeActionResult>;
    onTurnChangeSetUpdated: (cb: (data: unknown, ownerStamp?: unknown) => void) => () => void;
    onEvent: (cb: (data: unknown) => void) => () => void;
    onStatusChanged: (cb: (data: unknown) => void) => () => void;
    onInteractionRequest: (cb: (data: unknown) => void) => () => void;
    onInteractionDismissed: (cb: (data: unknown) => void) => () => void;

    __resetMakerFanOuts: () => void;

    generateTitle: (
      message: string,
      agentKind: 'claude-code' | 'codex' | 'pi',
      sessionId?: string,
    ) => Promise<{ title: string | null }>;
    polishWorkingStatus: (
      request: import('../shared/workingStatus').WorkingStatusRequest,
    ) => Promise<{ text: string | null }>;
    regenerateSessionTitle: (sessionId: string) => Promise<{ title: string | null }>;
    autoTitle: (request: {
      sessionId: string;
      text: string;
      agentKind: 'claude-code' | 'codex' | 'pi';
      isUserText?: boolean;
    }) => Promise<{ applied: boolean; done: boolean }>;
    predictNextPrompt: (request: {
      sessionId: string;
      agentKind: 'claude-code' | 'codex' | 'pi' | 'acp';
      messages: Array<{ role: string; content: string }>;
      workingDir?: string;
      turnGen: number;
      completionRevision: number;
      cancel?: false;
    } | {
      sessionId: string;
      completionRevision: number;
      cancel: true;
    }) => Promise<{ prompt: string | null; retryable?: boolean }>;
    helpAsk: (
      request: import('../shared/helpTypes').HelpAskRequest,
    ) => Promise<import('../shared/helpTypes').HelpAnswerResult>;
    helpFeedbackCreate: (
      input: import('../shared/helpTypes').HelpFeedbackDraftInput,
    ) => Promise<import('../shared/helpTypes').HelpFeedbackDraft>;
    getMyIssuesSnapshot: () => Promise<import('../shared/myIssues').MyIssuesSnapshot | null>;
    listMyIssues: (options?: { force?: boolean }) => Promise<
      | ({ success: true } & import('../shared/myIssues').MyIssuesResult)
      | {
          success: false;
          error: import('../shared/myIssues').MyIssuesErrorCode;
          items: [];
          githubEnhancement: null;
          githubEnhancementFailed: false;
          degraded: null;
          truncated: false;
        }
    >;
    writePlanFile: (params: {
      sessionId?: string;
      requestId: string;
      planFilePath: string;
      content: string;
    }) => Promise<{ success: boolean; error?: string }>;

    rewindPreview: (sessionId: string, clientId: string) => Promise<RewindFilesResultPayload>;
    rewindCommit: (
      sessionId: string,
      clientId: string,
      opts?: { requireLatestUser?: boolean; stopIfRunning?: boolean; allowFileRestore?: boolean; confirmedBatchClientIds?: readonly string[] },
    ) => Promise<import('@/lib/ccAgent.types').Session>;
    forkStripEncrypted: (sourceSessionId: string) => Promise<import('@/lib/ccAgent.types').Session>;
    createSideChat: (sourceSessionId: string) => Promise<import('./lib/ccAgent.types').Session>;
    listSideChats: (sourceSessionId: string) => Promise<Array<{ id: string }>>;
    fork: (
      sourceSessionId: string | import('@cindy/maker-shared/fork-request').ForkRequest | { action: 'capabilities' },
      messageClientId?: string,
    ) => Promise<unknown>;

    auth: {
      getState: (agentKind: 'claude-code' | 'codex' | 'pi') => Promise<CodexAuthState>;
      triggerLogin: (
        agentKind: 'claude-code' | 'codex' | 'pi',
        options?: { mode?: 'browser' | 'device-code' | 'local'; ownerId?: string },
      ) => Promise<CodexAuthState>;
      cancelLogin: (
        agentKind: 'claude-code' | 'codex' | 'pi',
        options?: { releaseOwner?: boolean; ownerId?: string },
      ) => Promise<void>;
      logout: (
        agentKind: 'claude-code' | 'codex' | 'pi',
        ownerScope?: { dataOwnerId: string | null; ownerGeneration: number },
      ) => Promise<void>;
      onStateChanged: (
        cb: (s: { agentKind: 'claude-code' | 'codex' | 'pi' } & CodexAuthState) => void,
      ) => () => void;
      onLoginProgress: (
        cb: (p: {
          agentKind: 'claude-code' | 'codex' | 'pi';
          phase: string;
          mode?: 'browser' | 'device-code' | 'local';
          detail?: string;
          verificationUrl?: string;
          userCode?: string;
        }) => void,
      ) => () => void;
    };

    piKernel: {
      getState: (check?: boolean) => Promise<import('../shared/piKernel').PiKernelState>;
      install: (
        request: import('../shared/piKernel').PiKernelInstallRequest,
      ) => Promise<import('../shared/piKernel').PiKernelState>;
    };

    agent: {
      getStatus: (
        agentKind: 'claude-code' | 'codex' | 'pi',
        options?: { binaryOnly?: boolean },
      ) => Promise<{
        binaryReady: boolean;
        binaryPath: string;
        authReady: boolean;
        identity?: string;
      }>;
      getBinaryVersion: (
        agentKind: 'claude-code' | 'codex' | 'pi',
        options?: { checkLatest?: boolean },
      ) => Promise<{
        kind: 'claude-code' | 'codex' | 'pi';
        binaryPath: string | null;
        version: string | null;
        latestVersion: string | null;
        updateAvailable: boolean;
        latestCheckFailed: boolean;
        error?: string;
      }>;
    };

    usage: {
      getToday: (agentKind: 'claude-code' | 'codex' | 'pi') => Promise<{
        day: string;
        money?: import('../shared/regionalMoney').RegionalMoney;
        costUsd?: number;
        totalTokens?: number;
        promptTokens?: number;
        completionTokens?: number;
        reasoningTokens?: number;
        cachedTokens?: number;
        cacheCreationTokens?: number;
      }>;
      getAccount: (
        agentKind: 'claude-code' | 'codex' | 'pi',
        providerId?: string,
      ) => Promise<unknown | null>;
      getCodexRateLimits: (
        providerId?: string,
      ) => Promise<import('@cindy/maker-shared/device-link-contract').MobileCodexRateLimitsResult>;
      setCodexResetAutoUse: (patch: Partial<import('@cindy/maker-shared/device-link-contract').CodexResetAutoUseSettings> | null, accountKey: string, providerId?: string) => Promise<import('@cindy/maker-shared/device-link-contract').MobileCodexRateLimitsResult>;
      consumeCodexRateLimitReset: (
        idempotencyKey: string,
        providerId?: string,
      ) => Promise<import('@cindy/maker-shared/device-link-contract').MobileCodexRateLimitResetResult>;
      getModelPricing: () => Promise<import('../shared/regionalMoney').ModelPricingCatalog | null>;
      onModelPricingChanged: (
        cb: (pricing: import('../shared/regionalMoney').ModelPricingCatalog | null) => void,
      ) => () => void;
      getReferenceModelPricing: () => Promise<
        import('../shared/regionalMoney').ModelPricingCatalog
      >;
      onReferenceModelPricingChanged: (
        cb: (pricing: import('../shared/regionalMoney').ModelPricingCatalog) => void,
      ) => () => void;
      getHistory: (opts?: {
        currency?: 'USD' | 'CNY';
        days?: number | 'all';
        modelDays?: number | 'all';
        device?: string;
        includeTasks?: boolean;
        forceRefresh?: boolean;
      }) => Promise<import('../main/usage/usageHistory').UsageHistoryPayload>;
      getSubscriptionCapacity?: (query: {
        providerId?: string | null;
        sessionId?: string | null;
      }) => Promise<import('@cindy/maker-shared/subscription-capacity').SubscriptionCapacityEstimate[]>;
      onTodaySpendChanged: (
        cb: (p: {
          day: string;
          money: import('../shared/regionalMoney').RegionalMoney;
          costUsd?: number;
        }, ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void,
      ) => () => void;
      onTodayTokensChanged: (cb: (p: CodexUsageSnapshot, ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp) => void) => () => void;
      onClaudeAccountChanged: (
        cb: (p: {
          spend: number;
          maxBudget: number;
          currency: import('../shared/regionalMoney').MoneyCurrency;
          budgetResetAt?: string | null;
          todaySpend: number | null;
          fetchedAt: number;
        } | null) => void,
      ) => () => void;
      onCodexAccountAuthReady: (cb: () => void, providerId: string) => () => void;
      onCodexAccountAuthStarted: (cb: () => void, providerId: string) => () => void;
      onCodexAccountChanged: (
        cb: (p: {
          limitId?: string | null;
          limitName?: string | null;
          primary?: {
            usedPercent: number;
            windowMinutes?: number | null;
            resetsAt?: number | null;
          } | null;
          secondary?: {
            usedPercent: number;
            windowMinutes?: number | null;
            resetsAt?: number | null;
          } | null;
          credits?: {
            hasCredits: boolean;
            unlimited: boolean;
            balance?: string | null;
          } | null;
          planType?: string | null;
          rateLimitReachedType?: string | null;
          source?: 'openai-web' | 'codex-app-server' | string | null;
          updatedAt?: number | null;
          accountId?: string | null;
        }) => void,
        providerId?: string,
      ) => () => void;
      onXaiRateLimitChanged: (
        cb: (
          p: {
            limitRequests?: number;
            remainingRequests?: number;
            limitTokens?: number;
            remainingTokens?: number;
            updatedAt: number;
          } | null,
        ) => void,
        providerId?: string,
      ) => () => void;
      getClaudeSubscription: (
        providerId?: string,
      ) => Promise<
        import('../shared/claudeSubscriptionUsage').ClaudeSubscriptionUsageSnapshot | null
      >;
      onClaudeSubscriptionChanged: (
        cb: (
          snapshot:
            import('../shared/claudeSubscriptionUsage').ClaudeSubscriptionUsageSnapshot | null,
        ) => void,
        providerId?: string,
      ) => () => void;
      getXaiSubscription: (providerId?: string) => Promise<unknown | null>;
      onXaiSubscriptionChanged: (cb: (payload: unknown) => void, providerId?: string) => () => void;
    };

    crossAgent: {
      detect: (
        workingDir: string,
        agentKind: 'claude-code' | 'codex' | 'pi',
      ) => Promise<{ items: CrossAgentMigrationItem[] }>;
      convert: (items: CrossAgentMigrationItem[]) => Promise<{
        total: number;
        successCount: number;
        skippedCount: number;
        failedCount: number;
      }>;
      onStep: (cb: (ev: CrossAgentStepEvent) => void) => () => void;
    };

    schedule: {
      list: (filter?: { status?: 'active' | 'paused' | 'expired' }) => Promise<unknown[]>;
      listTemplates: () => Promise<unknown[]>;
      createFromTemplate: (params: {
        templateId: string;
        paramValues?: Record<string, string>;
        overrides?: unknown;
      }) => Promise<unknown>;
      get: (id: string) => Promise<unknown | null>;
      create: (input: unknown) => Promise<unknown>;
      update: (id: string, patch: unknown) => Promise<unknown>;
      delete: (id: string) => Promise<void>;
      pause: (id: string) => Promise<unknown>;
      resume: (id: string, expected?: unknown) => Promise<unknown>;
      runNow: (id: string) => Promise<{ runId: string }>;
      webhookReceiver: () => Promise<'cloud' | 'local' | 'signed-out' | 'unavailable'>;
      webhookStatus: (id: string) => Promise<{
        receiver: 'cloud' | 'local' | 'signed-out' | 'unavailable';
        url?: string;
        hasSecret: boolean;
        lastReceivedAt?: number;
        received: number;
        ignored: number;
        dispatched?: number;
        maxRuns?: number;
        limitReachedAt?: number;
        connected?: boolean;
        problem?: 'limit' | 'failed' | 'unsupported' | 'suspended' | 'quota' | 'released';
        quotaLimit?: number;
        quotaResetAt?: number;
        plugins?: Array<{ plugin: string; state: 'listening' | 'disconnected' | 'error' | 'stopped' | 'unknown'; reportedAt?: number; lastEventAt?: number }>;
      } | null>;
      setWebhookSecret: (id: string, secret?: string) => Promise<{ secret?: string }>;
      rotateWebhookUrl: (id: string) => Promise<{ url: string }>;
      webhookAccount: () => Promise<import('../shared/webhookAccount').WebhookAccountOverview>;
      releaseWebhookEndpoint: (id: string) => Promise<void>;
      restoreWebhookEndpoint: (id: string) => Promise<void>;
      scriptCapabilityStatus: () => Promise<{
        statuses: Array<{
          capability: string;
          state: 'ok' | 'ghost-missing' | 'ghost-asleep';
          ghostName?: string;
        }>;
      }>;
      testPreRunHook: (params: {
        command: string;
        timeoutMs?: number;
        workingDir?: string;
        targetSessionId?: string;
        scheduleName?: string;
      }) => Promise<{
        status: 'passed' | 'skipped' | 'failed' | 'timed_out' | 'aborted';
        decision: 'run' | 'skip' | 'block';
        exitCode: number | null;
        durationMs: number;
        stdout: string;
        stderr: string;
        stdoutTruncated: boolean;
        stderrTruncated: boolean;
        timedOut: boolean;
        aborted: boolean;
        spawnError?: string;
        error?: string;
      }>;
      generatePreRunHook: (params: {
        description: string;
        scheduleName?: string;
        workingDir?: string;
        providerId?: string;
        modelAgentDeviceId?: string;
        agentKind?: 'claude-code' | 'codex' | 'pi';
        model?: string;
        targetSessionId?: string;
        resolveBoundSessionRoute?: boolean;
        currentCommand?: string;
      }) => Promise<
        | {
            ok: true;
            command: string;
            filePath: string;
            content: string;
            test: {
              status: 'passed' | 'skipped' | 'failed' | 'timed_out' | 'aborted';
              decision: 'run' | 'skip' | 'block';
              exitCode: number | null;
              durationMs: number;
              stdout: string;
              stderr: string;
              stdoutTruncated: boolean;
              stderrTruncated: boolean;
              timedOut: boolean;
              aborted: boolean;
              spawnError?: string;
              error?: string;
            };
          }
        | UtilityTextFailure
      >;
      feishuDelivery: (id: string, token?: string) => Promise<{ state: 'confirm' | 'authorized' | 'unavailable'; name?: string; token?: string } | null>;
      groupDeliveryTargets: () => Promise<import('@cindy/maker-shared/schedule-types').ScheduleGroupDeliveryTarget[]>;
      groupDelivery: (id: string, token?: string) => Promise<{ state: 'confirm' | 'authorized' | 'unavailable'; name?: string; senderName?: string; sender?: 'assistant' | 'bot'; reason?: string; token?: string } | null>;
      listRuns: (id: string, limit?: number) => Promise<unknown[]>;
      listSidebarIndexRuns: () => Promise<unknown>;
      deleteRun: (runId: string) => Promise<void>;
      getInflightCount: (id: string) => Promise<number>;
      getRuntimeState: () => Promise<unknown>;
      getUnreadRunCount: () => Promise<number>;
      markRunRead: (runId: string) => Promise<void>;
      markAllRunsRead: () => Promise<number>;
      markScheduleRunsRead: (scheduleId: string) => Promise<number>;
      onEvent: (
        cb: (
          ev: unknown,
          ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp,
        ) => void,
      ) => () => void;
    };

    projectAutomation: {
      reconcile: (params: { workingDir: string; approvedHash?: string }) => Promise<ProjectAutomationReconcileResult>;
      listPendingImports: () => Promise<ProjectAutomationImport[]>;
      listConsents: () => Promise<ProjectAutomationConsent[]>;
      revokeConsent: (workingDir: string) => Promise<{ deleted: number }>;
      upsertSchedule: (params: {
        workingDir: string;
        config: unknown;
      }) => Promise<ProjectAutomationReconcileResult>;
      removeSchedule: (params: {
        workingDir: string;
        id: string;
      }) => Promise<ProjectAutomationReconcileResult>;
      onEvent: (cb: (ev: ProjectAutomationEvent) => void) => () => void;
    };

    plugins: {
      list: (
        workingDir?: string,
        includeHidden?: boolean,
        botContext?: Omit<BotToolsetContext, 'workingDir'>,
      ) => Promise<PluginListItem[]>;
      getState: (
        id: string,
        workingDir?: string,
        workspaceKind?: string | null,
      ) => Promise<PluginEnableState>;
      setEnabled: (id: string, enabled: boolean) => Promise<PluginEnableUpdateResult>;
      clearEnabled: (id: string) => Promise<PluginEnableUpdateResult>;
      setProjectEnabled: (workingDir: string, id: string, enabled: boolean) => Promise<void>;
      clearProjectEnabled: (workingDir: string, id: string) => Promise<void>;
    };
    browser: {
      status: () => Promise<BrowserAvailability>;
      openForLogin: () => Promise<{ launched: boolean }>;
    };
    android: {
      status: () => Promise<AndroidStatusSummary>;
      getConfig: () => Promise<AndroidAutomationConfigState>;
      setDefaultDevice: (
        defaultDeviceSerial: string | null,
      ) => Promise<AndroidAutomationConfigState>;
      setAdbPath: (adbPathOverride: string | null) => Promise<AndroidAutomationConfigState>;
      prepareAdb: () => Promise<AndroidAdbPreparationState>;
    };
    computer: {
      status: (options?: ComputerDriverStatusOptions) => Promise<ComputerDriverStatus>;
      installDriver: () => Promise<ComputerDriverInstallResult>;
      grantPermissions: (options?: {
        showGuide?: boolean;
        openedPaneUrl?: string;
      }) => Promise<ComputerDriverPermissionGrantResult>;
      driverIcon: () => Promise<{ iconDataUrl: string | null }>;
      permissionGuideStatus: () => Promise<ComputerDriverStatus>;
      startPermissionAppDrag: (iconDataUrl: string) => void;
      finishPermissionAppDrag: (didCopy: boolean) => Promise<boolean>;
      cancelPermissionGrant: () => Promise<{ cancelled: boolean }>;
      onPermissionGuideCancelled: (callback: () => void) => () => void;
      onPermissionGuideStatusChanged: (
        callback: (status: ComputerDriverStatus) => void,
      ) => () => void;
      checkUpdate: (options?: { force?: boolean }) => Promise<ComputerDriverUpdateCheck>;
      updateDriver: (opts?: { joinOnly?: boolean }) => Promise<ComputerDriverInstallResult>;
      onUpdateProgress: (callback: (progress: ComputerDriverUpdateProgress) => void) => () => void;
    };
  };
}

interface StoredInstall {
  version: string;
  authorId: string;
  folderHash: string;
  installedAt: number;
  updatedAt: number;
  origin?: 'installed' | 'published' | 'learned' | 'imported';
  autoSynced?: boolean;
  catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
  provenance?: import('../shared/learnTypes').LearnProvenance;
  distribution?: {
    channel: 'cindy' | 'meka';
    resourceId: string;
    releaseId: string;
  };
}

interface StoredManifest {
  schemaVersion: 1;
  skillName: string;
  installs: Record<string, StoredInstall>;
}

type SkillhubKind = 'skill' | 'command' | 'agent';
type SkillhubScope = 'global' | 'project';

interface SkillhubFileEntry {
  name: string;
  kind: 'file' | 'dir';
}

interface SkillhubSkill {
  cindyEnabled?: boolean;
  canUninstall?: boolean;
  managedByPlugin?: boolean;
  builtIn?: boolean;
  uninstallLinkOnly?: boolean;
  discoveryPaths?: string[];
  id: string;
  urlKey: string;
  sourceKey?: string;
  requiresSourceKey?: boolean;
  engine: 'claude-code' | 'codex' | 'pi';
  linkedEngines: Array<{
    engine: 'claude-code' | 'codex' | 'pi';
    label: string;
    runtimeStatus?: 'discovered' | 'approved' | 'loaded' | 'failed' | 'unknown';
  }>;
  kind: SkillhubKind;
  scope: SkillhubScope;
  name: string;
  description?: string;
  absolutePath: string;
  discoveredPath?: string;
  mdPath: string;
  files: SkillhubFileEntry[];
  frontmatter?: Record<string, unknown>;
  parseError?: string;
  projectRoot?: string;
  projectHash?: string;
  registryEntry: StoredInstall | null;
  registrySkillName?: string;
}

type SkillhubSourceStatus =
  { state: 'ok'; count: number } | { state: 'missing' } | { state: 'error'; message: string };

interface SkillhubSourceReport {
  kind: SkillhubKind;
  scope: SkillhubScope;
  projectRoot?: string;
  path: string;
  status: SkillhubSourceStatus;
}

interface SkillhubProjectInput {
  projectRoot: string;
  hash: string;
}

interface SkillUsageSourceBreakdown {
  strongActive: number;
  semiActive: number;
  passive: number;
}

interface SkillUsageAgentBreakdown {
  claude: number;
  codex: number;
}

interface SkillUsageReadObservation {
  fileReadCount: number;
  sessionsWithFileRead: number;
  averageFileReadsPerSession: number;
  extraFileReadCount: number;
  shortWindowRereadSessionCount: number;
  shortWindowRereadRate: number | null;
}

interface SkillUsageDocumentSize {
  characterCount: number;
  byteCount: number;
  estimatedTokenCount: number;
}

interface SkillUsageDocumentVersionSummary {
  skillDocumentHash: string;
  useCount: number;
  firstSeenAt: number;
  latestSeenAt: number;
  agentBreakdown: SkillUsageAgentBreakdown;
  sourceBreakdown: SkillUsageSourceBreakdown;
  readObservation: SkillUsageReadObservation;
  toolCallCount: number;
  repeatedToolCallCount: number;
  toolErrorCount: number;
  commandCallCount: number;
  commandFailureCount: number;
  averageToolCalls: number;
  averageRepeatedToolCalls: number;
  commandFailureRate: number | null;
}

interface SkillUsageTrendPoint {
  day: string;
  useCount: number;
  averageToolCalls: number;
  averageRepeatedToolCalls: number;
  commandFailureRate: number | null;
}

interface SkillUsageSummary {
  skillName: string;
  currentDocumentHash: string | null;
  totalUseCount: number;
  currentDocumentVersionUseCount: number;
  unversionedUseCount: number;
  documentVersionCoverageRate: number | null;
  latestSeenAt: number | null;
  agentBreakdown: SkillUsageAgentBreakdown;
  sourceBreakdown: SkillUsageSourceBreakdown;
  readObservation: SkillUsageReadObservation;
  currentDocumentSize: SkillUsageDocumentSize | null;
  documentVersions: SkillUsageDocumentVersionSummary[];
  currentDocumentVersion: SkillUsageDocumentVersionSummary | null;
  trend: SkillUsageTrendPoint[];
}

type SkillUsageEvidenceBucket = 'tool_failed' | 'command_failed' | 'repeated_calls' | 'recent';

interface SkillUsageEvidenceIndex {
  id: string;
  bucket: SkillUsageEvidenceBucket;
  rawFilePath: string;
  rawLineNo: number;
  sessionId: string;
  sdkSessionId: string;
  agentKind: 'claude-code' | 'codex' | 'pi';
  skillName: string;
  skillPath: string | null;
  skillDocumentHash: string | null;
  exposureContentHash: string;
  documentHashSource: 'transcript_skill_content' | 'transcript_file_read' | 'unavailable' | string;
  source: string;
  toolUseId: string | null;
  seenAt: number;
  observation: {
    toolCallCount: number;
    repeatedToolCallCount: number;
    toolErrorCount: number;
    commandCallCount: number;
    commandFailureCount: number;
  };
}

interface SkillUsageDiagnosisContext {
  skillName: string;
  skillPath: string | null;
  currentDocumentHash: string | null;
  summary: SkillUsageSummary;
  evidence: SkillUsageEvidenceIndex[];
  prompt: string;
}

type SkillhubSyncResult =
  | { name: string; catalogScope?: 'market' | 'team'; exists: false }
  | {
      name: string;
      catalogScope?: 'market' | 'team';
      exists: true;
      isMine: boolean;
      isCreator?: boolean;
      canManage: boolean;
      authorId?: string;
      authorName?: string;
      publisherName?: string;
      latestVersion: string;
      folderHash?: string;
      visibility: 'PUBLIC' | 'DEPARTMENT_SCOPED';
      marketVersion?: string;
      pendingVersion?: {
        version: string;
        status?: string;
      };
      publishedAt: string;
      downloads: number;
      latestPublishedFromDeviceId: string | null;
    };

interface SkillhubInfoResult {
  name: string;
  icon?: string | null;
  displayName: string;
  description: string;
  authorId: string;
  authorName: string;
  publisherName?: string;
  isMine: boolean;
  isCreator?: boolean;
  canManage: boolean;
  latestVersion: string;
  folderHash?: string;
  visibility: 'PUBLIC' | 'DEPARTMENT_SCOPED';
  publishedVisibility?: 'private' | 'shared' | 'public';
  ownerType?: string;
  moderationStatus?: string;
  marketVersion?: string;
  pendingVersion?: {
    version: string;
    status?: string;
  };
  visibilityReview?: {
    requestedVisibility: 'public';
    status: 'pending' | 'rejected';
    reason?: string;
  };
  visibleDeptIds: string[];
  visibleDeptNames?: string[];
  categories?: string[];
  tags?: Array<{ slug: string; name: string; source?: 'platform' }>;
  githubUrl?: string | null;
  changelog?: string;
  publishedAt: string;
  downloads: number;
  currentUserDeptIds?: string[];
  currentUserDeptNames?: string[];
  latestPublishedFromDeviceId: string | null;
  catalogScope?: import('../shared/skillhubCatalog').SkillhubCatalogScope;
}

interface SkillhubPublishParams {
  absolutePath: string;
  name: string;
  isFirstPublish: boolean;
  version?: string;
  displayName?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  visibility?: 'PUBLIC' | 'DEPARTMENT_SCOPED' | 'PRIVATE';
  visibleSlugs?: string[];
  deptTeamSlug?: string;
  teamSlug?: string;
  changelog?: string;
}

type SkillhubPublishErrorCode = import('../shared/skillhubPublishErrors').SkillhubPublishErrorCode;

type SkillhubPublishProgressEvent = (
  | { phase: 'packing' }
  | { phase: 'init' }
  | { phase: 'uploading' }
  | { phase: 'commit' }
  | { phase: 'done'; name: string; version: string }
  | {
      phase: 'scan-status';
      name: string;
      version: string;
      status: string;
      gates?: Array<{
        name: string;
        label?: Record<string, string>;
        status: string;
        issues?: unknown[];
      }>;
    }
  | {
      phase: 'scan-result';
      name: string;
      version: string;
      status: string;
      rejectionReason?: string;
      gates?: Array<{
        name: string;
        label?: Record<string, string>;
        status: string;
        issues?: unknown[];
      }>;
    }
  | { phase: 'failed'; name?: string; errorCode: SkillhubPublishErrorCode; message: string }
) & { ownerStamp?: import('../shared/dataOwnerPush').DataOwnerPushStamp };

interface Window {
  electronAPI: ElectronAPI;
}
