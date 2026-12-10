export const CC_MGR_VERSION_MISMATCH_MARKER = '[REMOTE_CC_MGR_VERSION_MISMATCH]';

const VERSION_RE = '[A-Za-z0-9][A-Za-z0-9._-]{0,31}';

const DAEMON_MESSAGE_RE = new RegExp(
  `client bundle (${VERSION_RE}) does not match server bundle (${VERSION_RE})`,
);

const PROJECTED_RE = new RegExp(
  `\\[REMOTE_CC_MGR_VERSION_MISMATCH\\]\\s*client=(${VERSION_RE})\\s+server=(${VERSION_RE})`,
);

export interface CcMgrRuntimeVersions {
  clientBundle: string;
  serverBundle: string;
}

export function readProjectedCcMgrRuntimeVersions(
  message: string,
): CcMgrRuntimeVersions | null {
  const match = PROJECTED_RE.exec(message);
  if (!match) return null;
  return { clientBundle: match[1], serverBundle: match[2] };
}

export function readCcMgrRuntimeVersionMismatch(
  message: string,
): CcMgrRuntimeVersions | null {
  const projected = readProjectedCcMgrRuntimeVersions(message);
  if (projected) return projected;
  const match = DAEMON_MESSAGE_RE.exec(message);
  if (!match) return null;
  return { clientBundle: match[1], serverBundle: match[2] };
}

export function isCcMgrRuntimeVersionMismatchError(error: string): boolean {
  return error.includes(CC_MGR_VERSION_MISMATCH_MARKER);
}

export function projectCcMgrRuntimeVersionMismatch(message: string): string {
  if (isCcMgrRuntimeVersionMismatchError(message)) return message;
  const versions = readCcMgrRuntimeVersionMismatch(message);
  if (!versions) return message;
  return `${CC_MGR_VERSION_MISMATCH_MARKER} client=${versions.clientBundle} server=${versions.serverBundle}`;
}
