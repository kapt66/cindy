import { BRAND_NAME } from '@cindy/maker-shared/branding';

export type CindyRegion = 'cn' | 'global' | 'dev';

export const DEFAULT_CINDY_REGION: CindyRegion = 'global';

export const MAX_DESKTOP_DEVICE_ID_LENGTH = 64;

export function resolveCindyRegion(raw?: string | null): CindyRegion {
  const v = raw?.trim().toLowerCase();
  if (!v) return DEFAULT_CINDY_REGION;
  if (v === 'cn' || v === 'global' || v === 'dev') return v;
  throw new Error(`Invalid Cindy region: ${raw}; expected cn, global or dev`);
}

export interface BrandIdentity {
  readonly displayName: string;
  readonly executableName: string;
  readonly executableNameByRegion: Readonly<Record<CindyRegion, string>>;
  readonly appIdByRegion: Readonly<Record<CindyRegion, string>>;
  readonly primaryScheme: string;
  readonly legacySchemes: readonly string[];
  readonly acceptedUnregisteredSchemes: readonly string[];
  readonly userDataDirName: string;
  readonly userDataDirNameByRegion: Readonly<Record<CindyRegion, string>>;
  readonly legacyUserDataDirNames: readonly string[];
  readonly desktopDeviceIdPrefix: string;
  readonly cdnPrefix: string;
  readonly updaterName: string;
  readonly dbFilePrefix: string;
  readonly legacyDbFilePrefixes: readonly string[];
  readonly fileAssociationProgIdByRegion: Readonly<Record<CindyRegion, string>>;
}

export const BRAND_IDENTITY: BrandIdentity = Object.freeze({
  displayName: BRAND_NAME,
  executableName: 'CindyMeka',
  executableNameByRegion: Object.freeze({
    cn: 'CindyMeka',
    global: 'CindyMeka',
    dev: 'CindyMekaDev',
  }),
  appIdByRegion: Object.freeze({
    cn: 'com.xd.cindy.meka',
    global: 'com.xd.cindy.meka',
    dev: 'com.xd.cindy.meka.dev',
  }),
  primaryScheme: 'cindy-meka',
  legacySchemes: Object.freeze(['xdmaker-meka', 'xdt-maker']),
  acceptedUnregisteredSchemes: Object.freeze(['cindy']),
  userDataDirName: 'CindyMeka',
  userDataDirNameByRegion: Object.freeze({
    cn: 'CindyMeka',
    global: 'CindyMeka',
    dev: 'CindyMekaDev',
  }),
  legacyUserDataDirNames: Object.freeze(['xdmaker-meka', 'xdt-maker']),
  desktopDeviceIdPrefix: 'cindy-meka-',
  cdnPrefix: 'cindy-meka',
  updaterName: 'cindy-meka-updater',
  dbFilePrefix: 'cindy-meka',
  legacyDbFilePrefixes: Object.freeze(['xdt-maker']),
  fileAssociationProgIdByRegion: Object.freeze({
    cn: 'CindyMeka.CindyGhost',
    global: 'CindyMeka.CindyGhost',
    dev: 'CindyMekaDev.CindyGhost',
  }),
});

export const CINDY_INTEROP_PRIMARY_SCHEME = 'cindy';
export const CINDY_INTEROP_DEEP_LINK_SCHEMES: readonly string[] = Object.freeze([
  CINDY_INTEROP_PRIMARY_SCHEME,
  'xdt-maker',
]);

export function brandAppId(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.appIdByRegion[region];
}

export function brandBundleIdPrefix(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.appIdByRegion[region];
}

export function brandExecutableName(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.executableNameByRegion[region];
}

export function brandUserDataDirName(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.userDataDirNameByRegion[region];
}

function requireMachineId(machineId: string): string {
  const normalized = machineId.trim();
  if (!normalized) throw new Error('machine id is required');
  return normalized;
}

export function brandDesktopDeviceId(
  machineId: string,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return `${identity.desktopDeviceIdPrefix}${requireMachineId(machineId)}`.slice(
    0,
    MAX_DESKTOP_DEVICE_ID_LENGTH,
  );
}

export function brandDesktopDeviceIdOverride(
  override: string,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  const normalized = requireMachineId(override);
  const prefix = identity.desktopDeviceIdPrefix;
  const machineSegment = normalized.startsWith(prefix)
    ? normalized.slice(prefix.length)
    : normalized;
  return brandDesktopDeviceId(machineSegment, identity);
}

export function brandDesktopIsolatedDeviceId(
  machineId: string,
  isolationName?: string | null,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  if (isolationName && !/^[A-Za-z0-9_-]{1,32}$/.test(isolationName)) {
    throw new Error('invalid isolation name');
  }
  const prefix = `${identity.desktopDeviceIdPrefix}dev-`;
  const nameSegment = isolationName ? `${isolationName}-` : '';
  const machineIdBudget = MAX_DESKTOP_DEVICE_ID_LENGTH - prefix.length - nameSegment.length;
  if (machineIdBudget < 1) throw new Error('desktop device id prefix is too long');
  return `${prefix}${nameSegment}${requireMachineId(machineId).slice(0, machineIdBudget)}`;
}

export function brandFileAssociationProgId(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.fileAssociationProgIdByRegion[region];
}

export function allDeepLinkSchemes(identity: BrandIdentity = BRAND_IDENTITY): readonly string[] {
  return [identity.primaryScheme, ...identity.legacySchemes];
}

export function buildTaskDeepLink(sessionId: string, deviceId?: string | null): string {
  const part = (value: string) => encodeURIComponent(value).replace(/[.!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const scheme = deviceId ? CINDY_INTEROP_PRIMARY_SCHEME : BRAND_IDENTITY.primaryScheme;
  return `${scheme}://session/${part(sessionId)}${deviceId ? `?device=${part(deviceId)}` : ''}`;
}

export function allAcceptedDeepLinkSchemes(
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return [...new Set([...allDeepLinkSchemes(identity), ...identity.acceptedUnregisteredSchemes])];
}

export function allUserDataDirNames(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return [identity.userDataDirNameByRegion[region], ...identity.legacyUserDataDirNames];
}

export function legacyDialogueUserDataDirNames(
  _region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return identity.legacyUserDataDirNames;
}

export function legacyBrandUserDataDirNames(
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return identity.legacyUserDataDirNames;
}
