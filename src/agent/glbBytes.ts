/** Write aligned binary chunks after one UTF-8 glTF JSON header. */
export function glbBytes(json: object, chunks: Uint8Array[]) {
  const length = chunks.reduce((sum, q) => sum + q.byteLength, 0);
  if (length % 4 !== 0) throw Error('Unaligned GLB data.');
  const metadata = new TextEncoder().encode(JSON.stringify(json));
  const size = 4 * Math.ceil(metadata.length / 4);
  const encoded = new Uint8Array(28 + size + length);
  const header = new DataView(encoded.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, encoded.length, true);
  header.setUint32(12, size, true);
  header.setUint32(16, 0x4e4f534a, true);
  encoded.fill(32, 20, 20 + size);
  encoded.set(metadata, 20);
  header.setUint32(20 + size, length, true);
  header.setUint32(24 + size, 0x004e4942, true);
  let offset = 28 + size;
  for (const chunk of chunks) {
    encoded.set(chunk, offset);
    offset += chunk.length;
  }
  return encoded;
}
