import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { MekaRemoteCommandOptions, MekaRemoteWorkspaceCommand } from './MekaRemoteTaskProvider';
import { useMekaRemoteCommand } from './useMekaRemoteCommand';

export function MekaRemoteCommandButton({
  command, options, children, disabled, ...props
}: Omit<ComponentProps<typeof Button>, 'onClick' | 'loading'> & {
  command: MekaRemoteWorkspaceCommand;
  options?: MekaRemoteCommandOptions;
}) {
  const { t } = useTranslation();
  const { available, loading, spec, run } = useMekaRemoteCommand(command, options);
  return (
    <Button {...props} disabled={!available || (disabled && !(loading && spec?.executionClass === 'long'))}
      loading={loading} allowWhileLoading={spec?.executionClass === 'long'} onClick={() => void run()}>
      {children ?? options?.title ?? t('mekaRemoteTask.commands.' + command.commandId.replaceAll('.', '_') + '.title', { defaultValue: spec?.titleZh ?? '' })}
    </Button>
  );
}
