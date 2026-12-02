import mekaProviderCompanion from '@/assets/meka-provider-companion.svg';

export function MekaProviderMark({ size, className }: { size: number; className?: string }) {
  return <img src={mekaProviderCompanion} width={size} height={size} className={className} alt="" draggable={false} />;
}
