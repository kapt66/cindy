import type { FormalSessionData } from '../../shared/meka-formal.js';
import type { XdtshareMekaLegacyRole } from './xdtshareFormat.pure.js';

export type ShareMekaUnavailableReason =
  | 'project-missing'
  | 'role-missing'
  | 'workspace-unresolved'
  | 'legacy-scope'
  | 'error';

export interface ShareMekaBindingIdentity {
  projectId: string | null;
  roleId: string | null;
  legacyRole: XdtshareMekaLegacyRole | null;
  projectName: string | null;
  roleName: string | null;
}

export type ShareMekaBindingResolution =
  | { present: false }
  | ({
      present: true;
      status: 'bound';
      workingDir: string;
      extraDirs: string[];
      formal: FormalSessionData | null;
      targetJson: string | null;
    } & ShareMekaBindingIdentity)
  | ({
      present: true;
      status: 'unavailable';
      reason: ShareMekaUnavailableReason;
    } & ShareMekaBindingIdentity);

export interface ShareMekaPreview {
  present: boolean;
  status: 'bound' | 'unavailable';
  projectId: string | null;
  roleId: string | null;
  legacyRole: XdtshareMekaLegacyRole | null;
  projectName: string | null;
  roleName: string | null;
  reason: 'none' | ShareMekaUnavailableReason;
}

export const NO_SHARE_MEKA_PREVIEW: ShareMekaPreview = {
  present: false,
  status: 'unavailable',
  projectId: null,
  roleId: null,
  legacyRole: null,
  projectName: null,
  roleName: null,
  reason: 'none',
};
