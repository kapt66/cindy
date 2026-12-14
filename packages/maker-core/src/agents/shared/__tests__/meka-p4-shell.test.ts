import { describe, expect, it } from 'vitest';
import { mekaP4ShellGuidance } from '../meka-p4-shell.js';

describe('Meka Perforce shell guidance', () => {
  it.each([
    ['Bash', 'p4 submit -c 42'],
    ['bash', 'cd Game && /bin/p4 shelve -c 42'],
    ['PowerShell', '& "C:\\Program Files\\Perforce\\p4.exe" info'],
    ['PowerShell', "Write-Output 'preflight'; p4.exe opened"],
    ['Bash', 'P4PORT=example.test:1666 p4 submit'],
    ['bash', 'env P4CLIENT=ws p4 shelve'],
    ['bash', "cd Game && P4CLIENT='work space' env P4PORT=example.test P4CONFIG= p4 opened"],
    ['Bash', 'env P4CONFIG=prefix"with space" ./bin/p4 diff'],
  ])('redirects a direct %s command', (tool, command) => {
    expect(mekaP4ShellGuidance(tool, { command })).toContain('meka_p4_request_review');
  });

  it.each(['pnpm build', './build.ps1', 'python build.py --provider p4', 'echo p4', 'git log --grep=p4',
    "echo 'example; p4 info'", 'env P4CLIENT=ws ./build.sh', 'P4CLIENT=p4 pnpm build', "echo 'env P4CLIENT=ws p4 shelve'"])(
    'keeps ordinary build and shell commands available for %s',
    command => { expect(mekaP4ShellGuidance('Bash', { command })).toBeUndefined(); },
  );
});
