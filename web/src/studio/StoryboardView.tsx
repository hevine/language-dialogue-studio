import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConceptAlternative, Shot, Turn } from '@server/domain/types';
import { api } from '../api';
import { editedTimeline, refreshProject, setState, toast, useStudio } from '../store';
import { renderStill } from '../engine/scene2d';
import { buildRoute, stepDuration, timecode } from '../engine/timeline';
import { downloadRouteSubtitles } from '../engine/subtitles';
import { Button } from '../ui/common';

function autoShot(alt: ConceptAlternative, turnId: string): Shot {
  return {
    id: `auto-${turnId}`, turnId, shotType: 'two-shot', background: 'classroom', timeOfDay: 'day',
    characters: alt.characters.slice(0, 2).map((c, i) => ({
      id: c.id, x: i === 0 ? 0.35 : 0.65, pose: 'stand' as const, expression: 'neutral' as const, facing: 'front' as const,
    })),
    cameraMove: 'static', transition: 'dissolve', note: '自动补全镜头',
  };
}

function StoryCard({ index, turn, shot, alt, onRetake, retaking, canRetake, startMs, durationMs, wordCount, estimated }: {
  index: number; turn: Turn; shot: Shot; alt: ConceptAlternative;
  onRetake: (shotId: string) => void; retaking: boolean; canRetake: boolean;
  /** null = 分支备选镜头，不在默认路线上，没有成片时间码 */
  startMs: number | null; durationMs: number; wordCount: number; estimated: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const keyframe = shot.keyframe;
  useEffect(() => {
    // 静态缩略图不传 words：整句常显，方便一眼看清台词
    if (ref.current && !keyframe) renderStill(ref.current, { shot, turn, alt, timeMs: 0, talking: false, mouthOpen: 0 });
  }, [shot, turn, alt, keyframe]);
  return (
    <article className="story-card">
      <div className="story-card-top">
        <span className="story-no">{String(index + 1).padStart(2, '0')}</span>
        <span className="story-turn">{turn.id}</span>
        <span className="story-emotion">{turn.emotion}</span>
        {keyframe && <span className="story-emotion" title="火山方舟 Seedream 关键帧">AI 图</span>}
        {wordCount > 0 && (
          <span className="story-emotion" title={estimated ? '这句没有原生词级时间戳，逐词高亮为估算' : `${wordCount} 个词带真实时间戳，字幕逐词对齐`}>
            {estimated ? '估算轴' : '逐词'}
          </span>
        )}
      </div>
      <div className="story-frame">
        {keyframe
          ? <img src={keyframe.url} alt={`${shot.id} 关键帧`} loading="lazy" />
          : <canvas ref={ref} width={480} height={270} />}
        <div className="story-frame-tools">
          <button onClick={() => onRetake(shot.id)} disabled={retaking || !canRetake} title={canRetake ? '用同一镜头的提示词重新出一张图' : '先跑通分镜节点'}>
            {retaking ? '重画中…' : keyframe ? '重画这一镜' : '出图'}
          </button>
        </div>
      </div>
      <div className="story-body">
        <div className="story-who">{turn.speaker} · {shot.shotType} · {shot.cameraMove}</div>
        <div className="story-text">{turn.text}</div>
        <div className="story-zh">{turn.translation}</div>
        <div className="story-foot">
          {startMs === null
            ? <span className="story-time" title="这句没有被默认路线走到，只有观众选了对应分支才会出现">分支备选 · 不在默认路线</span>
            : <span className="story-time" title="这句在成片里的起止时间">{timecode(startMs)} → {timecode(startMs + durationMs)}</span>}
          <span>{shot.background} / {shot.timeOfDay}</span>
          <span>→ {shot.transition}</span>
          {turn.choices?.length ? <span className="story-branch">◇ 分支</span> : null}
        </div>
      </div>
    </article>
  );
}

export function StoryboardView() {
  const project = useStudio((s) => s.project);
  const timeline = useStudio((s) => s.timeline);
  const edit = useStudio((s) => s.edit);
  const [retaking, setRetaking] = useState<string | null>(null);
  // 故事板展示剪辑器整理后的镜头；时间码取默认路线（无分支选择），与成片一致
  const items = useMemo(() => editedTimeline(timeline, edit), [timeline, edit]);
  const route = useMemo(() => buildRoute(items, {}), [items]);
  const timeById = useMemo(() => new Map(route.map((step) => [step.turn.id, step])), [route]);
  const alt = project?.concept?.alternatives[project.concept.chosen ?? 0] ?? project?.concept?.alternatives[0];
  if (!project || !alt) return <div className="empty-state">先完成创意推演节点，才能生成故事板。</div>;

  const retake = async (shotId: string) => {
    setRetaking(shotId);
    try {
      await api.regenerateKeyframe(project.id, shotId);
      await refreshProject();
      toast(`已重画 ${shotId}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error));
    } finally { setRetaking(null); }
  };

  return (
    <div className="storyboard-view">
      <div className="storyboard-head">
        <div>
          <strong>{project.title} · 故事板</strong>
          <span className="muted tiny"> {items.length} 个镜头 · 默认路线 {route.length} 镜 · 时间码直接来自每句配音的真实时长</span>
          {project.storyboard?.keyframeNote && <span className="muted tiny"> · {project.storyboard.keyframeNote}</span>}
        </div>
        <div className="row">
          <Button onClick={() => downloadRouteSubtitles(route, project.title, 'srt')} title="按默认路线与剪辑器的顺序/停用设置导出双语句幕">字幕 SRT</Button>
          <Button onClick={() => downloadRouteSubtitles(route, project.title, 'vtt')} title="按默认路线导出，浏览器 <track> 可直接加载">VTT</Button>
          <Button onClick={() => setState({ viewMode: 'canvas' })}>返回画布</Button>
        </div>
      </div>
      <div className="storyboard-strip">
        {items.map((item, i) => {
          const step = timeById.get(item.turn.id);
          const shot = item.shot ?? autoShot(alt, item.turn.id);
          return (
            <StoryCard
              key={`${i}-${item.turn.id}`}
              index={i}
              turn={item.turn}
              shot={shot}
              alt={alt}
              onRetake={(shotId) => void retake(shotId)}
              retaking={retaking === shot.id}
              canRetake={Boolean(item.shot)}
              startMs={step?.startMs ?? null}
              durationMs={step?.durationMs ?? stepDuration(item)}
              wordCount={item.audio?.words?.length ?? 0}
              estimated={Boolean(item.audio?.estimatedWords)}
            />
          );
        })}
      </div>
      {!items.length && <div className="empty-state">还没有镜头，先跑通「对话脚本」与「分镜」节点。</div>}
    </div>
  );
}
