export interface UploadRecord {
  ts: string;
  level: string;
  src: 'main' | 'proxy';
  scope: string;
  msg: string;
}

export interface ParsedRecord extends UploadRecord {
  tsMs: number;
}

export interface CollectStats {
  filesRead: number;
  bytesRead: number;
  linesScanned: number;
  kept: number;
  droppedBySource: number;
  droppedByCap: number;
  filesSkippedLegacyFormat: number;
  mainFilesStoppedAtViolation: number;
  lookbackDays: number;
}

export interface CollectResult {
  records: UploadRecord[];
  stats: CollectStats;
  coveredAnchors: number[];
}

