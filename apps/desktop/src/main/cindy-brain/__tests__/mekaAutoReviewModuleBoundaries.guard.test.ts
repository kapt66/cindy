import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('keeps the scheduler and maker IPC entry points out of Cindy Brain module evaluation', () => {
  const source = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest);
  const imports = ast.statements.flatMap(statement => {
    if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly &&
      ts.isStringLiteral(statement.moduleSpecifier)) return [statement.moduleSpecifier.text];
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly &&
      statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) return [statement.moduleSpecifier.text];
    return [];
  });
  expect(imports.filter(specifier =>
    /(?:^|\/)scheduler-host(?:\/index(?:\.desktop)?(?:\.[cm]?[jt]s)?)?$|(?:^|\/)maker-ipc\/register(?:\.[cm]?[jt]s)?$|(?:^|\/)mekaAutomationReadinessIpc(?:\.[cm]?[jt]s)?$/u.test(specifier),
  )).toEqual([]);
});

it('keeps the quick setup bridge independent of Electron bootstrap and route admission', () => {
  const source = readFileSync(new URL('../mekaAutoReviewQuickSetupBridge.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('mekaAutoReviewQuickSetupBridge.ts', source, ts.ScriptTarget.Latest);
  const dependencies = ast.statements.flatMap(statement => ts.isImportDeclaration(statement) &&
    ts.isStringLiteral(statement.moduleSpecifier) ? [statement.moduleSpecifier.text] : []);
  expect(dependencies).toEqual(['node:crypto', 'zod', '../../shared/meka-automation-readiness.js']);
});
