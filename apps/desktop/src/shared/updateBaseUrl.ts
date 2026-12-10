export interface UpdateBaseUrlSources {
  environmentOverride?: string;
  endpointCdnBaseUrl?: string;
  endpointManifestBaseUrl?: string;
}

export function resolveUpdateBaseUrl(sources: UpdateBaseUrlSources): string {
  return (
    sources.environmentOverride?.trim().replace(/\/+$/, '') ||
    sources.endpointCdnBaseUrl?.trim().replace(/\/+$/, '') ||
    sources.endpointManifestBaseUrl?.trim().replace(/\/+$/, '') ||
    ''
  );
}
