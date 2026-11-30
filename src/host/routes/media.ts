/**
 * 素材服务：/thumb（动画）、/pic（图标 / 表情包）、/font（字体）（模块化第 23 步）。
 *
 * 为什么单独一层：这三条全是**路径归属**判定（谁的素材、能不能越界），和业务无关；
 * 留在宿主里只是把路由分发撑长。口径一个字没动：
 *   - font / pic 是扁平的 /<scope>/<file>
 *   - 只有 thumb 是 /<scope>/<petId>/<file>（所以先拆 scope，再按 scope 各自拆剩余段）
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteResult } from './types';

export interface MediaRouteDeps {
  /** 包根（assets/ 在它下面） */
  packageRoot: string;
  /** 用户素材根 pet/（判断某只宠物有没有独立素材目录） */
  petConfigDir: string;
  /** 在 root 下找 rel（越界/不存在回 undefined） */
  resolveExisting(root: string, rel: string): string | undefined;
  /** pet/ 下按名字找目录（含存在性判定） */
  resolveAsset(root: string, name: string): string | undefined;
  /** 表情包目录链：种类独占 → 用户目录 → 包内 */
  memeDirsFor(assetRoot: string): string[];
  /** petId 里不许出现的字符 */
  idForbidden: RegExp;
  /** 扩展名 → content-type */
  mimeFor(ext: string): string;
  /** 用户动画目录（按扩展名分子目录） */
  userRootFor(ext: string): string;
  /** 包内动画目录（按扩展名分子目录） */
  assetRootFor(ext: string): string;
}

/** 处理 /thumb、/pic、/font；认不出 scope 时按老口径报 expected …/thumb/<petId>/<file> */
export function handleMediaRoutes(rest: string, deps: MediaRouteDeps): RouteResult {
  const [scope, ...restParts] = rest.split('/');
  if (scope === 'font') {
    const fontRoot = join(deps.packageRoot, 'assets', 'fonts');
    const fontFile = deps.resolveExisting(fontRoot, restParts.join('/'));
    if (fontFile === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: font not found' };
    const ext = fontFile.slice(fontFile.lastIndexOf('.')).toLowerCase();
    return { kind: 'file', file: fontFile, contentType: deps.mimeFor(ext) };
  }

  if (scope === 'pic') {
    if (restParts[0] === 'memes') {
      const segs = restParts.slice(1);
      // 段数 ≥ 2 = <素材根>/<名称…>；恰好 1 段 = 旧扁平形式（等价素材根 main）
      const scoped = segs.length >= 2;
      const assetRoot = scoped ? segs[0] : 'main';
      if (scoped && (assetRoot.length > 64 || deps.idForbidden.test(assetRoot))) {
        return { kind: 'text', status: 400, body: 'dsh-pet: invalid asset root' };
      }
      const rel = (scoped ? segs.slice(1) : segs).join('/');
      let picFile: string | undefined;
      for (const dir of deps.memeDirsFor(assetRoot)) {
        picFile = deps.resolveExisting(dir, rel);
        if (picFile !== undefined) break;
      }
      if (picFile === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: pic not found' };
      const ext = picFile.slice(picFile.lastIndexOf('.')).toLowerCase();
      return { kind: 'file', file: picFile, contentType: deps.mimeFor(ext) };
    }
    const picRoot = join(deps.packageRoot, 'assets', 'pic');
    const picFile = deps.resolveExisting(picRoot, restParts.join('/'));
    if (picFile === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: pic not found' };
    const ext = picFile.slice(picFile.lastIndexOf('.')).toLowerCase();
    return { kind: 'file', file: picFile, contentType: deps.mimeFor(ext) };
  }

  if (scope !== 'thumb') {
    return { kind: 'text', status: 400, body: 'dsh-pet: expected /dsh-pet-7340/thumb/<petId>/<file>' };
  }
  const [petId, ...nameParts] = restParts;
  if (!petId || nameParts.length === 0) {
    return { kind: 'text', status: 400, body: 'dsh-pet: expected /dsh-pet-7340/thumb/<petId>/<file>' };
  }
  // petId 是**标识符**不是路径片段：含分隔符/保留字符即显式 400，早于任何路径拼接判定。
  if (deps.idForbidden.test(petId)) {
    return { kind: 'text', status: 400, body: 'dsh-pet: invalid pet id' };
  }
  const fileName = nameParts.join('/');
  const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
  if (ext !== '.webm' && ext !== '.mov') {
    return { kind: 'text', status: 400, body: 'dsh-pet: unsupported animation format (expected .webm or .mov)' };
  }
  // 素材归属：有 pet/<petId>-animation/ 就只查自己的目录（查不到即 404，绝不混用）；
  // 没有就主素材链（用户目录优先，其次包内）。
  // extraAnimDir 必须先过 resolveAsset：petId 是解码后的 URL 段，Windows 上 %5C 解出的
  // 反斜杠不会被 rest.split('/') 切开，直接 join 会让 `..\..\x` 逃出用户根读盘。
  const extraAnimDir = deps.resolveAsset(deps.petConfigDir, petId + '-animation');
  const findAnim = (e: string): string | undefined => {
    const name = fileName.replace(/\.(webm|mov)$/i, '') + e;
    return extraAnimDir !== undefined && existsSync(extraAnimDir)
      ? deps.resolveExisting(extraAnimDir, name)
      : (deps.resolveExisting(deps.userRootFor(e), name) ?? deps.resolveExisting(deps.assetRootFor(e), name));
  };
  let file = findAnim(ext);
  let servedExt = ext;
  // mov（HEVC-with-Alpha，macOS 定制）不随包发布：缺失时退回同名 webm。
  // 宿主是唯一知道素材在不在的一方——宁可让 Safari 播黑底，也不能整段动画 404。
  if (file === undefined && ext === '.mov') {
    const fb = findAnim('.webm');
    if (fb !== undefined) {
      file = fb;
      servedExt = '.webm';
    }
  }
  if (file === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: asset not found' };
  return { kind: 'file', file, contentType: deps.mimeFor(servedExt) };
}
