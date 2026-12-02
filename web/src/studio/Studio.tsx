import { useEffect } from 'react';
import { NODE_LABEL, NODE_ORDER } from '@server/domain/types';
import { bootstrap, generateAll, getState, openProject, setState, toast, useStudio } from '../store';
import { Button, StatusChip } from '../ui/common';
import { FlowCanvas } from './FlowCanvas';
import { StoryboardView } from './StoryboardView';
import { Player } from '../engine/Player';
import { SettingsPanel } from '../settings/SettingsPanel';
import {
  AddNodePanel, AssetsPanel, EditorPanel, EditorView,
  LeftRail, NodeListPanel, ProjectPanel,
} from './LeftPanels';

const GENERATIVE_DONE = (project: ReturnType<typeof getState>['project']) =>
  project ? ['concept', 'script', 'storyboard', 'voice'].every((k) => project.nodes[k as keyof typeof project.nodes]?.status === 'approved') : false;

export function Studio() {
  const ready = useStudio((s) => s.ready);
  const project = useStudio((s) => s.project);
  const settings = useStudio((s) => s.settings);
  const playerOpen = useStudio((s) => s.playerOpen);
  const settingsOpen = useStudio((s) => s.settingsOpen);
  const viewMode = useStudio((s) => s.viewMode);
  const leftPanel = useStudio((s) => s.leftPanel);
  const toasts = useStudio((s) => s.toasts);
  const allRun = useStudio((s) => s.allRun);

  useEffect(() => {
    bootstrap().then(async () => {
      const first = getState().projects[0];
      if (first) await openProject(first.id);
      const params = new URLSearchParams(window.location.search);
      if (params.has('player')) setState({ playerOpen: true });
      if (params.has('settings')) setState({ settingsOpen: true });
      const view = params.get('view');
      if (view === 'storyboard' || view === 'editor') setState({ viewMode: view });
      if (view === 'editor') setState({ leftPanel: 'editor' });
      const panel = params.get('panel');
      if (panel === 'projects' || panel === 'nodes' || panel === 'assets' || panel === 'add' || panel === 'editor') {
        setState({ leftPanel: panel });
      }
      const dialog = params.get('new');
      if (dialog === 'project' || dialog === 'canvas') setState({ leftPanel: 'projects', newDialog: dialog });
    }).catch((error) => toast(`启动失败：${String(error)}`));
  }, []);

  const done = GENERATIVE_DONE(project);
  const generating = Boolean(allRun?.running);
  const progress = allRun ? `${Math.min(allRun.done + 1, allRun.total)}/${allRun.total}` : '';
  const currentLabel = allRun?.current ? NODE_LABEL[allRun.current] : '';

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-brand">
          <span className="brand-mark">TV</span>
          <div>
            <h1>languageTV</h1>
            <p>外语对话视频工作台 · 无限画布 · 全能生成</p>
          </div>
        </div>
        <div className="header-right">
          <span className={`badge ${settings?.llm.configured ? 'badge-ok' : 'badge-warn'}`}>
            {settings?.llm.configured
              ? `${settings.llmRoutes.length} 条线路 · ${settings.llmRoutes.find((r) => r.enabled)?.model ?? settings.llm.model}`
              : '模型未配置'}
          </span>
          <Button kind="ghost" onClick={() => setState({ settingsOpen: true })}>设置</Button>
        </div>
      </header>

      <div className="app-body">
        <LeftRail />
        <aside className="sidebar">
          {leftPanel === 'projects' && <ProjectPanel />}
          {leftPanel === 'nodes' && <NodeListPanel />}
          {leftPanel === 'assets' && <AssetsPanel />}
          {leftPanel === 'add' && <AddNodePanel />}
          {leftPanel === 'editor' && <EditorPanel />}
        </aside>

        <main className="canvas-area">
          {ready && project && (
            <div className="view-switch">
              <div className="view-switch-tabs">
                <button className={viewMode === 'canvas' ? 'active' : ''} onClick={() => setState({ viewMode: 'canvas' })}>◇ 无限画布</button>
                <button className={viewMode === 'storyboard' ? 'active' : ''} onClick={() => setState({ viewMode: 'storyboard' })}>▤ 故事板</button>
                <button className={viewMode === 'editor' ? 'active' : ''} onClick={() => setState({ viewMode: 'editor' })}>✂ 剪辑器</button>
              </div>
              <span className="view-switch-note">
                <span className={`project-kind ${project.kind === 'canvas' ? 'is-canvas' : ''}`}>{project.kind === 'canvas' ? '画布' : '项目'}</span>
                {project.title}
              </span>
              <button
                className={`allrun-btn ${generating ? 'running' : ''} ${done ? 'done' : ''}`}
                disabled={generating}
                onClick={() => void generateAll()}
                title={done ? '全部节点已完成，点击从头重跑' : '从第一个未完成节点开始，一键跑完概念→脚本→分镜→配音'}
              >
                {generating ? `⚡ 生成中 ${progress}${currentLabel ? ` · ${currentLabel}` : ''}` : done ? '⚡ 重新全能生成' : '⚡ 全能生成'}
              </button>
            </div>
          )}
          {!ready && <div className="loading">正在加载工作台…</div>}
          {ready && !project && (
            <div className="empty-state create-empty">
              <h2>开始一条新的对话视频</h2>
              <p className="muted">新建项目会带着场景描述开始；新建画布则是空白工作区，场景自己填。</p>
              <div className="row" style={{ justifyContent: 'center' }}>
                <Button kind="primary" onClick={() => setState({ leftPanel: 'projects', newDialog: 'project' })}>＋ 新建项目</Button>
                <Button onClick={() => setState({ leftPanel: 'projects', newDialog: 'canvas' })}>⬚ 新建画布</Button>
              </div>
            </div>
          )}
          {ready && project && viewMode === 'canvas' && <div className="canvas-fill"><FlowCanvas /></div>}
          {ready && project && viewMode === 'storyboard' && <StoryboardView />}
          {ready && project && viewMode === 'editor' && <EditorView />}
        </main>

        <aside className="inspector">
          <div className="sidebar-head">
            <span className="workspace-tag">Copilot / 协同</span>
          </div>
          <h2>流程进度</h2>
          {NODE_ORDER.map((kind) => (
            <div className="inspector-row" key={kind}>
              <span>{NODE_LABEL[kind]}</span>
              {kind === 'scene'
                ? <span className={`mini-state ${project?.scene.prompt ? 'ok' : ''}`}>{project?.scene.prompt ? '已填写' : '待填写'}</span>
                : <StatusChip status={project?.nodes[kind]?.status ?? 'idle'} />}
            </div>
          ))}
          {project && (
            <>
              {allRun?.error && <div className="inline-error">全能生成中断：{allRun.error}</div>}
              <h2>当前场景</h2>
              <p className="scene-quote">{project.scene.prompt || '（还没写场景，点画布第 01 步填写）'}</p>
              <p className="muted tiny">{project.language.toUpperCase()} · {project.scene.level}</p>
              <h2>提示</h2>
              <ul className="tips">
                <li>顶部「⚡ 全能生成」会从第一个未完成节点开始，一路跑完并自动采用。</li>
                <li>想逐步打磨就逐个节点点「开始推理」，每个节点都能带反馈重跑。</li>
                <li>左侧「⇄ 新建画布」可开一张空白画布，场景由你自己补。</li>
                <li>配音需要先在「设置」中配置 Edge TTS；未配置时用浏览器语音兜底。</li>
              </ul>
            </>
          )}
        </aside>
      </div>

      {playerOpen && project && <Player onClose={() => setState({ playerOpen: false })} />}
      {settingsOpen && <SettingsPanel />}
      <div className="toast-stack">
        {toasts.map((text, index) => <div className="toast" key={`${index}-${text}`}>{text}</div>)}
      </div>
    </div>
  );
}
