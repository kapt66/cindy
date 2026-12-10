import {
  hasProviderLogo as hasCatalogProviderLogo,
  CONNECTION_BRANDS, isConnectionBrand,
  isProviderLogoKind,
  PROVIDER_LOGO_PATHS,
  resolveProviderLogoKind,
  type ProviderLogoKind,
  type ProviderLogoRouting as CatalogProviderLogoRouting,
} from '@cindy/model-providers/branding';
import { MEKA_MANAGED_MODEL_PROVIDER_ID } from '../../../shared/meka-model-supply-action';

import { AnthropicMark } from './AnthropicMark';
import { OpenAISpectrumMark } from './OpenAISpectrumMark';
import { OpenAIMark } from './OpenAIMark';
import { XDIncMark } from './XDIncMark';
import { CindyMark } from './CindyMark';
import { MekaProviderMark } from './MekaProviderMark';

export { resolveProviderLogoKind };

export type ProviderLogoRouting = CatalogProviderLogoRouting & {
  readonly codex?: {
    readonly upstream: string;
    readonly authStrategy?: string;
    readonly wireProtocol?: string;
  };
};

function isMekaProviderLogo(providerId: string, routing?: ProviderLogoRouting): boolean {
  const codex = routing?.codex;
  return providerId === MEKA_MANAGED_MODEL_PROVIDER_ID && codex?.upstream === '' &&
    codex.authStrategy === 'api-key-header' && codex.wireProtocol === 'openai-responses';
}

export function hasProviderLogo(providerId: string, routing?: ProviderLogoRouting): boolean {
  return isMekaProviderLogo(providerId, routing) || hasCatalogProviderLogo(providerId, routing);
}

interface ProviderLogoMarkProps {
  providerId: string;
  routing?: ProviderLogoRouting;
  logoKind?: ProviderLogoKind;
  size?: number;
  className?: string;
}

export function ProviderLogoMark({
  providerId,
  routing,
  logoKind,
  size = 14,
  className,
}: ProviderLogoMarkProps) {
  if (isMekaProviderLogo(providerId, routing)) return <MekaProviderMark size={size} className={className} />;
  const selected = isProviderLogoKind(logoKind)
    ? logoKind
    : resolveProviderLogoKind(providerId, routing);
  const kind = isConnectionBrand(selected) ? CONNECTION_BRANDS[selected] : selected;
  if (!kind) return null;
  if (kind === 'anthropic') return <AnthropicMark size={size} className={className} />;
  if (kind === 'openai-spectrum') return <OpenAISpectrumMark size={size} className={className} />;
  if (kind === 'openai') return <OpenAIMark size={size} className={className} />;
  if (kind === 'cindy') return <CindyMark size={size} className={className} />;
  if (kind === 'xd') return <XDIncMark size={size} className={className} />;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
    >
      <path d={PROVIDER_LOGO_PATHS[kind]} fill="currentColor" />
    </svg>
  );
}
