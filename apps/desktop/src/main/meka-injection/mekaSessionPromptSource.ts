import type { MekaSessionPromptReader } from './mekaInjectionTypes.js';

let registered: MekaSessionPromptReader | undefined;

export function registerMekaSessionPromptSource(reader: MekaSessionPromptReader | undefined): void {
  registered = reader;
}
export function getMekaSessionPromptSource(): MekaSessionPromptReader | undefined {
  return registered;
}
