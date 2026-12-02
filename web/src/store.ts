import { useSyncExternalStore } from 'react';
import type { NodeKind, Project, Shot, Turn, VoiceLine } from '@server/domain/types';
import { api, runNode } from './api';

export interface TimelineItem {
  turn: Turn;
  shot: Shot | null;
  audio: VoiceLine | null;
  /**
   * 剪辑器里这句的「画面停留倍率」。只影响画面占多久，**不改音频速度**：
   * 以前是把 durationMs 乘上倍率，导出时再按「记录时长与实际时长之比」给音频变速，
   * 而 Web Audio 变速必然变调（浏览器 <audio> 播放默认保音高，所以预览听不出来、导出才变调）。
   */
  holdScale?: number;
}
export type Catalog = Awaited<ReturnType<typeof api.catalog>>;
export type LeftPanel = 'projects' | 'nodes' | 'assets' | 'add' | 'editor';
export type ProjectSummary = Pick<Project, 'id' | 'title' | 'language' | 'kind' | 'updatedAt'>;

/** 用户在画布上追加的节点（备注 / 素材占位），按 projectId 持久化到 localStorage */
export interface ExtraNode {
  id: string;
  type: 'note' | 'image' | 'audio' | 'script';
  title: string;
  text: string;
  x: number;
  y: number;
}

/** 剪辑器对时间轴的改动：片段启用状态与顺序 */
export interface EditState {
  order: string[];      // turnId 顺序
  disabled: string[];   // 被停用的 turnId
  durationScale: Record<string, number>; // turnId -> 时长倍率 0.5~2
}

/** 全能生成进度：current 为正在跑的节点，done 为已完成数量 */
export interface AllRunState {
  running: boolean;
  current: NodeKind | null;
  done: number;
  total: number;
  error?: string;
}

export interface StudioState {
  catalog: Catalog | null;
  settings: Awaited<ReturnType<typeof api.settings>> | null;
  projects: ProjectSummary[];
  project: Project | null;
  timeline: TimelineItem[];
  busyNode: NodeKind | null;
  allRun: AllRunState | null;
  playerOpen: boolean;
  settingsOpen: boolean;
  viewMode: 'canvas' | 'storyboard' | 'editor';
  leftPanel: LeftPanel;
  focusNode: NodeKind | null;
  extraNodes: ExtraNode[];
  edit: EditState;
  newDialog: 'project' | 'canvas' | null;
  toasts: string[];
  ready: boolean;
}

const EMPTY_EDIT: EditState = { order: [], disabled: [], durationScale: {} };
const extraKey = (id: string) => `languageTV:extra:${id}`;
const editKey = (id: string) => `languageTV:edit:${id}`;

function loadExtra(projectId?: string): ExtraNode[] {
  if (!projectId) return [];
  try { return JSON.parse(localStorage.getItem(extraKey(projectId)) ?? '[]') as ExtraNode[]; } catch { return []; }
}
function loadEdit(projectId?: string): EditState {
  if (!projectId) return { ...EMPTY_EDIT };
  try {
    const parsed = JSON.parse(localStorage.getItem(editKey(projectId)) ?? '{}') as Partial<EditState>;
    return { order: parsed.order ?? [], disabled: parsed.disabled ?? [], durationScale: parsed.durationScale ?? {} };
  } catch { return { ...EMPTY_EDIT }; }
}

let state: StudioState = {
  catalog: null, settings: null, projects: [], project: null, timeline: [],
  busyNode: null, allRun: null, playerOpen: false, settingsOpen: false, viewMode: 'canvas',
  leftPanel: 'projects', focusNode: null, extraNodes: [], edit: { ...EMPTY_EDIT },
  newDialog: null, toasts: [], ready: false,
};

const listeners = new Set<() => void>();
export function setState(patch: Partial<StudioState>) {
  state = { ...state, ...patch };
  const projectId = state.project?.id;
  if (patch.extraNodes && projectId) localStorage.setItem(extraKey(projectId), JSON.stringify(patch.extraNodes));
  if (patch.edit && projectId) localStorage.setItem(editKey(projectId), JSON.stringify(patch.edit));
  listeners.forEach((fn) => fn());
}
export function useStudio<T>(selector: (state: StudioState) => T): T {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    () => selector(state),
  );
}
export function getState(): StudioState { return state; }

export function toast(message: string) {
  setState({ toasts: [...state.toasts, message] });
  setTimeout(() => setState({ toasts: state.toasts.slice(1) }), 4500);
}

export async function bootstrap() {
  const [catalog, settings, projects] = await Promise.all([api.catalog(), api.settings(), api.projects()]);
  setState({ catalog, settings, projects: projects.projects as ProjectSummary[], ready: true });
}

export async function refreshProjects() {
  const list = await api.projects();
  setState({ projects: list.projects as ProjectSummary[] });
}

export async function openProject(id: string) {
  const [{ project }, timeline] = await Promise.all([api.project(id), api.timeline(id)]);
  // 画布级隔离：切换项目时载入该项目自己的附加节点与剪辑状态
  setState({
    project, timeline: timeline.timeline as TimelineItem[],
    playerOpen: false, focusNode: null, allRun: null, busyNode: null,
    extraNodes: loadExtra(id), edit: loadEdit(id),
  });
}

export async function refreshProject() {
  const id = state.project?.id;
  if (!id) return;
  const [{ project }, timeline] = await Promise.all([api.project(id), api.timeline(id)]);
  setState({ project, timeline: timeline.timeline as TimelineItem[] });
}

/** 新建项目或空白画布，创建后立刻打开 */
export async function createProject(input: {
  title?: string; language: string; level: string; prompt?: string; kind: 'project' | 'canvas';
}): Promise<string> {
  const { project } = await api.createProject(input);
  await refreshProjects();
  // 新画布从干净状态开始，不继承任何旧剪辑
  localStorage.removeItem(extraKey(project.id));
  localStorage.removeItem(editKey(project.id));
  await openProject(project.id);
  setState({ leftPanel: 'projects', viewMode: 'canvas', newDialog: null });
  return project.id;
}

/** 按剪辑器的顺序/启用状态整理时间轴，播放器消费这份结果 */
export function editedTimeline(items: TimelineItem[], edit: EditState): TimelineItem[] {
  if (!items.length) return [];
  const byId = new Map(items.map((item) => [item.turn.id, item]));
  const disabled = new Set(edit.disabled);
  const ordered: TimelineItem[] = [];
  for (const id of edit.order) { const item = byId.get(id); if (item && !disabled.has(id)) ordered.push(item); }
  for (const item of items) if (!edit.order.includes(item.turn.id) && !disabled.has(item.turn.id)) ordered.push(item);
  return ordered.map((item) => {
    const scale = edit.durationScale[item.turn.id];
    if (!scale || scale === 1 || !item.audio) return item;
    // 只记「画面停留倍率」，不动 durationMs：durationMs 是音频的真实长度，
    // 拿它去乘倍率会让导出环节误以为需要给音频变速，一变速就变调
    return { ...item, holdScale: scale };
  });
}

/** 在 store 里执行一个生成节点：推理流实时打到节点卡片上 */
export async function runNodeInStore(
  kind: NodeKind,
  feedback?: string,
  assignments?: Record<string, string>,
): Promise<void> {
  const id = state.project?.id;
  if (!id) return;
  const patch = (fn: (node: NonNullable<StudioState['project']>['nodes'][NodeKind]) => void) => {
    const current = getState().project;
    if (!current) return;
    fn(current.nodes[kind]);
    setState({ project: { ...current } });
  };
  setState({ busyNode: kind });
  patch((node) => { node.status = 'running'; node.reasoning = ''; node.error = undefined; });
  try {
    await runNode(id, kind, feedback, (event) => {
      if (event.type === 'delta') patch((node) => { node.reasoning = (node.reasoning ?? '') + event.text; });
      if (event.type === 'status') patch((node) => { node.status = event.status; });
    }, assignments);
    await refreshProject();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    patch((node) => { node.status = 'failed'; node.error = message; });
    throw error;
  } finally {
    setState({ busyNode: null });
  }
}

const PIPELINE: NodeKind[] = ['concept', 'script', 'storyboard', 'voice'];

/**
 * 全能生成：从第一个未完成的节点开始，顺序跑完 概念 → 脚本 → 分镜 → 配音，
 * 每一步自动采用默认方案；跑完直接打开播放器。中途失败会停在失败节点。
 */
export async function generateAll(): Promise<void> {
  const current = state.project;
  if (!current) { toast('先新建或打开一个项目'); return; }
  if (!current.scene.prompt.trim()) {
    toast('这个画布还没有场景描述，先在第 01 步写清楚想生成的对话');
    setState({ viewMode: 'canvas', focusNode: 'scene' });
    return;
  }
  if (state.allRun?.running) return;

  // 全部已通过则从头重跑；否则从第一个未完成节点接着跑
  const firstPending = PIPELINE.findIndex((kind) => state.project?.nodes[kind]?.status !== 'approved');
  const start = firstPending < 0 ? 0 : firstPending;

  setState({ allRun: { running: true, current: null, done: start, total: PIPELINE.length }, viewMode: 'canvas' });
  try {
    for (let i = start; i < PIPELINE.length; i += 1) {
      const kind = PIPELINE[i];
      setState({ allRun: { running: true, current: kind, done: i, total: PIPELINE.length }, focusNode: kind });
      await runNodeInStore(kind);
      const project = getState().project;
      if (!project) throw new Error('项目状态丢失');
      const node = project.nodes[kind];
      if (node.status === 'failed') throw new Error(node.error || `${kind} 节点失败`);
      // 自动采用：创意选第一个方向，其余直接批准
      if (node.status === 'awaiting') {
        await api.decide(project.id, kind, { optionId: kind === 'concept' ? 'alt:0' : 'approve' });
        await refreshProject();
      }
    }
    setState({ allRun: { running: false, current: null, done: PIPELINE.length, total: PIPELINE.length }, focusNode: null });
    toast('全能生成完成，已打开播放器');
    setState({ playerOpen: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setState({ allRun: { running: false, current: null, done: 0, total: PIPELINE.length, error: message } });
    toast(`全能生成中断：${message}`);
  }
}
