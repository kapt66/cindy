export type PluginMarketSurfaceApi = Pick<
  Window['electronAPI']['pluginMarket'],
  'snapshot' | 'detail' | 'uninstall' | 'markLocalInstall'
>;

export type PluginMarketSurface = 'plugins' | 'meka';

interface PluginMarketChannels {
  pluginMarket: PluginMarketSurfaceApi;
  mekaPluginMarket: PluginMarketSurfaceApi;
}

export function pluginMarketApiForSurface(
  surface: PluginMarketSurface,
  channels: PluginMarketChannels,
): PluginMarketSurfaceApi {
  return surface === 'meka' ? channels.mekaPluginMarket : channels.pluginMarket;
}
