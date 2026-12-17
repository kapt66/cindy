import { z } from 'zod';

const inspectActions = ['status', 'list', 'doctor', 'editors', 'projects', 'releases', 'env', 'license', 'diagnose', 'logs', 'changelog', 'templates', 'command'] as const;
const executeActions = ['command', 'build', 'test', 'run', 'open', 'install', 'install-modules', 'pipeline'] as const;
const inspect = new Set<string>(inspectActions);
const execute = new Set<string>(executeActions);
const options = {
  arguments: z.array(z.string().max(2048).refine(value => !value.includes('\0') &&
    !/^--(?:proxy|runtime(?:-path)?|detach)(?:=|$)/iu.test(value), 'Reserved Unity argument')).max(63).optional(),
  projectPath: z.string().min(1).max(4096).refine(value => !/[\p{Cc}]/u.test(value)).optional(),
  format: z.enum(['json', 'ndjson']).optional(),
  timeoutMs: z.int().min(1).max(900_000).default(300_000),
};
export const mekaUnityTool = {
  description: 'Inspect or operate Unity in this task workspace. Use inspect for read-only operations and execute for explicitly requested Editor or build actions.',
  schema: z.strictObject({
    mode: z.enum(['inspect', 'execute']),
    action: z.enum([...new Set([...inspectActions, ...executeActions])]).describe(
      'Inspect: ' + inspectActions.join(', ') + '. Execute: ' + executeActions.join(', ') + '.'),
    ...options,
  }).superRefine(({ mode, action }, ctx) => {
    if (!(mode === 'inspect' ? inspect : execute).has(action)) {
      ctx.addIssue({ code: 'custom', path: ['action'], message: 'This action is unavailable in the selected mode' });
    }
  }),
};
export type MekaUnityInput = z.output<typeof mekaUnityTool.schema>;
