import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env';

/**
 * 界面里保存的 API Key 用 AES-256-GCM 加密后才落盘；主密钥只在 .data/.llmkey（0600）。
 * 与外语考证宝典同一套做法，但完全独立实现，不依赖其数据库。
 */
const IV_BYTES = 12;
let cachedMaster: Buffer | null = null;

function masterKeyPath(): string {
  return path.join(env.dataDir, '.llmkey');
}

function loadMaster(): Buffer {
  if (cachedMaster) return cachedMaster;
  const file = masterKeyPath();
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (text) { cachedMaster = Buffer.from(text, 'hex'); return cachedMaster; }
  } catch { /* 首次运行 */ }
  const created = crypto.randomBytes(32);
  fs.writeFileSync(file, created.toString('hex'), { mode: 0o600 });
  cachedMaster = created;
  return created;
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', loadMaster(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptSecret(payload: string): string | null {
  const [version, ivB64, tagB64, dataB64] = payload.split('.');
  if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', loadMaster(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** 日志里绝不出现明文 Key：上游报错体偶尔会回显 Authorization / sk-xxx */
export function redactSecret(value: string): string {
  return value
    .replace(/(bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***');
}
