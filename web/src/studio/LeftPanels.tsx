import { useEffect, useRef, useState } from 'react';
import { NODE_LABEL, NODE_ORDER, type NodeKind } from '@server/domain/types';
import { createProject, openProject, refreshProject, setState, toast, useStudio, type ExtraNode, type LeftPanel } from '../store';
import { renderPresetAvatar, renderStill } from '../engine/scene2d';
import { Button, StatusChip } from '../ui/common';
import { api } from '../api';

const PANELS: Array<{ id: LeftPanel; icon: string; label: string }> = [
  { id: 'projects', icon: '▦', label: '项目' },
  { id: 'nodes', icon: '◈', label: '节点列表' },
  { id: 'assets', icon: '▣', label: '资产库' },
  { id: 'add', icon: '＋', label: '添加节点' },
  { id: 'editor', icon: '✂', label: '剪辑器' },
];
export function LeftRail() {
  const current = useStudio((s) => s.leftPanel);
  return (
    <nav className="left-rail" aria-label="工作区面板">
      {PANELS.map((p) => (
        <button key={p.id} className={current === p.id ? 'active' : ''} onClick={() => setState({ leftPanel: p.id })} title={p.label}>
          <span className="rail-icon">{p.icon}</span>
          <span className="rail-label">{p.label}</span>
        </button>
      ))}
    </nav>
  );
}

/** 节点列表：显示状态与版本，点击聚焦画布节点 */
export function NodeListPanel() {
  const project = useStudio((s) => s.project);
  const focusNode = useStudio((s) => s.focusNode);
  return (
    <div className="panel-body">
      <div className="sidebar-head"><span className="workspace-tag">Nodes / 节点列表</span></div>
      <p className="muted tiny">点击节点可在画布上定位。灰色节点尚未开始，青蓝色为待决策。</p>
      <div className="node-list">
        {NODE_ORDER.map((kind, i) => {
          const node = project?.nodes[kind];
          return (
            <button key={kind} className={`node-list-row ${focusNode === kind ? 'focused' : ''}`} onClick={() => setState({ viewMode: 'canvas', focusNode: kind })}>
              <span className="node-list-no">{String(i + 1).padStart(2, '0')}</span>
              <span className="node-list-main">
                <strong>{NODE_LABEL[kind]}</strong>
                <small>v{node?.version ?? 0} · {node?.model || '未运行'}</small>
              </span>
              <StatusChip status={node?.status ?? 'idle'} />
            </button>
          );
        })}
      </div>
      {project && <p className="muted tiny" style={{ marginTop: 12 }}>当前项目：{project.title}</p>}
    </div>
  );
}

function AssetThumb({ turnId }: { turnId: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const project = useStudio((s) => s.project);
  const timeline = useStudio((s) => s.timeline);
  useEffect(() => {
    if (!ref.current || !project) return;
    const item = timeline.find((t) => t.turn.id === turnId);
    const alt = project.concept?.alternatives[project.concept.chosen ?? 0] ?? project.concept?.alternatives[0];
    if (!item || !alt) return;
    const shot = item.shot;
    if (!shot) return;
    renderStill(ref.current, { shot, turn: item.turn, alt, timeMs: 0, talking: false, mouthOpen: 0 });
  }, [turnId, project, timeline]);
  return <canvas ref={ref} width={240} height={135} />;
}

function PresetAvatar({ presetId }: { presetId: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const catalog = useStudio((s) => s.catalog);
  useEffect(() => {
    if (!ref.current) return;
    const preset = catalog?.characters.find((item) => item.id === presetId);
    if (preset) renderPresetAvatar(ref.current, preset);
  }, [presetId, catalog]);
  return <canvas className="preset-avatar-canvas" ref={ref} width={96} height={72} />;
}

/** 资产库：预置角色模型 / 音色库 / 项目产物（角色 / 场景 / 台词 / 配音 / 镜头） */
export function AssetsPanel() {
  const project = useStudio((s) => s.project);
  const timeline = useStudio((s) => s.timeline);
  const [tab, setTab] = useState<'models' | 'voices' | 'chars' | 'shots' | 'lines' | 'audio'>('models');
  const catalog = useStudio((s) => s.catalog);
  const language = project?.language ?? 'ja';
  const alt = project?.concept?.alternatives[project.concept.chosen ?? 0] ?? project?.concept?.alternatives[0];
  const scenes = Array.from(new Set(timeline.map((t) => t.shot?.background).filter(Boolean)));

  return (
    <div className="panel-body">
      <div className="sidebar-head"><span className="workspace-tag">Assets / 资产库</span></div>
      {!project && <p className="muted tiny">打开一个项目后，这里会汇总可复用的资产。</p>}
      {project && (
        <>
          <div className="asset-tabs">
            {([['models', '角色模型'], ['voices', '音色库'], ['chars', '角色'], ['shots', '镜头'], ['lines', '台词'], ['audio', '配音']] as const).map(([id, label]) => (
              <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
          {tab === 'models' && (
            <div className="model-grid">
              {(catalog?.characters ?? []).map((preset) => {
                const voice = (catalog?.voiceLibrary[language] ?? []).find((v) => v.id === preset.voices[language]);
                return (
                  <div className="model-card" key={preset.id}>
                    <PresetAvatar presetId={preset.id} />
                    <strong>{preset.name}</strong>
                    <small>{preset.style}</small>
                    <div className="model-tags">{preset.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
                    <small className="muted">推荐音色：{voice?.label ?? preset.voices[language] ?? '未配置'}</small>
                    <div className="row">
                      {[0, 1, 2].map((slot) => (
                        <button key={slot} title={`套用到第 ${slot + 1} 个角色`} disabled={!project} onClick={async () => {
                          if (!project) return;
                          try {
                            await api.applyCharacter(project.id, preset.id, slot);
                            await refreshProject();
                            toast(`已把「${preset.name}」套用到角色 ${slot + 1}，配音节点已重置`);
                          } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
                        }}>→{slot + 1}</button>
                      ))}
                      <button title="试听推荐音色" onClick={() => {
                        const id = preset.voices[language];
                        if (id) window.open(`/api/tts/sample/${language}/${encodeURIComponent(id)}.mp3`, '_blank');
                        else toast('该语种暂无推荐音色');
                      }}>♫</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {tab === 'voices' && (
            <div className="voice-library">
              {(catalog?.voiceLibrary[language] ?? []).map((voice) => (
                <div className="voice-lib-row" key={voice.id}>
                  <div className="voice-lib-main">
                    <strong>{voice.label}</strong>
                    <small>{voice.persona} · {voice.tags.join(' / ')}</small>
                  </div>
                  <audio controls preload="none" src={`/api/tts/sample/${language}/${encodeURIComponent(voice.id)}.mp3`} />
                </div>
              ))}
              <p className="muted tiny">默认音色在「设置 → 音色库」修改；每个角色的配音也可在配音节点单独指定。</p>
            </div>
          )}
          {tab === 'chars' && (
            <div className="asset-list">
              {alt?.characters.map((c) => (
                <div className="asset-row" key={c.id}>
                  <span className="asset-avatar">{c.name.slice(0, 1)}</span>
                  <div><strong>{c.name}</strong><small>{c.role} · {c.traits}</small></div>
                </div>
              ))}
              {!alt && <p className="muted tiny">先跑通创意推演节点。</p>}
              {scenes.length > 0 && <p className="muted tiny">场景：{scenes.join('、')}</p>}
            </div>
          )}
          {tab === 'shots' && (
            <div className="asset-thumbs">
              {timeline.filter((t) => t.shot).map((t) => (
                <button key={t.turn.id} className="asset-thumb" onClick={() => setState({ leftPanel: 'editor', viewMode: 'editor' })} title={t.turn.text}>
                  <AssetThumb turnId={t.turn.id} />
                  <span>{t.turn.id} · {t.shot?.shotType}</span>
                </button>
              ))}
              {!timeline.some((t) => t.shot) && <p className="muted tiny">先跑通分镜节点。</p>}
            </div>
          )}
          {tab === 'lines' && (
            <div className="asset-list">
              {timeline.map((t) => (
                <div className="asset-line" key={t.turn.id}>
                  <span className="turn-id">{t.turn.id}</span>
                  <div><div>{t.turn.text}</div><small>{t.turn.translation}</small></div>
                </div>
              ))}
            </div>
          )}
          {tab === 'audio' && (
            <div className="asset-list">
              {project.voice?.lines.map((line) => (
                <div className="asset-row" key={line.turnId}>
                  <div><strong>{line.turnId}</strong><small>{(line.durationMs / 1000).toFixed(1)}s · {line.voiceId}</small></div>
                  {line.url ? <audio controls preload="none" src={line.url} /> : <span className="muted tiny">浏览器语音</span>}
                </div>
              ))}
              {project.voice?.fallback && <p className="muted tiny">当前为浏览器语音兜底，配置 Edge TTS 后可生成真实音频资产。</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

const NODE_TEMPLATES: Array<{ type: ExtraNode['type']; icon: string; label: string; hint: string; text: string }> = [
  { type: 'note', icon: '▤', label: '备注卡片', hint: '记录创作想法与待办', text: '在这里写下备注…' },
  { type: 'script', icon: '≡', label: '台词片段', hint: '手写一段额外台词', text: '写一句台词…' },
  { type: 'image', icon: '▧', label: '图片素材', hint: '粘贴图片地址占位', text: 'https://…' },
  { type: 'audio', icon: '♫', label: '音频素材', hint: '粘贴音频地址占位', text: 'https://…' },
];

/** 添加节点：把模板节点真正加到画布上 */
export function AddNodePanel() {
  const extraNodes = useStudio((s) => s.extraNodes);
  const add = (template: (typeof NODE_TEMPLATES)[number]) => {
    const node: ExtraNode = {
      id: `extra-${Date.now()}`, type: template.type, title: template.label, text: template.text,
      x: 40 + (extraNodes.length % 3) * 300, y: 1080 + Math.floor(extraNodes.length / 3) * 180,
    };
    setState({ extraNodes: [...extraNodes, node], viewMode: 'canvas', leftPanel: 'nodes' });
  };
  return (
    <div className="panel-body">
      <div className="sidebar-head"><span className="workspace-tag">Add / 添加节点</span></div>
      <p className="muted tiny">选择一个模板，节点会追加到画布下方，可拖动、编辑、删除。</p>
      <div className="template-list">
        {NODE_TEMPLATES.map((t) => (
          <button className="template-card" key={t.type} onClick={() => add(t)}>
            <span className="template-icon">{t.icon}</span>
            <span><strong>{t.label}</strong><small>{t.hint}</small></span>
            <span className="template-plus">＋</span>
          </button>
        ))}
      </div>
      {extraNodes.length > 0 && (
        <>
          <h2>已添加 {extraNodes.length} 个</h2>
          <div className="extra-list">
            {extraNodes.map((n) => (
              <div className="extra-row" key={n.id}>
                <span>{n.title}</span>
                <button onClick={() => setState({ extraNodes: extraNodes.filter((x) => x.id !== n.id) })}>移除</button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** 剪辑器：调整片段顺序、启停、时长倍率 */
export function EditorPanel() {
  const project = useStudio((s) => s.project);
  const timeline = useStudio((s) => s.timeline);
  const edit = useStudio((s) => s.edit);

  const setEdit = (next: Partial<typeof edit>) => setState({ edit: { ...edit, ...next } });
  const move = (id: string, dir: -1 | 1) => {
    const order = edit.order.length ? [...edit.order] : timeline.map((t) => t.turn.id);
    const i = order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    setEdit({ order });
  };
  const toggle = (id: string) => {
    const disabled = edit.disabled.includes(id) ? edit.disabled.filter((x) => x !== id) : [...edit.disabled, id];
    setEdit({ disabled });
  };

  return (
    <div className="panel-body">
      <div className="sidebar-head"><span className="workspace-tag">Editor / 剪辑器</span></div>
      <p className="muted tiny">调整镜头顺序、停用片段、设置时长倍率。改动会应用到播放器与导出。</p>
      {!project && <p className="muted tiny">先打开一个项目。</p>}
      {project && (
        <>
          <div className="row">
            <Button kind="primary" onClick={() => setState({ viewMode: 'editor' })}>打开剪辑视图</Button>
            <Button onClick={() => setState({ playerOpen: true })}>预览</Button>
          </div>
          <h2>片段列表（{timeline.length}）</h2>
          <div className="clip-list">
            {timeline.map((t, i) => {
              const disabled = edit.disabled.includes(t.turn.id);
              const scale = edit.durationScale[t.turn.id] ?? 1;
              return (
                <div className={`clip-row ${disabled ? 'clip-off' : ''}`} key={t.turn.id}>
                  <div className="clip-top">
                    <span className="clip-no">{String(i + 1).padStart(2, '0')}</span>
                    <span className="clip-id">{t.turn.id}</span>
                    <button className="clip-toggle" onClick={() => toggle(t.turn.id)}>{disabled ? '启用' : '停用'}</button>
                  </div>
                  <div className="clip-text">{t.turn.text}</div>
                  <div className="clip-ctrl">
                    <button onClick={() => move(t.turn.id, -1)} title="上移">↑</button>
                    <button onClick={() => move(t.turn.id, 1)} title="下移">↓</button>
                    <select value={scale} onChange={(e) => setEdit({ durationScale: { ...edit.durationScale, [t.turn.id]: Number(e.target.value) } })}>
                      {[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => <option key={v} value={v}>{v}×</option>)}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
          <Button onClick={() => { setEdit({ order: [], disabled: [], durationScale: {} }); toast('剪辑已重置'); }}>重置剪辑</Button>
          <p className="muted tiny" style={{ marginTop: 10 }}>配音环境在「设置」里检测 · 无 Edge TTS 时导出为静音。</p>
        </>
      )}
    </div>
  );
}

export function ProjectPanel() {
  const projects = useStudio((s) => s.projects);
  const project = useStudio((s) => s.project);
  const catalog = useStudio((s) => s.catalog);
  const newDialog = useStudio((s) => s.newDialog);
  const [language, setLanguage] = useState('ja');
  const [level, setLevel] = useState('n3');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const mode = newDialog ?? 'project';
  const levels = catalog?.levels[language] ?? [];
  useEffect(() => { setLevel(catalog?.levels[language]?.[0]?.id ?? ''); }, [language, catalog]);

  const submit = async () => {
    if (busy) return;
    if (mode === 'project' && prompt.trim().length < 4) { toast('请写清楚想生成的对话场景（至少 4 个字）'); return; }
    setBusy(true);
    try {
      const id = await createProject({ title, language, level, prompt, kind: mode });
      toast(mode === 'canvas' ? '画布已创建，先在第 01 步填写场景，再点「⚡ 全能生成」' : '项目已创建，点「⚡ 全能生成」一键开跑');
      if (mode === 'canvas') setState({ focusNode: 'scene', viewMode: 'canvas' });
      else setState({ viewMode: 'canvas' });
      void id;
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel-body">
      <div className="sidebar-head"><span className="workspace-tag">Workspace / 项目</span></div>
      <div className="create-actions">
        <button className="create-action" onClick={() => setState({ newDialog: 'project' })}>
          <span className="create-action-icon">＋</span>
          <span><strong>新建项目</strong><small>带场景描述，全能生成一步到位</small></span>
        </button>
        <button className="create-action" onClick={() => setState({ newDialog: 'canvas' })}>
          <span className="create-action-icon">⬚</span>
          <span><strong>新建画布</strong><small>空白工作区，场景自己填</small></span>
        </button>
      </div>

      <h2>我的项目 / 画布（{projects.length}）</h2>
      <div className="project-list">
        {projects.map((item) => (
          <button key={item.id} className={`project-row ${project?.id === item.id ? 'active' : ''}`} onClick={() => void openProject(item.id)}>
            <span className="project-kind">{item.kind === 'canvas' ? '画布' : '项目'}</span>
            <strong>{item.title}</strong>
            <small>{item.language.toUpperCase()} · {new Date(item.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</small>
          </button>
        ))}
        {!projects.length && <p className="muted tiny">还没有项目，用上面的按钮开一个。</p>}
      </div>

      {project && <Button kind="ghost" onClick={async () => {
        if (!window.confirm(`删除「${project.title}」？此操作不可撤销。`)) return;
        await api.deleteProject(project.id);
        const list = await api.projects();
        setState({ projects: list.projects, project: null });
        if (list.projects[0]) void openProject(list.projects[0].id);
      }}>删除当前{project.kind === 'canvas' ? '画布' : '项目'}</Button>}

      {newDialog && (
        <div className="create-dialog">
          <div className="create-dialog-head">
            <strong>{mode === 'canvas' ? '新建画布' : '新建项目'}</strong>
            <button onClick={() => setState({ newDialog: null })}>取消</button>
          </div>
          <p className="muted tiny">
            {mode === 'canvas'
              ? '先给画布起个名字，创建后在第 01 步填写场景；填好再点顶部「⚡ 全能生成」。'
              : '写清楚人物、地点、想练的表达，创建后点顶部「⚡ 全能生成」一键跑完。'}
          </p>
          <label className="field-label">语种</label>
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            {(catalog?.languages ?? []).map((item) => <option key={item.id} value={item.id}>{item.label} · {item.native}</option>)}
          </select>
          <label className="field-label">水平</label>
          <select value={level} onChange={(e) => setLevel(e.target.value)}>
            {levels.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <label className="field-label">{mode === 'canvas' ? '画布名称' : '标题'}</label>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={mode === 'canvas' ? '例如：第 1 张画布' : '例如：咖啡馆问路'} />
          {mode === 'project' && (
            <>
              <label className="field-label">对话场景</label>
              <textarea rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="自由描述人物关系、地点、想练的表达…" />
            </>
          )}
          <Button kind="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '创建中…' : mode === 'canvas' ? '创建空白画布' : '创建项目'}
          </Button>
        </div>
      )}
    </div>
  );
}

/** 独立剪辑视图：横向时间轴，可直接拖动片段顺序 */
export function EditorView() {
  const timeline = useStudio((s) => s.timeline);
  const edit = useStudio((s) => s.edit);
  const setEdit = (next: Partial<typeof edit>) => setState({ edit: { ...edit, ...next } });
  const ids = edit.order.length ? edit.order : timeline.map((t) => t.turn.id);
  const disabled = new Set(edit.disabled);
  const visible = ids.map((id) => timeline.find((t) => t.turn.id === id)).filter(Boolean) as typeof timeline;
  return (
    <div className="editor-view">
      <div className="editor-head">
        <div><strong>剪辑器</strong><span className="muted tiny"> 拖动或点击箭头调整顺序，点击片段切换启用状态</span></div>
        <div className="row">
          <Button onClick={() => setState({ viewMode: 'canvas' })}>返回画布</Button>
          <Button kind="primary" onClick={() => setState({ playerOpen: true })}>预览成片</Button>
        </div>
      </div>
      <div className="editor-track">
        {visible.map((t, i) => (
          <div className={`editor-clip ${disabled.has(t.turn.id) ? 'off' : ''}`} key={t.turn.id}>
            <div className="editor-clip-top">
              <span>{String(i + 1).padStart(2, '0')} · {t.turn.id}</span>
              <button onClick={() => { const d = disabled.has(t.turn.id) ? edit.disabled.filter((x) => x !== t.turn.id) : [...edit.disabled, t.turn.id]; setEdit({ disabled: d }); }}>{disabled.has(t.turn.id) ? '已停用' : '启用中'}</button>
            </div>
            <div className="editor-clip-body">{t.turn.text}</div>
            <div className="editor-clip-foot">
              <span>{((t.audio?.durationMs ?? 1600) / 1000).toFixed(1)}s</span>
              <span>×{edit.durationScale[t.turn.id] ?? 1}</span>
              <span className="row">
                <button onClick={() => { const o = [...ids]; const j = i - 1; if (j >= 0) { [o[i], o[j]] = [o[j], o[i]]; setEdit({ order: o }); } }}>←</button>
                <button onClick={() => { const o = [...ids]; const j = i + 1; if (j < o.length) { [o[i], o[j]] = [o[j], o[i]]; setEdit({ order: o }); } }}>→</button>
              </span>
            </div>
          </div>
        ))}
        {!visible.length && <div className="empty-state">先跑通脚本与分镜节点。</div>}
      </div>
    </div>
  );
}
