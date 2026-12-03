import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConceptAlternative, Shot } from '@server/domain/types';
import { api } from '../api';
import { editedTimeline, refreshProject, useStudio } from '../store';
import { Button } from '../ui/common';
import { drawBackground, drawForeground, drawSubtitleLayer, renderStill } from './scene2d';
import { GLStage, cameraFor } from './glStage';
import { buildRoute, stepAt, timeTint, timecode, totalDuration, transitionProgressFor, type RouteStep } from './timeline';
import { downloadBlob, canRecordMp4, exportRoute } from './exporter';
import { downloadRouteSubtitles } from './subtitles';

const W = 1280;
const H = 720;

const TRANSITION_LABEL: Record<string, string> = { cut: '硬切', dissolve: '叠化', wipe: '横向擦除', iris: '圆形收放' };
const CAMERA_LABEL: Record<string, string> = { static: '固定机位', 'push-in': '推近', 'pull-out': '拉远', 'pan-left': '左摇', 'pan-right': '右摇' };

// 一个 <audio> 在生命周期内只能关联一次 MediaElementAudioSourceNode。
// StrictMode 下 effect 会重挂载，必须复用同一个音频图，否则 createMediaElementSource 抛 InvalidStateError。
const audioGraphs = new WeakMap<HTMLAudioElement, { ctx: AudioContext; analyser: AnalyserNode }>();

function makeCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  return canvas;
}

/** 关键帧按 cover 铺满 16:9 画框，多余部分裁掉 */
function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, w: number, h: number) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function defaultShot(alt: ConceptAlternative, turnId: string): Shot {
  return {
    id: `auto-${turnId}`, turnId, shotType: 'two-shot', background: 'classroom', timeOfDay: 'day',
    characters: alt.characters.slice(0, 2).map((c, i) => ({
      id: c.id, x: i === 0 ? 0.35 : 0.65, pose: 'stand' as const, expression: 'neutral' as const, facing: 'front' as const,
    })),
    cameraMove: 'static', transition: 'dissolve', note: '自动补全镜头',
  };
}

function ShotThumb({ step, alt, active, onClick }: { step: RouteStep; alt: ConceptAlternative; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const keyframe = step.shot?.keyframe;
  useEffect(() => {
    if (!ref.current || keyframe) return;
    renderStill(ref.current, {
      shot: step.shot ?? defaultShot(alt, step.turn.id),
      turn: step.turn, alt, timeMs: 0, talking: false, mouthOpen: 0,
    });
  }, [step, alt, keyframe]);
  return (
    <button className={`thumb ${active ? 'thumb-active' : ''}`} onClick={onClick} title={`${step.turn.id} · ${step.turn.text}`}>
      {keyframe
        ? <img src={keyframe.url} alt={step.turn.id} loading="lazy" />
        : <canvas ref={ref} width={160} height={90} />}
      <span>{step.turn.id}{step.turn.choices?.length ? ' ◇' : ''}</span>
    </button>
  );
}

export function Player({ onClose }: { onClose: () => void }) {
  const project = useStudio((s) => s.project)!;
  const rawTimeline = useStudio((s) => s.timeline);
  const edit = useStudio((s) => s.edit);
  const timeline = useMemo(() => editedTimeline(rawTimeline, edit), [rawTimeline, edit]);
  const alt = project.concept?.alternatives[project.concept.chosen ?? 0] ?? project.concept?.alternatives[0];
  const [choices, setChoices] = useState<Record<string, string>>({});
  // 分镜稿常常整片都是 cut + static，补节奏默认打开，想完全按分镜走可以关掉
  const [autoMotion, setAutoMotion] = useState(true);
  const route = useMemo(() => buildRoute(timeline, choices, { rhythm: autoMotion }), [timeline, choices, autoMotion]);
  const [index, setIndex] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [percent, setPercent] = useState(0);
  const [phase, setPhase] = useState<'record' | 'convert'>('record');
  const [error, setError] = useState('');
  const [grain, setGrain] = useState(true);
  const [mp4Ready, setMp4Ready] = useState<'checking' | 'native' | 'convert' | 'none'>('checking');

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevBgRef = useRef<HTMLCanvasElement | null>(null);
  const prevFgRef = useRef<HTMLCanvasElement | null>(null);
  const bgCacheRef = useRef(new Map<string, HTMLCanvasElement>());
  const stageRef = useRef<GLStage | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const dataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const playingRef = useRef(false);
  const exportingRef = useRef(false);
  const routeRef = useRef(route);
  const indexRef = useRef(index);
  const elapsedRef = useRef(0);
  const lastUiRef = useRef(0);
  const branchOpenRef = useRef(false);
  const choicesRef = useRef(choices);
  const advanceRef = useRef<() => void>(() => {});
  const grainRef = useRef(false);
  grainRef.current = grain;
  const seekRef = useRef<(index: number) => void>(() => {});
  const mouthRef = useRef(0);
  // 关键帧图片预加载：加载完成前先用 Canvas 造型，避免白屏
  const keyframeRef = useRef(new Map<string, HTMLImageElement>());

  routeRef.current = route;
  choicesRef.current = choices;
  playingRef.current = playing;
  exportingRef.current = exporting;
  indexRef.current = index;

  useEffect(() => {
    if (!canvasRef.current || !alt) return;
    bgCanvasRef.current = makeCanvas();
    fgCanvasRef.current = makeCanvas();
    prevBgRef.current = makeCanvas();
    prevFgRef.current = makeCanvas();
    try {
      stageRef.current = new GLStage(canvasRef.current);
      stageRef.current.resize(W, H);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    return () => { stageRef.current?.destroy(); stageRef.current = null; };
  }, [alt]);

  useEffect(() => {
    for (const step of route) {
      const url = step.shot?.keyframe?.url;
      if (!url || keyframeRef.current.has(url)) continue;
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      keyframeRef.current.set(url, img);
    }
  }, [route]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    let graph = audioGraphs.get(audio);
    if (!graph) {
      const ctx = new AudioContext();
      const source = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      graph = { ctx, analyser };
      audioGraphs.set(audio, graph);
    }
    audioCtxRef.current = graph.ctx;
    analyserRef.current = graph.analyser;
    dataRef.current = new Uint8Array(new ArrayBuffer(graph.analyser.fftSize));
    return () => { audioCtxRef.current = null; analyserRef.current = null; };
  }, []);

  const speakFallback = (step: RouteStep) => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(step.turn.text);
    const voiceId = project.voice?.assignments[step.turn.speaker] ?? '';
    utterance.lang = voiceId.startsWith('ja') ? 'ja-JP' : voiceId.startsWith('ko') ? 'ko-KR' : 'en-US';
    utterance.rate = step.turn.emotion === 'thinking' ? 0.85 : 1;
    utterance.onend = () => advanceRef.current();
    window.speechSynthesis.speak(utterance);
  };

  advanceRef.current = () => {
    window.speechSynthesis?.cancel();
    if (indexRef.current + 1 >= routeRef.current.length) {
      setPlaying(false);
      setPreviewing(false);
      setElapsed(0);
      elapsedRef.current = 0;
      if (audioRef.current) audioRef.current.pause();
      return;
    }
    // indexRef 必须同步前进：只 setIndex 的话，rAF 在 React 提交前还会用旧镜号配新时间画一两帧，
    // 每句开头就闪一下上一镜
    const next = indexRef.current + 1;
    indexRef.current = next;
    setIndex(next);
    setElapsed(0);
    elapsedRef.current = 0;
  };

  useEffect(() => {
    const step = route[index];
    if (!step) return;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      if (step.audio?.url) {
        audio.src = step.audio.url;
        audio.currentTime = 0;
        // 一律原速播放。以前这里按「记录时长 vs 真实时长」算速率去变速，
        // 而浏览器 <audio> 默认保音高、导出的 Web Audio 不保，于是同一个速率在预览里正常、
        // 在成片里变调。现在导出也恒速，两侧同一条声学路径，听到什么就是什么。
        audio.playbackRate = 1;
        audio.preservesPitch = true;
        if (playing && !exporting) {
          audioCtxRef.current?.resume().catch(() => {});
          audio.play().catch(() => {});
        }
      } else {
        audio.removeAttribute('src');
        if (playing && !exporting) speakFallback(step);
      }
    }
    lastUiRef.current = performance.now();
  }, [index, route]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing && !exporting && !branchOpen) {
      audioCtxRef.current?.resume().catch(() => {});
      if (audio.src) audio.play().catch(() => {});
      else { const step = route[index]; if (step && step.audio?.url === undefined) speakFallback(step); }
    } else {
      audio.pause();
      window.speechSynthesis?.cancel();
    }
  }, [playing, exporting, branchOpen]);

  const drawFrame = (i: number, localMs: number, mix = true) => {
    const stage = stageRef.current;
    const bg = bgCanvasRef.current;
    const fg = fgCanvasRef.current;
    const prevBg = prevBgRef.current;
    const prevFg = prevFgRef.current;
    if (!stage || !bg || !fg || !prevFg || !prevBg || !alt) return;
    const steps = routeRef.current;
    const step = steps[i];
    if (!step) return;
    const shot = step.shot ?? defaultShot(alt, step.turn.id);
    // 转场进度由「当前句已走过的时间」直接算出，播放与导出共用同一套时间，不会各走各的
    const transitionProgress = mix ? transitionProgressFor(localMs, step) : 1;

    const bgKey = `${shot.background}-${shot.timeOfDay}`;
    const kfUrl = shot.keyframe?.url;
    const kfImg = kfUrl ? keyframeRef.current.get(kfUrl) : undefined;
    const useKeyframe = Boolean(kfImg?.complete && kfImg.naturalWidth > 0);
    let cached = bgCacheRef.current.get(bgKey);
    if (!cached && !useKeyframe) {
      cached = makeCanvas();
      const ctx = cached.getContext('2d')!;
      drawBackground(ctx, shot.background, shot.timeOfDay, W, H, 0);
      bgCacheRef.current.set(bgKey, cached);
    }
    const bgCtx = bg.getContext('2d')!;
    bgCtx.clearRect(0, 0, W, H);
    if (useKeyframe && kfImg) drawCover(bgCtx, kfImg, W, H);
    else if (cached) bgCtx.drawImage(cached, 0, 0);

    let mouth = 0;
    if (analyserRef.current && dataRef.current && step.audio?.url) {
      analyserRef.current.getByteTimeDomainData(dataRef.current);
      let sum = 0;
      for (const value of dataRef.current) sum += ((value - 128) / 128) ** 2;
      mouth = Math.min(1, Math.sqrt(sum / dataRef.current.length) * 3.4);
    } else if (playingRef.current || exportingRef.current) {
      mouth = 0.28 + 0.2 * Math.sin(performance.now() / 90);
    }
    // 逐帧原始音量抖动很大，嘴型会一秒抖几十次；做一次低通，看起来才像在说话
    mouthRef.current += (mouth - mouthRef.current) * 0.35;
    mouth = mouthRef.current;
    const fgCtx = fg.getContext('2d')!;
    if (useKeyframe) {
      // 关键帧里人物已经画好，不能再叠一层 Canvas 角色；但字幕条必须照常画
      fgCtx.clearRect(0, 0, W, H);
      drawSubtitleLayer(fgCtx, {
        shot, turn: step.turn, alt, timeMs: localMs, talking: false, mouthOpen: 0,
        elapsedMs: localMs,
        words: step.audio?.words,
      }, W, H);
    } else {
      drawForeground(fgCtx, {
        shot, turn: step.turn, alt, timeMs: localMs,
        talking: playingRef.current || exportingRef.current, mouthOpen: mouth,
        // 字幕逐词点亮：elapsedMs 与 audio.currentTime 同源，声音说到哪字亮到哪字
        elapsedMs: localMs,
        words: step.audio?.words,
      }, W, H);
    }

    let previous: { bg: HTMLCanvasElement; fg: HTMLCanvasElement } | null = null;
    let previousCamera: [number, number, number] = [1, 0, 0];
    if (i > 0 && transitionProgress < 1) {
      const prevStep = steps[i - 1];
      const prevShot = prevStep.shot ?? defaultShot(alt, prevStep.turn.id);
      const prevKey = `${prevShot.background}-${prevShot.timeOfDay}`;
      const prevKfUrl = prevShot.keyframe?.url;
      const prevKfImg = prevKfUrl ? keyframeRef.current.get(prevKfUrl) : undefined;
      const prevHasKf = Boolean(prevKfImg?.complete && prevKfImg.naturalWidth > 0);
      let prevCached = bgCacheRef.current.get(prevKey);
      if (!prevCached && !prevHasKf) {
        prevCached = makeCanvas();
        drawBackground(prevCached.getContext('2d')!, prevShot.background, prevShot.timeOfDay, W, H, 0);
        bgCacheRef.current.set(prevKey, prevCached);
      }
      const pBg = prevBg.getContext('2d')!;
      pBg.clearRect(0, 0, W, H);
      if (prevHasKf && prevKfImg) drawCover(pBg, prevKfImg, W, H);
      else if (prevCached) pBg.drawImage(prevCached, 0, 0);
      const pFg = prevFg.getContext('2d')!;
      if (prevHasKf) {
        // 上一镜也走关键帧：仍然补上字幕，否则转场瞬间字幕会「跳空」
        pFg.clearRect(0, 0, W, H);
        drawSubtitleLayer(pFg, {
          shot: prevShot, turn: prevStep.turn, alt, timeMs: prevStep.durationMs, talking: false, mouthOpen: 0,
          elapsedMs: prevStep.durationMs,
          words: prevStep.audio?.words,
        }, W, H);
      } else {
        drawForeground(pFg, {
          shot: prevShot, turn: prevStep.turn, alt, timeMs: prevStep.durationMs, talking: false, mouthOpen: 0,
          elapsedMs: prevStep.durationMs,
          words: prevStep.audio?.words,
        }, W, H);
      }
      previous = { bg: prevBg, fg: prevFg };
      // 上一镜要按它自己「播完那一刻」的取景来混合，否则叠化到一半取景会跳一下
      previousCamera = cameraFor(prevStep.motion.cameraMove, 1);
    }
    const tint = timeTint(shot.timeOfDay);
    // 入镜微收：从 1.012 收回 1.0，硬切也不至于「啪」地一下定住
    const settle = 1 + 0.012 * (1 - Math.min(1, localMs / 420)) ** 2;
    // 开场从黑场淡入，避免第一帧就是满亮度
    const fade = i === 0 ? Math.min(1, localMs / 300) : 1;
    stage.render({ bg, fg }, previous, {
      transition: step.motion.transition,
      progress: transitionProgress,
      cameraMove: step.motion.cameraMove,
      cameraProgress: localMs / step.durationMs,
      cameraScale: settle,
      previousCamera,
      fade,
      time: performance.now() / 1000,
      tint: tint.tint,
      tintAmount: tint.amount,
      grain: grainRef.current ? 0.012 : 0,
    });
  };

  useEffect(() => {
    let alive = true;
    // 优先用浏览器直录 MP4；不行就问后端有没有 ffmpeg 可以转
    if (canRecordMp4()) { setMp4Ready('native'); return; }
    api.exportCapabilities()
      .then((info) => { if (alive) setMp4Ready(info.ffmpeg ? 'convert' : 'none'); })
      .catch(() => { if (alive) setMp4Ready('none'); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      if (!exportingRef.current) {
        const steps = routeRef.current;
        const step = steps[indexRef.current];
        if (playingRef.current && step) {
          const audio = audioRef.current;
          let ms: number;
          if (step.audio?.url && audio && !audio.paused) {
            const audioMs = audio.currentTime * 1000;
            // 音频刚起播时 currentTime 会落后于已累计时间，直接采信会让画面往回跳一下（看着就是「闪」）
            ms = audioMs + 120 < elapsedRef.current ? elapsedRef.current : audioMs;
          } else ms = elapsedRef.current + dt;
          elapsedRef.current = Math.min(step.durationMs, ms);

          if (step.turn.choices?.length && !choicesRef.current[step.turn.id] && !branchOpenRef.current && ms > step.durationMs * 0.35) {
            branchOpenRef.current = true;
            setBranchOpen(true);
            setPlaying(false);
            audio?.pause();
            window.speechSynthesis?.cancel();
          } else if (ms >= step.durationMs) {
            advanceRef.current();
          }
          if (now - lastUiRef.current > 100) { setElapsed(elapsedRef.current); lastUiRef.current = now; }
        }
        const current = routeRef.current[indexRef.current];
        if (current) {
          // 只有真正在播放时才做转场混合：暂停/拖拽时进度为 0，会把上一镜画满屏再切回来
          drawFrame(indexRef.current, elapsedRef.current, playingRef.current || exportingRef.current);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [alt]);

  const applyChoice = (choiceId: string) => {
    const step = route[index];
    if (!step) return;
    const nextChoices = { ...choices, [step.turn.id]: choiceId };
    const nextRoute = buildRoute(timeline, nextChoices, { rhythm: autoMotion });
    const branchIndex = nextRoute.findIndex((item) => item.turn.id === step.turn.id);
    const next = Math.min(branchIndex + 1, nextRoute.length - 1);
    setChoices(nextChoices);
    indexRef.current = next;
    setIndex(next);
    setElapsed(0);
    elapsedRef.current = 0;
    branchOpenRef.current = false;
    setBranchOpen(false);
    setPlaying(true);
  };

  const seek = (target: number) => {
    window.speechSynthesis?.cancel();
    indexRef.current = target;
    setIndex(target);
    setElapsed(0);
    elapsedRef.current = 0;
    setBranchOpen(false);
    branchOpenRef.current = false;
    if (audioRef.current) audioRef.current.pause();
  };

  /** 实时预览：从头按成片节奏跑一遍当前路线，走的是和导出完全相同的绘制路径，只是不录制 */
  const startPreview = () => {
    window.speechSynthesis?.cancel();
    if (audioRef.current) audioRef.current.pause();
    branchOpenRef.current = false;
    setBranchOpen(false);
    indexRef.current = 0;
    setIndex(0);
    setElapsed(0);
    elapsedRef.current = 0;
    setPreviewing(true);
    setPlaying(true);
  };

  const stopPreview = () => {
    setPreviewing(false);
    setPlaying(false);
  };

  const togglePlay = () => {
    if (previewing) { stopPreview(); return; }
    setPlaying(!playing);
  };

  // 下拉菜单按视口坐标定位：侧栏只有 268px 宽，绝对定位会被 overflow 裁掉一半
  useEffect(() => {
    if (!menuPos) return;
    const onDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuPos(null);
    };
    const onScroll = () => setMenuPos(null);
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', onScroll);
    };
  }, [menuPos]);

  const openMenu = () => {
    if (menuPos) { setMenuPos(null); return; }
    const rect = menuRef.current?.getBoundingClientRect();
    if (!rect) return;
    // 菜单宽 264，左右各留 8px，避免贴边被切
    setMenuPos({ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - 272)) });
  };

  const pickExport = (target: 'preview' | 'mp4' | 'webm') => {
    setMenuPos(null);
    if (target === 'preview') { startPreview(); return; }
    void runExport(target);
  };

  const runExport = async (format: 'mp4' | 'webm') => {
    if (!stageRef.current || !alt) return;
    setExporting(true);
    setPreviewing(false);
    setPlaying(false);
    setPercent(0);
    setPhase('record');
    setError('');
    const title = project.title || 'dialogue';
    try {
      const record = (format: 'mp4' | 'webm') => exportRoute({
        route,
        stage: stageRef.current!,
        drawFrame: (i, localMs) => drawFrame(i, localMs, true),
        onProgress: setPercent,
        format,
      });
      let recorded: Awaited<ReturnType<typeof exportRoute>>;
      try {
        recorded = await record(format);
      } catch (error) {
        // 少数内核 isTypeSupported 说支持 MP4、真录却抛错，这里退回 WebM 再转
        if (format !== 'mp4') throw error;
        setPhase('record');
        setPercent(0);
        recorded = await record('webm');
      }
      const { blob, container } = recorded;
      let output = blob;
      let name = `${title}.${container}`;
      if (format === 'mp4' && container !== 'mp4') {
        // 浏览器不给直录 MP4，就把 WebM 交给本机 ffmpeg 转一遍
        setPhase('convert');
        setPercent(0);
        output = await api.toMp4(blob, title);
        name = `${title}.mp4`;
      }
      if (format === 'mp4' && container === 'mp4') name = `${title}.mp4`;
      downloadBlob(output, name);
      await api.completeVideo(project.id, true);
      await refreshProject();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
      setPhase('record');
    }
  };

  const step = route[index];
  const branchStep = branchOpen ? step : null;
  const currentChoice = step?.turn.choices?.find((c) => c.id === choices[step.turn.id]);
  const total = totalDuration(route);
  const mp4Hint = mp4Ready === 'native'
    ? '浏览器直录 H.264 + AAC，最快'
    : mp4Ready === 'convert'
      ? '先录 WebM，再用本机 ffmpeg 转成 H.264 + AAC'
      : mp4Ready === 'none'
        ? '不可用：浏览器不支持直录，也没找到本机 ffmpeg'
        : '正在检测录制能力…';
  seekRef.current = seek;
  // 缩略图只在切镜/换路线时重建；否则进度条每 100ms 更新都会重挂 15 个画布，肉眼就是一顿一顿的
  const thumbGrid = useMemo(() => (alt ? (
    <div className="thumb-grid">
      {route.map((item, i) => (
        <ShotThumb key={`${i}-${item.turn.id}`} step={item} alt={alt} active={i === index} onClick={() => seekRef.current(i)} />
      ))}
    </div>
  ) : null), [alt, route, index]);

  return (
    <div className="player-backdrop">
      <div className="player-shell">
        <div className="player-top">
          <strong>{project.title} · 时间轴播放器</strong>
          <span className="muted">路线：{route.length} 镜 · {(total / 1000).toFixed(1)} 秒{project.voice?.fallback ? ' · 浏览器语音兜底（导出无声）' : ''}</span>
          <Button kind="ghost" onClick={onClose}>关闭</Button>
        </div>
        {error && <div className="inline-error">{error}</div>}
        <div className="player-main">
          <div className="player-stage">
            <canvas ref={canvasRef} width={W} height={H} />
            {branchStep?.turn.choices && (
              <div className="branch-overlay">
                <div className="branch-card">
                  <span className="branch-tag">选择接下来发生什么</span>
                  <h3>{branchStep.turn.translation}</h3>
                  <p>{branchStep.turn.choices.map((c) => c.hint).filter(Boolean).join(' / ')}</p>
                  <div className="branch-options">
                    {branchStep.turn.choices.map((choice) => (
                      <button key={choice.id} onClick={() => applyChoice(choice.id)}>
                        <strong>{choice.labelZh}</strong>
                        <small>{choice.label}</small>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {exporting && (
              <div className="export-overlay">
                {phase === 'record' ? `正在录制：${percent}%` : '转成 MP4 中，请稍等…'}
              </div>
            )}
            {previewing && (
              <div className="preview-badge">
                <span className="dot" />
                实时预览 · 第 {index + 1}/{route.length} 镜
                <button onClick={stopPreview}>停止</button>
              </div>
            )}
          </div>
          <div className="player-side">
            <div className="row">
              <Button kind="primary" onClick={togglePlay} disabled={exporting || Boolean(branchStep)}>{playing ? '暂停' : '播放'}</Button>
              <div className="menu-wrap" ref={menuRef}>
                <Button onClick={openMenu} disabled={exporting} title="导出或实时预览当前路线">
                  {exporting
                    ? (phase === 'record' ? `录制中 ${percent}%` : '转码中…')
                    : previewing ? '预览中…' : '导出 ▾'}
                </Button>
                {menuPos && (
                  <div className="menu-list" role="menu" style={{ top: menuPos.top, left: menuPos.left }}>
                    <button type="button" role="menuitem" onClick={() => pickExport('preview')}>
                      <strong>实时预览</strong>
                      <small>从头按成片节奏播放，转场与颗粒都在，不占用录制</small>
                    </button>
                    <button type="button" role="menuitem" disabled={mp4Ready === 'none'} onClick={() => pickExport('mp4')}>
                      <strong>导出 MP4</strong>
                      <small>{mp4Hint}</small>
                    </button>
                    <button type="button" role="menuitem" onClick={() => pickExport('webm')}>
                      <strong>导出 WebM</strong>
                      <small>VP9 + Opus，浏览器直接录，不需要转码</small>
                    </button>
                  </div>
                )}
              </div>
              <Button onClick={() => downloadRouteSubtitles(route, project.title, 'srt')} title="双语句幕，按当前播放路线生成，起止时间与画面严格一致">字幕</Button>
            </div>
            <div className="player-toggles">
              <label>
                <input type="checkbox" checked={grain} onChange={(e) => setGrain(e.target.checked)} />
                胶片颗粒
              </label>
              <label>
                <input type="checkbox" checked={autoMotion} onChange={(e) => setAutoMotion(e.target.checked)} />
                自动运镜与转场
              </label>
            </div>
            {autoMotion && route.some((item) => item.motion.auto) && (
              <div className="muted tiny">分镜稿整片都是硬切/固定机位，已按镜头类型补了运镜与转场；想完全照分镜稿走就取消勾选。</div>
            )}
            {mp4Ready === 'convert' && <div className="muted tiny">MP4 会先录 WebM 再由本机 ffmpeg 转码，比直录多花几秒。</div>}
            {mp4Ready === 'none' && <div className="inline-error">当前浏览器不能录 MP4，本机也没找到 ffmpeg：先装 ffmpeg（brew install ffmpeg）或导出 WebM。</div>}
            <div className="player-progress">
              <input type="range" min={0} max={total} value={Math.min(total, elapsed)} onChange={(e) => seek(stepAt(route, Number(e.target.value)).index)} />
              <span className="muted">{(elapsed / 1000).toFixed(1)}s / {(total / 1000).toFixed(1)}s</span>
            </div>
            {step && (
              <div className="muted tiny">
                第 {index + 1}/{route.length} 句 · {timecode(step.startMs)} → {timecode(step.startMs + step.durationMs)}
                {' · '}音频 {(step.audio?.durationMs ?? 0)}ms
                {step.audio?.words?.length ? ` · ${step.audio.words.length} 词${step.audio.estimatedWords ? '（估算轴）' : '逐词对齐'}` : ' · 无词级轴'}
              </div>
            )}
            {step && (
              <div className="muted tiny">
                本镜：{TRANSITION_LABEL[step.motion.transition] ?? step.motion.transition} · {CAMERA_LABEL[step.motion.cameraMove] ?? step.motion.cameraMove}
                {step.motion.auto ? '（自动补节奏）' : ''}
              </div>
            )}
            <div className="muted tiny">当前台词：{step?.turn.id} · {step?.turn.text}</div>
            {currentChoice && <div className="banner banner-info">已选择分支：{currentChoice.labelZh}</div>}
            {alt && thumbGrid}
          </div>
        </div>
      </div>
      <audio ref={audioRef} onEnded={() => { if (playingRef.current && !exportingRef.current) advanceRef.current(); }} />
    </div>
  );
}
