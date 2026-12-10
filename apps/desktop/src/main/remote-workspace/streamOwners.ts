export interface PsbStreamOwnerRegistry {
  add(key: string, ownerId: number): boolean;
  remove(key: string, ownerId: number): boolean;
  owners(key: string): number[];
  removeOwner(ownerId: number): string[];
  size(): number;
  clear(): void;
}

export function createPsbStreamOwnerRegistry(): PsbStreamOwnerRegistry {
  const owners = new Map<string, Set<number>>();
  return {
    add(key, ownerId) {
      const current = owners.get(key);
      if (!current) {
        owners.set(key, new Set([ownerId]));
        return true;
      }
      current.add(ownerId);
      return false;
    },
    remove(key, ownerId) {
      const current = owners.get(key);
      if (!current) return false;
      current.delete(ownerId);
      if (current.size > 0) return false;
      owners.delete(key);
      return true;
    },
    owners(key) {
      return [...(owners.get(key) ?? [])];
    },
    removeOwner(ownerId) {
      const released: string[] = [];
      for (const [key, current] of owners) {
        if (!current.delete(ownerId)) continue;
        if (current.size === 0) {
          owners.delete(key);
          released.push(key);
        }
      }
      return released;
    },
    size() {
      return owners.size;
    },
    clear() {
      owners.clear();
    },
  };
}
