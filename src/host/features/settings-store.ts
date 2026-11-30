/**
 * 功能设置的文件存储：一个 JSON 对象，按功能 id 分桶。
 *
 * 为什么单独放文件而不是塞进主配置：功能是旁挂叶子，卸载功能不该留下一个
 * 主配置里的孤儿段；写在 features.json 里，删文件就等于全部复位。
 *
 * 写入用“同目录临时文件 + rename”，避免写到一半断电留下半截 JSON。
 * 读侧容忍文件不存在 / 坏 JSON / 非对象：一律当空，不让一个坏文件拖垮宿主启动。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FeatureSettingValue, FeatureSettingsStore } from './registry';

type Bucket = Record<string, FeatureSettingValue>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readAll(file: string): Record<string, Bucket> {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const out: Record<string, Bucket> = {};
  for (const [id, bucket] of Object.entries(parsed)) {
    if (!isRecord(bucket)) continue;
    out[id] = { ...bucket } as Bucket;
  }
  return out;
}

export function createFeatureSettingsStore(file: string): FeatureSettingsStore {
  return {
    read(id) {
      const bucket = readAll(file)[id];
      return bucket === undefined ? {} : bucket;
    },
    write(id, values) {
      const all = readAll(file);
      all[id] = { ...values };
      mkdirSync(dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
      renameSync(tmp, file);
    },
  };
}
