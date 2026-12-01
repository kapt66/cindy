export interface MekaSubmitScopeFile {
  id: string;
  path: string;
  selected: boolean;
  suggested: boolean;
  action?: string;
  changelist?: string;
}

export interface MekaSubmitScope {
  scopeToken: string;
  targetLabel: string;
  files: MekaSubmitScopeFile[];
  actions: {
    batchAction: string;
    back?: string;
    skip?: string;
    cancel?: string;
  };
}

export type MekaSubmitScopeIntent = 'continue' | 'back' | 'save';
