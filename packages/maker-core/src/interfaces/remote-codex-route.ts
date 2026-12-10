import type { AgentCredentialMode } from './auth-adapter.js';

export interface RemoteCodexRouteHandle {
  routeKey: string;
  credentialMode: Extract<AgentCredentialMode, 'gateway-key' | 'provider-oauth'>;
  mekaExactModel?: true;
  expiresAt?: number;
}

export interface RemoteCodexRouteInput {
  remoteHostId: string;
  sessionId?: string;
  providerId?: string | null;
  model: string;
  mekaSelectedEffort?: string;
}
