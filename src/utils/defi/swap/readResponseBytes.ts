// Adapted from Selene Wallet. See LICENSE-Selene.
// Count decoded bytes while streaming: a compressed or chunked response can
// omit a useful Content-Length.
export async function readResponseBytes(response: Response, byteLimit: number) {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Missing response body");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done: isDone, value } = await reader.read();
      if (isDone) {
        break;
      }
      size += value.byteLength;
      if (size > byteLimit) {
        reader.cancel().catch(() => undefined);
        throw new Error("Download exceeds the size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return bytes;
}
