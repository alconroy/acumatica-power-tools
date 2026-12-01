// Finds and unpacks project.xml from a customization package for the Customizations tab.
// Only three parts of a ZIP are requested from the source: its end record, its directory, and the
// project.xml entry. No other entry is unpacked or inspected, and for a package without an archive
// comment (every Acumatica export surveyed) no other entry's bytes are read at all.

/** Byte access to the chosen file. The panel backs it with File.slice, so only the requested ranges leave the disk. */
export interface ByteSource { size: number; read(start: number, end: number): Promise<Uint8Array> }
export type PackageError = 'not-package' | 'no-project' | 'unsupported' | 'too-large' | 'no-inflate' | 'unreadable';
export interface PackageLimits { xmlBytes: number; directoryBytes: number }
/** `from` tells a package's project.xml from a loose file, so a parse failure can be worded for each. */
export type PackageResult = { xml: string; from: 'zip' | 'file' } | { error: PackageError; detail?: string };

export const PACKAGE_LIMITS: PackageLimits = { xmlBytes: 64 * 2 ** 20, directoryBytes: 8 * 2 ** 20 };

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50;
/** The end record is 22 bytes and may be followed by a comment of up to 65,535 bytes. */
const END_SIZE = 22, TAIL = END_SIZE + 0xFFFF;

class Failure extends Error {
  constructor(readonly code: PackageError, readonly detail?: string) { super(code); }
}
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export async function readProjectXml(source: ByteSource, limits: PackageLimits = PACKAGE_LIMITS): Promise<PackageResult> {
  // A read the browser refuses (the file moved, or was a folder) is told apart from a file that is not a package.
  const read = async (start: number, end: number) => {
    let bytes: Uint8Array;
    try { bytes = await source.read(start, end); } catch { throw new Failure('unreadable'); }
    if (bytes.length !== end - start) throw new Failure('unreadable');
    return bytes;
  };
  try {
    if (source.size < 4) throw new Failure('not-package');
    const signature = view(await read(0, 4)).getUint32(0, true);
    if (signature === END) throw new Failure('no-project');
    if (signature !== LOCAL) {
      if (source.size > limits.xmlBytes) throw new Failure('too-large');
      return { xml: new TextDecoder().decode(await read(0, source.size)), from: 'file' };
    }
    return { xml: new TextDecoder().decode(await projectEntry(source.size, read, limits)), from: 'zip' };
  } catch (error) {
    if (error instanceof Failure) return error.detail ? { error: error.code, detail: error.detail } : { error: error.code };
    return { error: 'not-package' };
  }
}

async function projectEntry(size: number, read: (start: number, end: number) => Promise<Uint8Array>, limits: PackageLimits): Promise<Uint8Array> {
  // A package without an archive comment ends with the end record, so its last 22 bytes are enough and no
  // other entry's bytes are touched. Only when a comment follows is the wider tail searched.
  if (size < END_SIZE) throw new Failure('not-package');
  let tailStart = size - END_SIZE, tail = await read(tailStart, size), tailView = view(tail), end = -1;
  if (tailView.getUint32(0, true) === END && tailView.getUint16(20, true) === 0) end = 0;
  else {
    tailStart = Math.max(0, size - TAIL); tail = await read(tailStart, size); tailView = view(tail);
    for (let at = tail.length - END_SIZE; at >= 0; at--) if (tailView.getUint32(at, true) === END) { end = at; break; }
  }
  if (end < 0) throw new Failure('not-package');
  const entries = tailView.getUint16(end + 10, true), directorySize = tailView.getUint32(end + 12, true), directoryStart = tailView.getUint32(end + 16, true);
  if (tailView.getUint16(end + 4, true) || tailView.getUint16(end + 6, true)) throw new Failure('unsupported', 'multi-disk');
  if (entries === 0xFFFF || directorySize === 0xFFFFFFFF || directoryStart === 0xFFFFFFFF) throw new Failure('unsupported', 'ZIP64');
  if (directorySize > limits.directoryBytes) throw new Failure('too-large');
  if (directoryStart + directorySize > tailStart + end) throw new Failure('not-package');

  const directory = await read(directoryStart, directoryStart + directorySize), entry = view(directory), names = new TextDecoder();
  for (let at = 0, index = 0; index < entries && at + 46 <= directory.length; index++) {
    if (entry.getUint32(at, true) !== CENTRAL) throw new Failure('not-package');
    const nameLength = entry.getUint16(at + 28, true);
    const name = names.decode(directory.subarray(at + 46, at + 46 + nameLength));
    // Only an entry at the top level counts; "backup/project.xml" belongs to something else.
    if (name.toLowerCase() === 'project.xml') {
      return unpack({
        flags: entry.getUint16(at + 8, true), method: entry.getUint16(at + 10, true),
        packed: entry.getUint32(at + 20, true), unpacked: entry.getUint32(at + 24, true), offset: entry.getUint32(at + 42, true)
      }, size, read, limits);
    }
    at += 46 + nameLength + entry.getUint16(at + 30, true) + entry.getUint16(at + 32, true);
  }
  throw new Failure('no-project');
}

interface Entry { flags: number; method: number; packed: number; unpacked: number; offset: number }
async function unpack(entry: Entry, size: number, read: (start: number, end: number) => Promise<Uint8Array>, limits: PackageLimits): Promise<Uint8Array> {
  if (entry.flags & 1) throw new Failure('unsupported', 'encrypted');
  if (entry.packed === 0xFFFFFFFF || entry.unpacked === 0xFFFFFFFF || entry.offset === 0xFFFFFFFF) throw new Failure('unsupported', 'ZIP64');
  if (entry.method !== 0 && entry.method !== 8) throw new Failure('unsupported', `method ${entry.method}`);
  if (entry.unpacked > limits.xmlBytes) throw new Failure('too-large');
  if (entry.offset + 30 > size) throw new Failure('not-package');
  // The data follows the local header, whose name and extra lengths can differ from the directory's.
  const header = view(await read(entry.offset, entry.offset + 30));
  if (header.getUint32(0, true) !== LOCAL) throw new Failure('not-package');
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (start + entry.packed > size) throw new Failure('not-package');
  const packed = await read(start, start + entry.packed);
  if (entry.method === 0) {
    if (packed.length > limits.xmlBytes) throw new Failure('too-large');
    return packed;
  }
  return inflate(packed, limits.xmlBytes);
}

/** Inflates raw deflate data, stopping once the output passes the limit whatever size the ZIP declared. */
async function inflate(packed: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') throw new Failure('no-inflate');
  let stream: DecompressionStream;
  try { stream = new DecompressionStream('deflate-raw'); } catch { throw new Failure('no-inflate'); }
  const writer = stream.writable.getWriter(), reader = stream.readable.getReader();
  // A failed write surfaces through the reader, so its own rejection is not reported twice.
  void writer.write(packed as unknown as BufferSource).then(() => writer.close()).catch(() => undefined);
  const chunks: Uint8Array[] = []; let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { void reader.cancel().catch(() => undefined); throw new Failure('too-large'); }
      chunks.push(value);
    }
  } catch (error) {
    throw error instanceof Failure ? error : new Failure('not-package');
  }
  const output = new Uint8Array(total); let at = 0;
  for (const chunk of chunks) { output.set(chunk, at); at += chunk.length; }
  return output;
}
