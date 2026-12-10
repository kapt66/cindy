import { createHash } from 'node:crypto';

import { isPsbProjectId, isPsbProjectRelativePath } from '../../shared/psb-remote-project.js';
import type { PsbRemoteProjectClient } from '../remote-workspace/projectClient.js';
import type { LocalServerSupervisorDeps } from './localServerSupervisor.js';

type ProjectApi = Pick<PsbRemoteProjectClient, 'getProjectBuild' | 'getProjectRuntimeContract' | 'streamProjectBuildArtifact'>;
const MAX_BYTES = 4 * 1024 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/u;
const COMMIT = /^[a-f0-9]{40}$/iu;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validFilePath(value: unknown): value is string {
  return isPsbProjectRelativePath(value) && !/[<>|"*?]/u.test(value) && value.split('/').every(part =>
    !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part));
}

function mapArtifactReadErrors(response: Response, signal: AbortSignal): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (cause) {
        if (!cancelled) {
          reader.releaseLock();
          controller.error(signal.aborted ? signal.reason : new Error('产物下载中断，可重试', { cause }));
        }
        return;
      }
      if (cancelled) return;
      if (chunk.done) {
        reader.releaseLock();
        controller.close();
      } else {
        controller.enqueue(chunk.value);
      }
    },
    async cancel(reason) {
      cancelled = true;
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    },
  }, { highWaterMark: 0 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function createPsbLocalServerSource(projects: ProjectApi, assertCurrent: () => void):
  Pick<LocalServerSupervisorDeps, 'getArtifact' | 'getBuildMetadata' | 'getRuntimeContract' | 'downloadArtifact'> {
  const call = async <T>(operation: () => Promise<T>): Promise<T> => {
    assertCurrent();
    const result = await operation();
    assertCurrent();
    return result;
  };
  const task = async (instanceId: string, taskId: string) => {
    if (!isPsbProjectId(instanceId) || !isPsbProjectId(taskId)) throw new Error('远程项目或构建标识无效');
    const build = await call(() => projects.getProjectBuild(instanceId, taskId));
    if (build.id !== taskId || build.projectInstanceId !== instanceId ||
        (build.status !== 'completed' && build.status !== 'artifact_ready')) {
      throw new Error('远程构建尚未就绪或任务身份不匹配');
    }
    return build;
  };
  return {
    async getRuntimeContract(instanceId) {
      if (!isPsbProjectId(instanceId)) throw new Error('远程项目标识无效');
      const envelope = record(await call(() => projects.getProjectRuntimeContract(instanceId)));
      const contract = record(envelope?.runtimeContract);
      if (!contract || contract.apiVersion !== 1 || !record(contract.build) || !record(contract.run)) {
        throw new Error('远程项目模板未配置本地运行契约');
      }
      return contract;
    },
    async getArtifact(instanceId, taskId) {
      const build = await task(instanceId, taskId);
      if (!Array.isArray(build.artifacts) || !build.artifacts.length || build.artifacts.length > 4096) {
        throw new Error('远程构建没有可用的产物清单');
      }
      let size = 0;
      let expiresAt = Infinity;
      const paths = new Set<string>();
      const now = Date.now();
      const files = build.artifacts.map(entry => {
        const file = record(entry);
        if (!file || !validFilePath(file.path) || typeof file.size !== 'number' || !Number.isSafeInteger(file.size) ||
            file.size < 0 || typeof file.sha256 !== 'string' || !SHA256.test(file.sha256) ||
            typeof file.expiresAt !== 'number' || !Number.isSafeInteger(file.expiresAt) || file.expiresAt <= now) {
          throw new Error('远程构建产物清单无效或已过期');
        }
        const key = file.path.toLowerCase();
        if (paths.has(key)) throw new Error('远程构建产物路径重复');
        paths.add(key);
        size += file.size;
        expiresAt = Math.min(expiresAt, file.expiresAt);
        if (size > MAX_BYTES) throw new Error('远程构建产物超出大小限制');
        return { path: file.path, size: file.size, sha256: file.sha256 };
      });
      const sha256 = createHash('sha256').update(files.slice().sort((a, b) => a.path.localeCompare(b.path))
        .map(file => `${file.path}\0${file.sha256}\0${file.size}`).join('\n')).digest('hex');
      return { taskId, artifact: { fileName: 'psb-build', size, expiresAt, sha256, files } };
    },
    async getBuildMetadata(instanceId, taskId) {
      const build = await task(instanceId, taskId);
      const builtAt = build.finishedAt ?? build.createdAt;
      if (!Number.isSafeInteger(builtAt) || Number(builtAt) <= 0 ||
          typeof build.resolvedCommitSha !== 'string' || !COMMIT.test(build.resolvedCommitSha)) {
        throw new Error('远程构建缺少有效的提交或时间');
      }
      return {
        taskId, builtAt: Number(builtAt), commitSha: build.resolvedCommitSha,
        ...(typeof build.sourceRef === 'string' ? { sourceRef: build.sourceRef.slice(0, 4096) } : {}),
      };
    },
    async downloadArtifact(instanceId, taskId, relativePath, signal) {
      if (!isPsbProjectId(instanceId) || !isPsbProjectId(taskId) || !validFilePath(relativePath)) {
        throw new Error('远程构建产物路径无效');
      }
      assertCurrent();
      signal.throwIfAborted();
      const response = await projects.streamProjectBuildArtifact(instanceId, taskId, relativePath, signal).catch(() => {
        signal.throwIfAborted();
        assertCurrent();
        throw new Error('远程构建产物下载失败');
      });
      try {
        assertCurrent();
        signal.throwIfAborted();
        return mapArtifactReadErrors(response, signal);
      } catch (error) {
        void response.body?.cancel().catch(() => undefined);
        throw error;
      }
    },
  };
}
