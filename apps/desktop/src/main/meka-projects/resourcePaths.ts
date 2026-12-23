import path from 'node:path';

import { app } from 'electron';

export interface MekaResourceEnvironment {
  appIsPackaged: boolean;
  appPath: string;
  resourcesPath: string;
}

export function resolveMekaResourcesRoot(environment: MekaResourceEnvironment): string {
  const resourcesRoot = environment.appIsPackaged
    ? environment.resourcesPath
    : path.join(environment.appPath, 'resources');
  return path.join(resourcesRoot, 'meka');
}

export function bundledMekaResourcesRoot(): string {
  const appPath =
    typeof app?.getAppPath === 'function' ? app.getAppPath() : path.resolve(__dirname, '../../..');
  return resolveMekaResourcesRoot({
    appIsPackaged: app?.isPackaged === true,
    appPath,
    resourcesPath: process.resourcesPath,
  });
}

export function bundledMekaProjectsRoot(): string {
  return path.join(bundledMekaResourcesRoot(), 'projects');
}

export function bundledMekaRolesRoot(): string {
  return path.join(bundledMekaResourcesRoot(), 'roles');
}

export function bundledMekaSkillsRoot(): string {
  return path.join(bundledMekaResourcesRoot(), 'skills');
}

const CP437_HIGH_CHARS =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

const CP437_HIGH_TO_BYTE = new Map<string, number>(
  Array.from(CP437_HIGH_CHARS, (ch, index) => [ch, 0x80 + index]),
);

const GBK_DECODER = new TextDecoder('gb18030', { fatal: true });

function decodeSingleByteMojibakeAsGbk(
  name: string,
  mapHighChar: (ch: string) => number | undefined,
): string | null {
  let hasHighByte = false;
  const bytes: number[] = [];
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    const mapped = mapHighChar(ch);
    if (mapped === undefined) return null;
    hasHighByte = true;
    bytes.push(mapped);
  }
  if (!hasHighByte) return null;
  try {
    return GBK_DECODER.decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

export function findShadowedMojibakeDirectories(dirNames: readonly string[]): Set<string> {
  const siblings = new Set(dirNames);
  const shadowed = new Set<string>();
  for (const name of dirNames) {
    const cp437Decoded = decodeSingleByteMojibakeAsGbk(name, (ch) => CP437_HIGH_TO_BYTE.get(ch));
    if (cp437Decoded && cp437Decoded !== name && siblings.has(cp437Decoded)) {
      shadowed.add(name);
      continue;
    }
    const latin1Decoded = decodeSingleByteMojibakeAsGbk(name, (ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x80 && code <= 0xff ? code : undefined;
    });
    if (latin1Decoded && latin1Decoded !== name && siblings.has(latin1Decoded)) {
      shadowed.add(name);
    }
  }
  return shadowed;
}
