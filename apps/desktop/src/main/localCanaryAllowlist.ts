export const LOCAL_CANARY_USER_IDS = ['cmru3wofs00q8y701fkfhibkc'] as const;

const localCanaryUserIds = new Set<string>(LOCAL_CANARY_USER_IDS);

export function isCanaryUser(userId: string, serverIsCanary: boolean): boolean {
  return serverIsCanary || localCanaryUserIds.has(userId);
}
