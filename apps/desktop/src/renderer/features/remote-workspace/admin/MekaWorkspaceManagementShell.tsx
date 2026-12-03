import { useId, type ReactNode } from 'react';

import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';

export interface MekaWorkspaceManagementShellProps<MekaTab extends string> {
  readonly label: string;
  readonly header: ReactNode;
  readonly actions?: ReactNode;
  readonly afterHeader?: ReactNode;
  readonly tabs: readonly SegmentedOption<MekaTab>[];
  readonly active: MekaTab;
  readonly onSelect: (tab: MekaTab) => void;
  readonly body: ReactNode;
  readonly idPrefix?: string;
  readonly navigationTestId?: string;
}

export function MekaWorkspaceManagementShell<MekaTab extends string>({
  label, header, actions, afterHeader, tabs, active, onSelect, body, idPrefix, navigationTestId,
}: MekaWorkspaceManagementShellProps<MekaTab>) {
  const mekaGeneratedId = useId();
  const mekaPrefix = idPrefix ?? `meka-workspace-management-${mekaGeneratedId}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">
          <div className="min-w-0 flex-1">{header}</div>
          <div className="flex shrink-0 items-center gap-1.5 pr-2.5">{actions}</div>
        </div>
      ) : header}
      {afterHeader}
      <div
        data-testid={navigationTestId}
        className="flex shrink-0 items-center justify-start border-b border-[var(--border-default)] px-2.5 py-1.5"
      >
        <SegmentedControl
          value={active}
          options={tabs.map((tab) => ({
            ...tab,
            id: `${mekaPrefix}-${tab.value}`,
            'aria-controls': `${mekaPrefix}-panel-${tab.value}`,
          }))}
          onValueChange={onSelect}
          role="tablist"
          aria-label={label}
          className="w-max max-w-full"
        />
      </div>
      <div
        id={`${mekaPrefix}-panel-${active}`}
        role="tabpanel"
        aria-labelledby={`${mekaPrefix}-${active}`}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {body}
      </div>
    </div>
  );
}
