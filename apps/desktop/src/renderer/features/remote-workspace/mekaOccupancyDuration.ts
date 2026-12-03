export function mekaHasOccupancyStart(occupiedAt: number | null | undefined): occupiedAt is number {
  return typeof occupiedAt === 'number' && Number.isFinite(occupiedAt) && occupiedAt > 0;
}

export function formatMekaOccupancyDuration(occupiedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - occupiedAt) / 1_000));
  return [
    Math.floor(seconds / 3_600),
    Math.floor((seconds % 3_600) / 60),
    seconds % 60,
  ].map((part) => String(part).padStart(2, '0')).join(':');
}
