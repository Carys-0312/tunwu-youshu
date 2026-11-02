/**
 * 读取 Blender 导出的宠物模型。
 *
 * H5：从静态资源目录走 HTTP 拿。
 * App：静态资源在 _www 里，fetch 读不到，用 plus.io 读成 ArrayBuffer。
 */

const MODEL_PATH = 'static/pet/character.glb';

export async function loadPetModelBuffer(): Promise<ArrayBuffer> {
  // #ifdef H5
  const res = await fetch(`${import.meta.env.BASE_URL ?? '/'}${MODEL_PATH}`);
  if (!res.ok) throw new Error(`模型下载失败（${res.status}）`);
  return res.arrayBuffer();
  // #endif

  // #ifndef H5
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const plusApi = (globalThis as any).plus;
    if (!plusApi?.io) {
      reject(new Error('当前环境读不了本地模型'));
      return;
    }
    plusApi.io.resolveLocalFileSystemURL(
      `_www/${MODEL_PATH}`,
      (entry: any) => {
        entry.file(
          (file: any) => {
            const reader = new plusApi.io.FileReader();
            reader.onloadend = (evt: any) => resolve(evt.target.result as ArrayBuffer);
            reader.onerror = () => reject(new Error('模型文件读取失败'));
            reader.readAsArrayBuffer(file);
          },
          () => reject(new Error('模型文件不存在')),
        );
      },
      () => reject(new Error('模型目录不存在')),
    );
  });
  // #endif
}
