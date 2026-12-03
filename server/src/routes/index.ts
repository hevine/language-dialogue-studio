import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { asyncHandler, parseBody } from '../lib/http';
import { AppError, toErrorPayload } from '../lib/errors';
import { logger } from '../lib/logger';
import { BACKGROUNDS, LANGUAGES, LEVELS, TIMES, VOICES, VOICE_LIBRARY, VOICE_SAMPLES } from '../resources/catalog';
import { PRESET_CHARACTERS } from '../resources/characters';
import { IMAGE_MODELS, IMAGE_STYLES } from '../resources/imageStyles';
import {
  audioPath, createProject, deleteProject, freshNodes, getProject, getSettings,
  listProjects, pruneProjectMedia, publicSettings, readKeyframe, sampleAudioPath, saveProject, saveSettings, voiceRuntime,
} from '../services/store';
import { applyPresetCharacter, completeVideo, decideNode, executeNode, timelineFor } from '../services/workflow';
import { assertProjectIdle } from '../services/projectRun';
import { testConnection, requireLlm, requireLlmRoutes } from '../services/llm';
import { regenerateShotKeyframe, testImageGeneration } from '../services/image';
import { synthesizeSample, ttsProbe } from '../services/tts';
import { buildCues, buildSrt, buildVtt } from '../services/subtitle';
import { fetchResourceHints } from '../services/baodian';
import { ffmpegInfo, webmToMp4 } from '../services/transcode';
import type { NodeKind, RunEvent } from '../domain/types';

export const api = Router();

const ProjectInput = z.object({
  title: z.string().max(80).optional(),
  language: z.enum(['en', 'ja', 'ko']),
  level: z.string().min(1).max(20),
  // 空白画布允许不写场景，创建后再在场景节点里补
  prompt: z.string().max(1000).optional(),
  kind: z.enum(['project', 'canvas']).optional(),
});
const ScenePatch = z.object({ title: z.string().max(80).optional(), prompt: z.string().min(4).max(1000).optional(), level: z.string().max(20).optional() });
const DecideInput = z.object({
  optionId: z.string().min(1),
  patch: z.unknown().optional(),
  feedback: z.string().max(1000).optional(),
});
const LlmRouteInput = z.object({
  id: z.string().max(80).optional(),
  name: z.string().max(60).optional(),
  baseUrl: z.union([z.string().url(), z.literal('')]).optional(),
  apiKey: z.string().max(400).optional(),
  model: z.string().max(120).optional(),
  timeoutMs: z.number().int().min(5000).max(600000).optional(),
  jsonMode: z.boolean().optional(),
  priority: z.number().int().min(0).max(999).optional(),
  enabled: z.boolean().optional(),
  // 资源包：不传 = 保留原值，null = 不限额（按量/免费档）
  quotaTokens: z.number().int().min(0).nullable().optional(),
  quotaUsedTokens: z.number().int().min(0).optional(),
  expiresAt: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional(),
  quotaKind: z.enum(['inference', 'recommend', 'other']).optional(),
  quotaUsable: z.boolean().optional(),
  note: z.string().max(80).optional(),
});
const ImageGenInput = z.object({
  enabled: z.boolean().optional(),
  baseUrl: z.union([z.string().url(), z.literal('')]).optional(),
  apiKey: z.string().max(400).optional(),
  clearKey: z.boolean().optional(),
  model: z.string().max(120).optional(),
  size: z.string().max(20).optional(),
  style: z.string().max(40).optional(),
  watermark: z.boolean().optional(),
  maxShots: z.number().int().min(1).max(48).optional(),
  referenceSheet: z.boolean().optional(),
});
const VoiceSettingsInput = z.object({
  engine: z.enum(['edge', 'doubao']).optional(),
  baseUrl: z.union([z.string().url(), z.literal('')]).optional(),
  apiKey: z.string().max(400).optional(),
  clearKey: z.boolean().optional(),
  keySource: z.enum(['own', 'image']).optional(),
  speed: z.number().min(-50).max(100).optional(),
  fallbackEdge: z.boolean().optional(),
});
const SettingsInput = z.object({
  llmRoutes: z.array(LlmRouteInput).max(12).optional(),
  poolStrategy: z.enum(['expiry', 'quality']).optional(),
  defaultVoices: z.record(z.enum(['en', 'ja', 'ko']), z.string().max(120)).optional(),
  // 兼容旧版单线路调用方
  llm: LlmRouteInput.optional(),
  edgeTtsPython: z.string().max(300).optional(),
  baodianApiBase: z.union([z.string().url(), z.literal('')]).optional(),
  imageGen: ImageGenInput.optional(),
  voice: VoiceSettingsInput.optional(),
});
const NodeParams = z.object({ kind: z.enum(['concept', 'script', 'storyboard', 'voice', 'video']) });
const AudioParams = z.object({ projectId: z.string().min(1), turnId: z.string().min(1) });

api.get('/health', (_req, res) => res.json({ ok: true, service: 'languageTV' }));
api.get('/ready', (_req, res) => res.json({ ok: true, dataDir: env.dataDir }));

api.get('/catalog', (_req, res) => res.json({
  languages: LANGUAGES,
  levels: LEVELS,
  voices: VOICES,
  voiceLibrary: VOICE_LIBRARY,
  voiceSamples: VOICE_SAMPLES,
  characters: PRESET_CHARACTERS,
  backdrops: BACKGROUNDS,
  times: TIMES,
  imageModels: IMAGE_MODELS,
  imageStyles: IMAGE_STYLES.map(({ id, label }) => ({ id, label })),
  nodes: ['scene', 'concept', 'script', 'storyboard', 'voice', 'video'],
}));

api.get('/settings', (_req, res) => res.json(publicSettings()));
api.put('/settings', (req, res) => {
  const input = parseBody(SettingsInput, req.body);
  saveSettings({ ...input, llmRoutes: input.llmRoutes ?? (input.llm ? [input.llm] : undefined) });
  res.json(publicSettings());
});
api.post('/settings/test', asyncHandler(async (req, res) => {
  const input = parseBody(z.object({
    config: LlmRouteInput.optional(),
    routeId: z.string().max(80).optional(),
  }), req.body ?? {});
  // draft 线路用 config 直接试连；已保存线路用 routeId 取回解密后的 Key；否则测最高优先级线路
  const config = input.config
    ? {
        baseUrl: input.config.baseUrl ?? '', apiKey: input.config.apiKey ?? '',
        model: input.config.model ?? '', timeoutMs: input.config.timeoutMs ?? 60_000,
        jsonMode: input.config.jsonMode ?? false,
      }
    : input.routeId
      ? requireLlmRoutes().find((item) => item.id === input.routeId) ?? requireLlm()
      : requireLlm();
  const reply = await testConnection(config);
  res.json({ ok: true, reply });
}));
/** 设置页「测试出图」：用当前已保存的 Key 现场出一张，返回 dataURL 预览 */
api.post('/settings/image/test', asyncHandler(async (req, res) => {
  const input = parseBody(z.object({
    prompt: z.string().min(4).max(600).optional(),
    style: z.string().max(40).optional(),
  }), req.body ?? {});
  const styleId = input.style ?? getSettings().imageGen.style;
  const prompt = input.prompt
    ? input.prompt
    : '一个雨后的日式街道，便利店门口亮着灯，两个学生撑伞说话，远景，电影感构图，16:9';
  const result = await testImageGeneration(prompt, styleId);
  res.json({ ok: true, ...result });
}));
api.get('/tts/probe', asyncHandler(async (_req, res) => {
  const edge = await ttsProbe();
  const settings = getSettings();
  const runtime = voiceRuntime();
  res.json({
    ...edge,
    engine: settings.voice.engine,
    doubao: {
      configured: Boolean(runtime),
      baseUrl: settings.voice.baseUrl,
      plan: settings.voice.baseUrl.includes('/plan/'),
      hasKey: Boolean(runtime?.apiKey),
      keySource: settings.voice.keySource,
    },
  });
}));

/** 配音试听（真合成，会消耗额度）：用于换引擎后确认 Key、端点、音色都通 */
const VoiceTestInput = z.object({
  language: z.enum(['en', 'ja', 'ko']).optional(),
  voiceId: z.string().max(120).optional(),
});
api.post('/tts/test', asyncHandler(async (req, res) => {
  const input = parseBody(VoiceTestInput, req.body ?? {});
  const language = input.language ?? 'ja';
  const voiceId = input.voiceId ?? (VOICES[language].find((v) => (v.provider ?? 'edge') === getSettings().voice.engine)?.id ?? VOICES[language][0].id);
  const started = Date.now();
  const result = await synthesizeSample(language, voiceId);
  res.json({ ok: true, ...result, ms: Date.now() - started });
}));

api.get('/tts/sample/:language/:voiceId', asyncHandler(async (req, res) => {
  const language = parseBody(z.enum(['en', 'ja', 'ko']), req.params.language);
  const voiceId = req.params.voiceId.replace(/\.mp3$/, '');
  const file = sampleAudioPath(language, voiceId);
  if (!fs.existsSync(file)) await synthesizeSample(language, voiceId);
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  fs.createReadStream(file).pipe(res);
}));
api.get('/bridge/resources', asyncHandler(async (req, res) => {
  const language = typeof req.query.language === 'string' ? req.query.language : 'ja';
  const level = typeof req.query.level === 'string' ? req.query.level : 'n3';
  res.json(await fetchResourceHints(language, level));
}));

api.get('/projects', (_req, res) => res.json({ projects: listProjects() }));
api.post('/projects', (req, res) => {
  const input = parseBody(ProjectInput, req.body);
  const project = createProject(input);
  logger.info('project created', { projectId: project.id, language: project.language });
  res.status(201).json({ project });
});
api.get('/projects/:id', (req, res) => res.json({ project: getProject(req.params.id) }));
api.get('/projects/:id/timeline', (req, res) => {
  const project = getProject(req.params.id);
  res.json({ timeline: timelineFor(project), project });
});
/** 字幕轨（未选分支时的默认路线）：时间来自每句音频真实时长，与播放器/导出同一套累加规则 */
api.get('/projects/:id/subtitles', (req, res) => {
  const project = getProject(req.params.id);
  res.json({ cues: buildCues(project) });
});
api.get('/projects/:id/subtitles.:ext', (req, res) => {
  const project = getProject(req.params.id);
  const ext = String(req.params.ext ?? '').toLowerCase();
  const name = (project.title || 'dialogue').replace(/[\\/:*?"<>|]/g, '_');
  if (ext === 'vtt') {
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}.vtt`);
    res.send(buildVtt(project));
    return;
  }
  if (ext !== 'srt') {
    res.status(400).json({ error: { code: 'BAD_EXT', message: '只支持 .srt 或 .vtt', requestId: '' } });
    return;
  }
  res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}.srt`);
  res.send(buildSrt(project));
});
api.patch('/projects/:id', (req, res) => {
  const project = getProject(req.params.id);
  const input = parseBody(ScenePatch, req.body);
  if (input.prompt || input.level) assertProjectIdle(project.id);
  if (input.title) project.title = input.title;
  if (input.prompt) project.scene.prompt = input.prompt;
  if (input.level) project.scene.level = input.level;
  if (input.prompt || input.level) {
    // 场景改了，所有下游产物作废（包括音频与关键帧）
    project.nodes = freshNodes();
    delete project.concept; delete project.script; delete project.storyboard; delete project.voice; delete project.video;
    const dir = path.join(env.dataDir, 'projects', project.id, 'audio');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  saveProject(project);
  if (input.prompt || input.level) pruneProjectMedia(project);
  res.json({ project });
});
api.delete('/projects/:id', (req, res) => {
  assertProjectIdle(req.params.id);
  deleteProject(req.params.id);
  res.status(204).end();
});

/** 生成节点走 SSE：模型推理的每一段文字都会实时流到画布节点上 */
api.post('/projects/:id/nodes/:kind/run', asyncHandler(async (req, res) => {
  const { kind } = parseBody(NodeParams, req.params);
  const { feedback, assignments } = parseBody(z.object({
    feedback: z.string().max(1000).optional(),
    assignments: z.record(z.string()).optional(),
  }), req.body ?? {});
  const project = getProject(req.params.id);
  if (!project.scene.prompt) throw new AppError('请先填写场景', { code: 'SCENE_EMPTY', status: 400, expose: true });
  if (kind === 'video') throw new AppError('视频节点在浏览器里渲染', { code: 'CLIENT_NODE', status: 400, expose: true });
  assertProjectIdle(project.id);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const emit = (event: RunEvent) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  let disconnected = false;
  // req.close 在请求体读完时就触发（Node 16+），不能用来判断客户端断线
  res.on('close', () => { disconnected = true; });
  await executeNode(req.params.id, kind as NodeKind, feedback, (event) => { if (!disconnected) emit(event); }, assignments);
  if (!res.writableEnded) res.end();
}));

api.post('/projects/:id/nodes/:kind/decide', (req, res) => {
  const { kind } = parseBody(NodeParams, req.params);
  const input = parseBody(DecideInput, req.body);
  res.json({ project: decideNode(req.params.id, kind as NodeKind, input) });
});
api.post('/projects/:id/characters', (req, res) => {
  const input = parseBody(z.object({ presetId: z.string().min(1), slot: z.number().int().min(0).max(2) }), req.body);
  assertProjectIdle(req.params.id);
  res.json({ project: applyPresetCharacter(req.params.id, input.presetId, input.slot) });
});
api.post('/projects/:id/nodes/video/complete', (req, res) => {
  const input = parseBody(z.object({ exported: z.boolean().default(false) }), req.body ?? {});
  assertProjectIdle(req.params.id);
  res.json({ project: completeVideo(req.params.id, Boolean(input.exported)) });
});

api.get('/audio/:projectId/:turnId', (req, res) => {
  const raw = parseBody(AudioParams, req.params);
  const projectId = raw.projectId;
  const turnId = raw.turnId.replace(/\.mp3$/, '');
  const file = audioPath(projectId, turnId);
  if (!fs.existsSync(file)) { res.status(404).json({ error: { code: 'NOT_FOUND', message: '音频不存在' } }); return; }
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  fs.createReadStream(file).pipe(res);
});

/** 分镜关键帧静态图 */
api.get('/media/:projectId/:name', (req, res) => {
  const name = req.params.name.replace(/\.png$/, '');
  const image = readKeyframe(req.params.projectId, name);
  if (!image) { res.status(404).json({ error: { code: 'NOT_FOUND', message: '关键帧不存在' } }); return; }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.end(image);
});

/** 单镜重画：只重出这一张关键帧，不动 LLM 分镜 */
api.post('/projects/:id/keyframes/:shotId', asyncHandler(async (req, res) => {
  const input = parseBody(z.object({ style: z.string().max(40).optional() }), req.body ?? {});
  const project = getProject(req.params.id);
  const next = await regenerateShotKeyframe(project, req.params.shotId, input.style);
  res.json({ project: next });
}));

/** 导出能力：浏览器能不能直录 MP4 由前端判断，这里只报本机 ffmpeg */
api.get('/export/capabilities', asyncHandler(async (_req, res) => {
  const info = await ffmpegInfo();
  res.json({ ffmpeg: info.ok, version: info.version, path: info.path });
}));

/**
 * WebM → MP4：浏览器录完把字节流丢上来，本机 ffmpeg 转一遍再回传。
 * 用 octet-stream 而不是 multipart，少一层解析，1GB 以内的成片都能过。
 */
api.post(
  '/export/mp4',
  // MediaRecorder 给的 blob.type 带参数（video/webm;codecs=vp9,opus），按具体类型匹配会漏；
  // 这个端点只收原始字节流，直接全收
  express.raw({ type: () => true, limit: '1gb' }),
  asyncHandler(async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const started = Date.now();
    const result = await webmToMp4(body);
    const title = String(req.query.title ?? 'dialogue').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'dialogue';
    logger.info('export mp4', { bytes: result.mp4.length, ms: result.ms, totalMs: Date.now() - started });
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(result.mp4.length));
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${title}.mp4`)}`);
    res.end(result.mp4);
  }),
);
