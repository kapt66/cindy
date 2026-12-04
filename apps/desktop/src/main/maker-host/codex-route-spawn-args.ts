/**
 * codex-route-spawn-args —— 远端 Codex「显式 Provider」route 的 spawn `-c` 参数。
 *
 * 与 `buildCodexProxySpawnArgs`(网关装配)不同,这里的 base_url / 鉴权 / 额外 header 全部来自
 * Host 已 materialize 的 route(见 `remote-codex-route.ts`)。刻意只声明**一个** provider 块:
 * 远端 app-server 没有本地 loopback proxy 的按请求改写能力,`cindy_summary` / `cindy_codex` /
 * `cindy_openai` 这些网关/订阅身份在这里既不成立,也可能让 Codex 误判远端压缩语义。
 *
 * 密钥只经 bridge 首行 `env` 下发:
 *   - `apiKey` 对应 `env_key = "XDT_CODEX_ROUTE_API_KEY"`;
 *   - 其余 header 名 → 由 `env_http_headers` 指向生成的环境变量名,值同样只在 `env` 里。
 *
 * 因此本函数的返回值可以安全地放进 bridge 的 `extraArgs`(远端 `ps` 可见),但任何调用方都不
 * 得把密钥值追加进来。
 */

import { codexTomlString } from '../mcp-integrations/codexEnvironment.js';

/** 显式 Provider route 的 key 环境变量名;值只在 bridge `env` 里。 */
export const CODEX_ROUTE_API_KEY_ENV = 'XDT_CODEX_ROUTE_API_KEY';

/**
 * 远端 codex provider 的配置输入。与 `RemoteCodexRouteMaterial` 结构兼容,但这里只声明本函数
 * 真正消费的字段,避免共享 config 模块反向依赖 Host 的路由类型。
 */
export interface CodexRouteSpawnArgsInput {
  endpoint: string;
  /** 非密钥 header 的字面值。 */
  httpHeaders?: Readonly<Record<string, string>>;
  /** header 名 → 环境变量名(值由 bridge `env` 提供)。 */
  envHeaders?: Readonly<Record<string, string>>;
}

const ROUTE_PROVIDER_ID = 'cindy_gateway';

/** host-egress route 的 env_key 名；值只是让 Codex 有东西可送，**不是**凭证。 */
export const CODEX_EGRESS_API_KEY_ENV = 'XDT_CODEX_EGRESS_KEY';

/**
 * host-egress route 的 provider override：base_url 指向**远端 loopback** 上的
 * `mode=host-egress` 代理（`http://127.0.0.1:<port>/<handle>/v1`），鉴权用占位 key。
 *
 * 真正的订阅 token 由控制端在收到 framed request 后注入；远端 app-server 的 argv、
 * env、磁盘都不出现 token。`name` 不能是 "OpenAI"，否则 Codex 会对这条第三方
 * Responses 上游启用远端压缩（上游不支持）。
 */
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

/** header 名/值里的 CR/LF 会截断或注入额外 TOML 结构,统一压成单行空格。 */
function sanitizeHeaderText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * 构造 codex app-server 的 route provider override。参数形态与
 * `buildCodexProxySpawnArgs` 一致(`-c` + `key=value` 两个数组项),便于调用方直接拼接。
 */
export function buildCodexRouteSpawnArgs(route: CodexRouteSpawnArgsInput): string[] {
  const provider = ROUTE_PROVIDER_ID;
  const args = [
    '-c', 'features.code_mode_only=true',
    '-c', `model_provider="${provider}"`,
    // name 必须是 "Cindy Provider",不能是 "OpenAI":Codex 按 name 判断是否启用远端压缩,
    // 第三方 Responses 上游不实现该语义,错配会打断长会话。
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
  // 远端 app-server 的请求体由 Codex 直接发往上游,没有可解 zstd 的代理;显式关掉压缩。
  args.push('-c', 'features.enable_request_compression=false');
  return args;
}
