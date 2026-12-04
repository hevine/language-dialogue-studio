import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

/** env 里的布尔值不能用 z.coerce.boolean()：字符串 'false' 会被强转成 true */
const bool = (fallback: 'true' | 'false') =>
  z.string().default(fallback).transform((value) => value === 'true' || value === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4577),
  HOST: z.string().default('127.0.0.1'),
  DATA_DIR: z.string().default('./.data'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LLM_BASE_URL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  POOL_REMOTE_URL: z.string().optional(),
  POOL_REMOTE_PROJECT: z.string().optional(),
  POOL_REMOTE_TOKEN: z.string().optional(),
  POOL_REMOTE_ENABLED: bool('false'),
  EDGE_TTS_PYTHON: z.string().optional(),
  BAODIAN_API_BASE: z.string().url().optional(),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const detail = parsed.error.issues
    .map((issue) => `  · ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  console.error(`[config] 环境变量校验失败，进程终止：\n${detail}\n请参考 .env.example 修正配置。`);
  process.exit(1);
}

const raw = parsed.data;
const trimUrl = (value?: string) => (value?.trim().replace(/\/+$/, '') ?? '');
const poolUrl = trimUrl(raw.POOL_REMOTE_URL) || 'http://127.0.0.1:8787';
const poolProject = raw.POOL_REMOTE_PROJECT?.trim() || 'languageTV';
const poolToken = raw.POOL_REMOTE_TOKEN?.trim() ?? '';
const rootDir = process.cwd();
const dataDir = path.resolve(rootDir, raw.DATA_DIR);
fs.mkdirSync(dataDir, { recursive: true });
try { fs.chmodSync(dataDir, 0o700); } catch { /* 非 POSIX 文件系统忽略 */ }

export const env = {
  nodeEnv: raw.NODE_ENV,
  isProd: raw.NODE_ENV === 'production',
  port: raw.PORT,
  host: raw.HOST,
  logLevel: raw.LOG_LEVEL,
  rootDir,
  dataDir,
  publicDir: path.resolve(rootDir, 'dist/web'),
  llm: { baseUrl: raw.LLM_BASE_URL ?? '', apiKey: raw.LLM_API_KEY ?? '', model: raw.LLM_MODEL ?? '', timeoutMs: raw.LLM_TIMEOUT_MS },
  poolRemote: {
    url: poolUrl,
    project: poolProject,
    token: poolToken,
    enabled: raw.POOL_REMOTE_ENABLED && Boolean(poolUrl && poolProject && poolToken),
  },
  edgeTtsPython: raw.EDGE_TTS_PYTHON || null,
  baodianApiBase: raw.BAODIAN_API_BASE || null,
  corsAllowedOrigins: raw.CORS_ALLOWED_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean) ?? [],
} as const;

export type Env = typeof env;
