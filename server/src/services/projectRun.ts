import { logger } from '../lib/logger';
import { ConflictError } from '../lib/errors';
import { NODE_LABEL, type NodeKind, type Project } from '../domain/types';
import { pruneProjectMedia, saveProject, tryGetProject } from './store';

/**
 * 进程内单项目生成锁 + 长任务提交合并。
 *
 * 生成节点在 LLM / TTS / 出图过程中会持有整份项目快照，结束时若直接 saveProject，
 * 会把期间用户对场景、其他节点的修改一起覆盖掉（旧快照复活）。这里约束两点：
 * 1. 同一项目同一时刻只允许一个生成任务，避免重复扣费与互相踩写；
 * 2. 长任务收尾只把「本次节点状态 + 自己的产物」合并回磁盘最新版本，
 *    节点版本被重置过（改场景 / 换角色 / 上游重新审批）就整批丢弃。
 *
 * 锁只在单进程内有效：多实例部署需要换成文件锁或数据库（见 DECISIONS）。
 */
type ActiveRun = { kind: NodeKind; startedAt: number };

const active = new Map<string, ActiveRun>();

export function beginRun(projectId: string, kind: NodeKind): void {
  const current = active.get(projectId);
  if (current) {
    throw new ConflictError(`项目正在生成「${NODE_LABEL[current.kind]}」，等它结束后再试`, 'PROJECT_BUSY');
  }
  active.set(projectId, { kind, startedAt: Date.now() });
}

export function endRun(projectId: string, kind: NodeKind): void {
  if (active.get(projectId)?.kind === kind) active.delete(projectId);
}

export function runningKind(projectId: string): NodeKind | null {
  return active.get(projectId)?.kind ?? null;
}

export function assertProjectIdle(projectId: string): void {
  const kind = runningKind(projectId);
  if (kind) throw new ConflictError(`项目正在生成「${NODE_LABEL[kind]}」，完成后再操作`, 'PROJECT_BUSY');
}

export type CommitResult = 'ok' | 'stale' | 'gone';

export function commitProjectRun(snapshot: Project, kind: NodeKind, expectedVersion: number): CommitResult {
  const fresh = tryGetProject(snapshot.id);
  if (!fresh) return 'gone';
  if (fresh.nodes[kind].version !== expectedVersion) {
    logger.warn('run discarded: node version changed', {
      projectId: snapshot.id,
      kind,
      expectedVersion,
      current: fresh.nodes[kind].version,
    });
    return 'stale';
  }
  fresh.nodes[kind] = snapshot.nodes[kind];
  if (kind === 'concept') fresh.concept = snapshot.concept;
  else if (kind === 'script') fresh.script = snapshot.script;
  else if (kind === 'storyboard') fresh.storyboard = snapshot.storyboard;
  else if (kind === 'voice') fresh.voice = snapshot.voice;
  else if (kind === 'video') fresh.video = snapshot.video;
  saveProject(fresh);
  pruneProjectMedia(fresh);
  return 'ok';
}
