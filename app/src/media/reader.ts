// reader.ts — 휴대폰에 있는 파일의 일부 바이트만 읽어서 출처 기록을 검사해요.
// 영상 전체를 메모리에 올리지 않고, 필요한 부분(머리말·메타데이터 상자)만 읽어요.
import { File, FileMode } from 'expo-file-system';
import { inspect, type MetaResult } from '../core/detect';

export async function inspectFile(uri: string, mime = '', name = ''): Promise<MetaResult> {
  const file = new File(uri);
  const size = file.size;
  const handle = file.open(FileMode.ReadOnly);
  try {
    const read = async (start: number, end: number): Promise<Uint8Array> => {
      const s = Math.max(0, Math.min(start, size));
      const e = Math.max(s, Math.min(end, size));
      if (e === s) return new Uint8Array(0);
      handle.offset = s;
      return handle.readBytes(e - s);
    };
    return await inspect(read, size, mime, name);
  } finally {
    handle.close();
  }
}
