export function mekaP4ShellGuidance(tool: string, input: unknown): string | undefined {
  if (!/^(?:bash|powershell|pwsh)$/iu.test(tool) || !input || typeof input !== 'object') return;
  const command = (input as { command?: unknown }).command;
  if (typeof command !== 'string') return;
  const executable = /^[ \t]*&?[ \t]*(?:[A-Za-z_]\w*=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'|;&])*[ \t]+)*(?:(?:command|exec|env)[ \t]+(?:[A-Za-z_]\w*=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'|;&])*[ \t]+)*)?(?:"(?:[^"\r\n]*[\\/])?p4(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?p4(?:\.exe)?'|(?:[^\s;|&]*[\\/])?p4(?:\.exe)?)(?=\s|$)/iu;
  const guidance = 'Use meka_p4_exec for Perforce operations or meka_p4_request_review to shelve and request review.';
  if (executable.test(command)) return guidance;
  let quote = '';
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if ((char === '\\' && /^bash$/iu.test(tool) && quote !== "'") || (char === String.fromCharCode(96) && !/^bash$/iu.test(tool))) {
      index++;
    } else if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/[;\n|&]/u.test(char) && executable.test(command.slice(index + 1))) {
      return guidance;
    }
  }
}
