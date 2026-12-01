export function getMekaSubmitScopeDefaultLayout(fileCount: number): 'flat' | 'folders' {
  return fileCount <= 12 ? 'flat' : 'folders';
}

export function getMekaSubmitScopeTreeIndent(depth: number): number {
  return Math.max(0, depth) * 16;
}
