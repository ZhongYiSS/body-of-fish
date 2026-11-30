/**
 * screen-image 的两个纯工具：存图换 image 块 / 问模型能不能看图。
 * 用假 ctx（只有 get('attachments') 与 llm.resolveModelInfo）验，不碰真宿主。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { imageMediaTypeOf, modelSeesImages, resetModelSeesImagesCache, screenImageBlock } from './screen-image';

test('扩展名 → MIME：只认 dsh 支持的四种，其余一律空串', () => {
  assert.equal(imageMediaTypeOf('C:/tmp/a.PNG'), 'image/png');
  assert.equal(imageMediaTypeOf('a.jpeg'), 'image/jpeg');
  assert.equal(imageMediaTypeOf('a.jpg'), 'image/jpeg');
  assert.equal(imageMediaTypeOf('a.webp'), 'image/webp');
  assert.equal(imageMediaTypeOf('a.gif'), 'image/gif');
  assert.equal(imageMediaTypeOf('a.bmp'), '');
  assert.equal(imageMediaTypeOf('a'), '');
});

test('存图：交给 attachments.saveImage，回 image 块，名字取文件名', async () => {
  const calls: Array<{ data: Uint8Array; mediaType: string; name?: string }> = [];
  const ctx = {
    get: (name: string) =>
      name === 'attachments'
        ? {
            saveImage: async (input: { data: Uint8Array; mediaType: string; name?: string }) => {
              calls.push(input);
              return { attachmentId: 'a1', mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1 };
            },
          }
        : undefined,
  };
  const shot = await screenImageBlock(ctx, 'C:/tmp/shot.png', () => new Uint8Array([1, 2, 3]));
  assert.equal(shot.ok, true);
  if (!shot.ok) return;
  assert.equal(shot.block.type, 'image');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.mediaType, 'image/png');
  assert.equal(calls[0]?.name, 'shot.png');
});

test('存图失败的三条路都说人话：格式不认 / 没服务 / 读不出来', async () => {
  const noStore = { get: () => undefined };
  assert.equal((await screenImageBlock(noStore, 'a.bmp', () => new Uint8Array([1]))).ok, false);
  assert.equal((await screenImageBlock(noStore, 'a.png', () => new Uint8Array([1]))).ok, false);
  const withStore = { get: () => ({ saveImage: async () => ({ id: 1 }) }) };
  const broken = await screenImageBlock(withStore, 'a.png', () => {
    throw new Error('没这个文件');
  });
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.match(broken.message, /没这个文件/u);
  const empty = await screenImageBlock(withStore, 'a.png', () => new Uint8Array(0));
  assert.equal(empty.ok, false);
});

test('能不能看图：inputModalities 含 image 才算；问不出来回 null', async () => {
  // 每个用例换一个 model 名：结果按 provider/model 缓存（漏洞 4），同名会串味
  const mk = (info: unknown) => ({ llm: { resolveModelInfo: async () => info } });
  assert.equal(await modelSeesImages(mk({ inputModalities: ['text', 'image'] }), 'p', 'sees'), true);
  assert.equal(await modelSeesImages(mk({ inputModalities: ['text'] }), 'p', 'blind'), false);
  assert.equal(await modelSeesImages(mk({}), 'p', 'empty'), null);
  assert.equal(await modelSeesImages(mk(undefined), 'p', 'none'), null);
  assert.equal(await modelSeesImages({}, 'p', 'nollm'), null);
  const boom = {
    llm: {
      resolveModelInfo: async () => {
        throw new Error('x');
      },
    },
  };
  assert.equal(await modelSeesImages(boom, 'p', 'boom'), null);
});

test('同一个模型问一次就够：第二次走缓存，不再打扰 llm（漏洞 4）', async () => {
  resetModelSeesImagesCache();
  let asked = 0;
  const ctx = {
    llm: {
      resolveModelInfo: async () => {
        asked += 1;
        return { inputModalities: ['image'] };
      },
    },
  };
  assert.equal(await modelSeesImages(ctx, 'pc', 'mc'), true);
  assert.equal(await modelSeesImages(ctx, 'pc', 'mc'), true);
  assert.equal(asked, 1, '第二次该吃缓存');
  // 「问不出来」不落缓存：接口抽风下一次还要再问
  const blind = { llm: { resolveModelInfo: async () => undefined } };
  assert.equal(await modelSeesImages(blind, 'pc', 'mn'), null);
  assert.equal(await modelSeesImages(blind, 'pc', 'mn'), null);
  resetModelSeesImagesCache();
});
