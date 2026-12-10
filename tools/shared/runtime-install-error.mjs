export const RUNTIME_INSTALL_STAGES = Object.freeze(['download', 'promote']);

export function isRuntimeInstallStage(value) {
  return RUNTIME_INSTALL_STAGES.includes(value);
}

export class RuntimeInstallError extends Error {
  /**
   * @param {'download'|'promote'} stage
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(stage, message, { cause } = {}) {
    if (!isRuntimeInstallStage(stage)) {
      throw new Error(`Unknown runtime install stage: ${String(stage)}`);
    }
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'RuntimeInstallError';
    this.stage = stage;
    if (typeof cause?.code === 'string') this.code = cause.code;
  }
}

/**
 * 把任意错误标注成某个阶段。已经是本类错误时原样返回，避免多层包裹把真实阶段覆盖掉。
 * @param {'download'|'promote'} stage
 * @param {unknown} error
 */
export function asRuntimeInstallError(stage, error) {
  if (error instanceof RuntimeInstallError) return error;
  return new RuntimeInstallError(stage, `${stage} failed: ${describeErrorChain(error)}`, { cause: error });
}

export function runtimeInstallStageOf(error) {
  return isRuntimeInstallStage(error?.stage) ? error.stage : null;
}

export function describeErrorChain(error, { maxDepth = 4 } = {}) {
  const parts = [];
  let current = error;
  for (let depth = 0; current !== undefined && current !== null && depth < maxDepth; depth += 1) {
    const message = current instanceof Error ? current.message : String(current);
    const code = typeof current?.code === 'string' ? ` [${current.code}]` : '';
    parts.push(`${depth === 0 ? '' : 'caused by: '}${message}${code}`);
    current = current?.cause;
  }
  return parts.length > 0 ? parts.join(' | ') : String(error);
}
