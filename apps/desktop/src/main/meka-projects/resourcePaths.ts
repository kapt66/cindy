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

const CP1252_80_TO_9F_TO_BYTE = new Map<string, number>([
  ['\u20ac', 0x80],
  ['\u201a', 0x82],
  ['\u0192', 0x83],
  ['\u201e', 0x84],
  ['\u2026', 0x85],
  ['\u2020', 0x86],
  ['\u2021', 0x87],
  ['\u02c6', 0x88],
  ['\u2030', 0x89],
  ['\u0160', 0x8a],
  ['\u2039', 0x8b],
  ['\u0152', 0x8c],
  ['\u017d', 0x8e],
  ['\u2018', 0x91],
  ['\u2019', 0x92],
  ['\u201c', 0x93],
  ['\u201d', 0x94],
  ['\u2022', 0x95],
  ['\u2013', 0x96],
  ['\u2014', 0x97],
  ['\u02dc', 0x98],
  ['\u2122', 0x99],
  ['\u0161', 0x9a],
  ['\u203a', 0x9b],
  ['\u0153', 0x9c],
  ['\u017e', 0x9e],
  ['\u0178', 0x9f],
]);

const SINGLE_BYTE_HIGH_MAPPERS: ReadonlyArray<(ch: string) => number | undefined> = [
  (ch) => CP437_HIGH_TO_BYTE.get(ch),
  (ch) => {
    const code = ch.charCodeAt(0);
    return code >= 0x80 && code <= 0xff ? code : undefined;
  },
  (ch) => {
    const cp1252 = CP1252_80_TO_9F_TO_BYTE.get(ch);
    if (cp1252 !== undefined) return cp1252;
    const code = ch.charCodeAt(0);
    return code >= 0x80 && code <= 0xff ? code : undefined;
  },
];

const MOJIBAKE_DECODERS: ReadonlyArray<TextDecoder> = [
  new TextDecoder('gb18030', { fatal: true }),
  new TextDecoder('utf-8', { fatal: true }),
];

function encodeSingleByteMojibake(
  name: string,
  mapHighChar: (ch: string) => number | undefined,
): Uint8Array | null {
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
  return hasHighByte ? Uint8Array.from(bytes) : null;
}

export function findShadowedMojibakeDirectories(dirNames: readonly string[]): Set<string> {
  const siblings = new Set(dirNames);
  const shadowed = new Set<string>();
  for (const name of dirNames) {
    let matched = false;
    for (const mapper of SINGLE_BYTE_HIGH_MAPPERS) {
      const bytes = encodeSingleByteMojibake(name, mapper);
      if (!bytes) continue;
      for (const decoder of MOJIBAKE_DECODERS) {
        try {
          const decoded = decoder.decode(bytes);
          if (decoded && decoded !== name && siblings.has(decoded)) {
            shadowed.add(name);
            matched = true;
            break;
          }
        } catch {
        }
      }
      if (matched) break;
    }
  }
  return shadowed;
}
