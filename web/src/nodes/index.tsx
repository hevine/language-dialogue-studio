import { useEffect, useState, type ReactNode } from 'react';
import { Handle, Position } from '@xyflow/react';
import type { NodeKind, NodeState, Turn } from '@server/domain/types';
import { api, runNode } from '../api';
import { Banner, Button, JsonEditor, StatusChip } from '../ui/common';
import { getState, refreshProject, setState, toast, useStudio } from '../store';

const STEP: Record<NodeKind, string> = {
  scene: '01', concept: '02', script: '03', storyboard: '04', voice: '05', video: '06',
};

function useActions(kind: NodeKind) {
  const project = useStudio((s) => s.project);
  const patchNode = (fn: (node: NodeState) => void) => {
    const current = getState().project;
    if (!current) return;
    fn(current.nodes[kind]);
    setState({ project: { ...current } });
  };
  const run = async (feedback?: string, assignments?: Record<string, string>) => {
    if (!project) return;
    setState({ busyNode: kind });
    patchNode((node) => { node.status = 'running'; node.reasoning = ''; node.error = undefined; });
    try {
      await runNode(project.id, kind, feedback, (event) => {
        if (event.type === 'delta') patchNode((node) => { node.reasoning = (node.reasoning ?? '') + event.text; });
        if (event.type === 'status') patchNode((node) => { node.status = event.status; });
      }, assignments);
      await refreshProject();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      patchNode((node) => { node.status = 'failed'; node.error = message; });
      toast(message);
    } finally {
      setState({ busyNode: null });
    }
  };
  const decide = async (optionId: string, patch?: unknown) => {
    if (!project) return;
    try {
      await api.decide(project.id, kind, { optionId, patch });
      await refreshProject();
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
  };
  return { run, decide };
}

function FeedbackBox({ onSubmit, placeholder }: { onSubmit: (text: string) => void; placeholder: string }) {
  const [text, setText] = useState('');
  return (
    <div className="feedback-box">
      <textarea value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
      <Button onClick={() => { onSubmit(text); setText(''); }}>带反馈重跑</Button>
    </div>
  );
}

export function NodeShell({ kind, title, children }: { kind: NodeKind; title: string; children: ReactNode }) {
  const node = useStudio((s) => s.project?.nodes[kind]);
  const busy = useStudio((s) => s.busyNode === kind);
  const { run } = useActions(kind);
  const generate = kind !== 'scene' && kind !== 'video' && (node?.status === 'idle' || node?.status === 'failed');
  return (
    <div className={`node-card node-${kind} ${busy ? 'node-busy' : ''}`}>
      {kind !== 'scene' && <Handle type="target" position={Position.Top} />}
      {kind !== 'video' && <Handle type="source" position={Position.Bottom} />}
      <div className="node-head">
        <span className="node-step">{STEP[kind]}</span>
        <strong>{title}</strong>
        <StatusChip status={node?.status ?? 'idle'} />
      </div>
      <div className="node-body">{children}</div>
      {generate && (
        <Button kind="primary" onClick={() => void run()} disabled={busy}>
          {node?.status === 'failed' ? '重试生成' : '开始推理'}
        </Button>
      )}
      {node?.status === 'running' && <pre className="reasoning">{node.reasoning || '模型正在思考…'}</pre>}
      {node?.error && <div className="inline-error">{node.error}</div>}
    </div>
  );
}

export function SceneNode() {
  const project = useStudio((s) => s.project);
  const catalog = useStudio((s) => s.catalog);
  const [prompt, setPrompt] = useState('');
  const [level, setLevel] = useState('');
  const [title, setTitle] = useState('');
  useEffect(() => {
    if (!project) return;
    setPrompt(project.scene.prompt);
    setLevel(project.scene.level);
    setTitle(project.title);
  }, [project?.id, project?.title, project?.scene.prompt, project?.scene.level]);
  const levels = catalog?.levels[project?.language ?? 'ja'] ?? [];
  const save = async () => {
    if (!project) return;
    try {
      await api.updateProject(project.id, { prompt, level, title });
      await refreshProject();
      toast('场景已保存，下游节点已重置');
    } catch (error) { toast(String(error)); }
  };
  return (
    <NodeShell kind="scene" title="场景输入">
      <label className="field-label">视频标题</label>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="给这条视频起个名字" />
      <label className="field-label">想生成的对话场景</label>
      <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} placeholder="例如：咖啡馆里，一位 Japanese 交换生向店员问路，最后约好周末一起去书店" />
      <label className="field-label">目标水平</label>
      <select value={level} onChange={(e) => setLevel(e.target.value)}>
        {levels.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <Button kind="primary" onClick={() => void save()}>保存场景</Button>
    </NodeShell>
  );
}

export function ConceptNode() {
  const project = useStudio((s) => s.project);
  const node = useStudio((s) => s.project?.nodes.concept);
  const { run, decide } = useActions('concept');
  const [editing, setEditing] = useState(false);
  const concept = project?.concept;
  if (!project) return null;
  return (
    <NodeShell kind="concept" title="创意推演">
      {node?.status === 'awaiting' && concept && !editing && (
        <>
          <div className="option-list">
            {concept.alternatives.map((alt, index) => (
              <button className="option-card" key={index} onClick={() => void decide(`alt:${index}`)}>
                <span className="option-tag">方案 {'ABC'[index]}</span>
                <strong>{alt.title}</strong>
                <span>{alt.logline}</span>
                <small>{alt.characters.map((c) => c.name).join(' · ')} ｜ {alt.setting}</small>
              </button>
            ))}
          </div>
          <FeedbackBox placeholder="比如：把场景换成机场，冲突改成行李超重…" onSubmit={(text) => void run(text)} />
          <Button kind="ghost" onClick={() => setEditing(true)}>手工编辑 JSON</Button>
        </>
      )}
      {editing && <JsonEditor value={concept} onCancel={() => setEditing(false)} onSave={(patch) => void decide('approve', patch)} />}
      {node?.status === 'approved' && concept && (
        <Banner>已选：{concept.alternatives[concept.chosen ?? 0]?.title}</Banner>
      )}
      {node?.status === 'idle' && <p className="muted">根据场景与水平，推理 3 个不同方向的角色关系、冲突与目标句型。</p>}
    </NodeShell>
  );
}

function TurnList({ turns }: { turns: Turn[] }) {
  return (
    <div className="scroll-list">
      {turns.map((turn) => (
        <div className="turn-row" key={turn.id}>
          <div className="turn-meta"><span className="turn-id">{turn.id}</span><span className="turn-who">{turn.speaker}</span><span className="turn-emotion">{turn.emotion}</span></div>
          <div className="turn-text">{turn.text}</div>
          <div className="turn-zh">{turn.translation}</div>
          {turn.choices?.length ? (
            <div className="turn-branch">分支：{turn.choices.map((c) => `${c.labelZh} → ${c.nextTurnId}`).join(' ｜ ')}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export function ScriptNode() {
  const project = useStudio((s) => s.project);
  const node = useStudio((s) => s.project?.nodes.script);
  const { run, decide } = useActions('script');
  const [editing, setEditing] = useState(false);
  const script = project?.script;
  if (!project) return null;
  return (
    <NodeShell kind="script" title="对话脚本">
      {script && <TurnList turns={script.turns} />}
      {node?.status === 'awaiting' && !editing && (
        <>
          <FeedbackBox placeholder="比如：第 3 句太长了，分支改成拒绝邀请…" onSubmit={(text) => void run(text)} />
          <div className="row">
            <Button kind="primary" onClick={() => void decide('approve')}>采用这份脚本</Button>
            <Button kind="ghost" onClick={() => setEditing(true)}>编辑 JSON</Button>
          </div>
        </>
      )}
      {editing && <JsonEditor value={script} onCancel={() => setEditing(false)} onSave={(patch) => void decide('approve', patch)} />}
      {node?.status === 'idle' && <p className="muted">生成主路径 + 1–2 个观众分支，每句台词带中文译文与情绪。</p>}
    </NodeShell>
  );
}

export function StoryboardNode() {
  const project = useStudio((s) => s.project);
  const node = useStudio((s) => s.project?.nodes.storyboard);
  const backdrops = useStudio((s) => s.catalog?.backdrops ?? []);
  const { run, decide } = useActions('storyboard');
  const [editing, setEditing] = useState(false);
  const storyboard = project?.storyboard;
  const label = (id: string) => backdrops.find((b) => b.id === id)?.label ?? id;
  if (!project) return null;
  return (
    <NodeShell kind="storyboard" title="分镜">
      {storyboard && (
        <div className="scroll-list">
          {storyboard.shots.map((shot) => (
            <div className="shot-row" key={shot.id}>
              {shot.keyframe
                ? <img className="shot-thumb" src={shot.keyframe.url} alt={shot.id} loading="lazy" />
                : <span className="turn-id">{shot.turnId}</span>}
              <strong>{label(shot.background)}</strong>
              <span>{shot.shotType} · {shot.cameraMove} · {shot.transition}</span>
              <small>{shot.note}</small>
            </div>
          ))}
        </div>
      )}
      {storyboard?.keyframeNote && <p className="muted tiny">🖼 {storyboard.keyframeNote}</p>}
      {node?.status === 'awaiting' && !editing && (
        <>
          <FeedbackBox placeholder="比如：多用近景，第二段改成雨夜…" onSubmit={(text) => void run(text)} />
          <div className="row">
            <Button kind="primary" onClick={() => void decide('approve')}>采用分镜</Button>
            <Button kind="ghost" onClick={() => setEditing(true)}>编辑 JSON</Button>
          </div>
        </>
      )}
      {editing && <JsonEditor value={storyboard} onCancel={() => setEditing(false)} onSave={(patch) => void decide('approve', patch)} />}
      {node?.status === 'idle' && <p className="muted">逐句生成机位、场景、角色站位与转场；每个镜头都能单独编辑。</p>}
    </NodeShell>
  );
}

/** 下拉框里代表「我自己填音色 ID」的哨兵值，不会真正提交给后端 */
const CUSTOM_VOICE = '__custom__';

/** 空值和哨兵值都不提交，让后端走默认音色逻辑 */
function cleanAssignments(input: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [characterId, voiceId] of Object.entries(input)) {
    if (voiceId && voiceId !== CUSTOM_VOICE) out[characterId] = voiceId;
  }
  return out;
}

export function VoiceNode() {
  const project = useStudio((s) => s.project);
  const node = useStudio((s) => s.project?.nodes.voice);
  const catalog = useStudio((s) => s.catalog);
  const { run, decide } = useActions('voice');
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  useEffect(() => { setAssignments(project?.voice?.assignments ?? {}); }, [project?.voice]);
  const voice = project?.voice;
  const voices = catalog?.voiceLibrary[project?.language ?? 'ja'] ?? [];
  const settings = useStudio((s) => s.settings);
  const cast = project?.concept?.alternatives[project.concept.chosen ?? 0]?.characters ?? [];
  if (!project) return null;
  const language = project.language;
  const recommended = () => {
    const next: Record<string, string> = {};
    cast.forEach((character) => {
      const preset = catalog?.characters.find((item) => item.id === character.model);
      next[character.id] = preset?.voices[language] ?? character.voiceId ?? settings?.defaultVoices[language] ?? voices[0]?.id ?? '';
    });
    setAssignments(next);
    toast('已套用角色模型与默认音色，点「按这些音色重配」生效');
  };
  return (
    <NodeShell kind="voice" title="配音">
      {node?.status === 'awaiting' && (
        <>
          <Button kind="ghost" onClick={recommended}>套用角色推荐音色</Button>
          {cast.map((character) => {
            const current = assignments[character.id] ?? '';
            const known = voices.some((v) => v.id === current);
            // 目录里没有的 id 一律当作自定义豆包音色，保留用户填的内容
            const custom = current === CUSTOM_VOICE || (current !== '' && !known);
            return (
              <label className="voice-row" key={character.id}>
                <span>{character.name}（{character.role}）</span>
                <select
                  value={custom ? CUSTOM_VOICE : current}
                  onChange={(e) => setAssignments({ ...assignments, [character.id]: e.target.value === CUSTOM_VOICE ? '' : e.target.value })}
                >
                  <optgroup label="Edge TTS（免费）">
                    {voices.filter((v) => (v.provider ?? 'edge') === 'edge').map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </optgroup>
                  <optgroup label="豆包语音合成 2.0（Agent Plan）">
                    {voices.filter((v) => v.provider === 'doubao').map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </optgroup>
                  <option value={CUSTOM_VOICE}>自定义豆包音色 ID…</option>
                </select>
                {custom && (
                  <input
                    className="voice-custom-input"
                    value={current === CUSTOM_VOICE ? '' : current}
                    placeholder="粘贴控制台里的音色 ID，如 zh_male_xxx_bigtts"
                    onChange={(e) => setAssignments({ ...assignments, [character.id]: e.target.value.trim() })}
                  />
                )}
              </label>
            );
          })}
          {voice?.fallback && <Banner tone="warn">部分台词没合成成功，当前为浏览器语音兜底；可在设置里配置 Python 路径或豆包 Key 后重配。</Banner>}
          {voice?.engine && <Banner tone="info">配音引擎：{voice.engine === 'doubao' ? '豆包 TTS 2.0' : 'Edge TTS'}（本机）{voice.engineNote ? ` · ${voice.engineNote}` : ''}</Banner>}
          {voice?.engine !== 'doubao' && Object.values(assignments).some((id) => /_bigtts$/i.test(id)) && (
            <Banner tone="warn">自定义音色属于豆包，当前引擎是 Edge，重配时会被换回 Edge 音色；要保留请先在设置里切到豆包 TTS 2.0。</Banner>
          )}
          <div className="scroll-list">
            {voice?.lines.map((line) => (
              <div className="voice-line" key={line.turnId}>
                <span>{line.turnId}</span>
                {line.url ? <audio controls preload="none" src={line.url} /> : <span className="muted">浏览器语音 · {(line.durationMs / 1000).toFixed(1)}s</span>}
                <small className="muted">
                  {(line.durationMs / 1000).toFixed(1)}s
                  {line.words?.length ? ` · ${line.words.length} 词${line.estimatedWords ? '(估算)' : ''}` : ''}
                </small>
              </div>
            ))}
          </div>
          <div className="row">
            <Button kind="primary" onClick={() => void decide('approve')}>试听通过</Button>
            <Button kind="ghost" onClick={() => void run(undefined, cleanAssignments(assignments))}>按这些音色重配</Button>
          </div>
          <FeedbackBox placeholder="对语速或配音的意见…" onSubmit={(text) => void run(text, assignments)} />
        </>
      )}
      {node?.status === 'approved' && voice && (
        <Banner>
          已生成 {voice.lines.length} 条配音，总时长 {(voice.totalMs / 1000).toFixed(1)} 秒
          {voice.engine ? ` · ${voice.engine === 'doubao' ? '豆包 TTS 2.0' : 'Edge TTS'}` : ''}
        </Banner>
      )}
      {node?.status === 'idle' && <p className="muted">合成台词音频并拿到词级时间轴（字幕逐词对齐）；失败时自动降级到浏览器语音。</p>}
    </NodeShell>
  );
}

export function VideoNode() {
  const project = useStudio((s) => s.project);
  const node = useStudio((s) => s.project?.nodes.video);
  if (!project) return null;
  const ready = project.nodes.voice.status === 'approved';
  return (
    <NodeShell kind="video" title="视频">
      <p className="muted">{ready ? '造型与混合都由浏览器完成，预览和导出共用同一条渲染管线。' : '先完成配音节点，才能进入播放器。'}</p>
      <Button kind="primary" disabled={!ready} onClick={() => setState({ playerOpen: true })}>打开时间轴播放器</Button>
      {project.video?.exported && <Banner>已导出 WebM 视频</Banner>}
      {node?.status !== 'approved' && ready && (
        <Button kind="ghost" onClick={async () => {
          try { await api.completeVideo(project.id, Boolean(project.video?.exported)); await refreshProject(); }
          catch (error) { toast(String(error)); }
        }}>完成此节点</Button>
      )}
    </NodeShell>
  );
}

export const nodeTypes = {
  scene: SceneNode,
  concept: ConceptNode,
  script: ScriptNode,
  storyboard: StoryboardNode,
  voice: VoiceNode,
  video: VideoNode,
};
