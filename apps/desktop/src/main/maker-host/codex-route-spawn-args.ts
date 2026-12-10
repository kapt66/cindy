import { codexTomlString } from '../mcp-integrations/codexEnvironment.js';

export const CODEX_ROUTE_API_KEY_ENV = 'XDT_CODEX_ROUTE_API_KEY';

export interface CodexRouteSpawnArgsInput {
  endpoint: string;
  httpHeaders?: Readonly<Record<string, string>>;
  envHeaders?: Readonly<Record<string, string>>;
}

const ROUTE_PROVIDER_ID = 'cindy_gateway';

export const CODEX_EGRESS_API_KEY_ENV = 'XDT_CODEX_EGRESS_KEY';

export function buildCodexEgressSpawnArgs(endpoint: string): string[] {
  const provider = ROUTE_PROVIDER_ID;
  return [
    '-c', 'features.code_mode_only=true',
    '-c', `model_provider="${provider}"`,
    '-c', `model_providers.${provider}.name="Cindy Provider"`,
    '-c', `model_providers.${provider}.base_url=${codexTomlString(endpoint)}`,
    '-c', `model_providers.${provider}.wire_api="responses"`,
    '-c', `model_providers.${provider}.env_key="${CODEX_EGRESS_API_KEY_ENV}"`,
    '-c', `model_providers.${provider}.supports_websockets=false`,
    '-c', 'features.enable_request_compression=false',
  ];
}

function sanitizeHeaderText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function buildCodexRouteSpawnArgs(route: CodexRouteSpawnArgsInput): string[] {
  const provider = ROUTE_PROVIDER_ID;
  const args = [
    '-c', 'features.code_mode_only=true',
    '-c', `model_provider="${provider}"`,
    '-c', `model_providers.${provider}.name="Cindy Provider"`,
    '-c', `model_providers.${provider}.base_url=${codexTomlString(route.endpoint)}`,
    '-c', `model_providers.${provider}.wire_api="responses"`,
    '-c', `model_providers.${provider}.env_key="${CODEX_ROUTE_API_KEY_ENV}"`,
    '-c', `model_providers.${provider}.supports_websockets=false`,
  ];
  for (const [name, value] of Object.entries(route.httpHeaders ?? {})) {
    args.push(
      '-c',
      `model_providers.${provider}.http_headers.${codexTomlString(sanitizeHeaderText(name))}=${codexTomlString(sanitizeHeaderText(value))}`,
    );
  }
  for (const [name, envName] of Object.entries(route.envHeaders ?? {})) {
    args.push(
      '-c',
      `model_providers.${provider}.env_http_headers.${codexTomlString(sanitizeHeaderText(name))}=${codexTomlString(sanitizeHeaderText(envName))}`,
    );
  }
  args.push('-c', 'features.enable_request_compression=false');
  return args;
}
