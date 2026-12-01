// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { PACKAGE_LIMITS, readProjectXml, type ByteSource } from '../../packages/core/src/package-zip';

const XML = '<Customization level="" description="Fictional" product-version="26.100"><Page path="~/pages/zz/zz301000.aspx" /></Customization>';
const text = (value: string) => new TextEncoder().encode(value);

interface ZipEntry { name: string; data: Uint8Array | string; method?: number; flags?: number; localExtra?: number; directoryExtra?: number; declared?: number }
interface Layout { bytes: Uint8Array; ranges: Record<string, [number, number]> }
/** Builds a ZIP byte by byte so each odd case can be made exactly; `ranges` records where every part landed. */
function zip(entries: ZipEntry[], options: { comment?: string; patchEnd?: (end: DataView) => void } = {}): Layout {
  const parts: Uint8Array[] = [], directory: Uint8Array[] = [], ranges: Layout['ranges'] = {};
  let offset = 0;
  for (const entry of entries) {
    const raw = typeof entry.data === 'string' ? text(entry.data) : entry.data, method = entry.method ?? 8;
    const packed = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw, name = text(entry.name);
    const local = new Uint8Array(30 + name.length + (entry.localExtra || 0)), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(6, entry.flags || 0, true); lv.setUint16(8, method, true);
    lv.setUint32(18, packed.length, true); lv.setUint32(22, entry.declared ?? raw.length, true);
    lv.setUint16(26, name.length, true); lv.setUint16(28, entry.localExtra || 0, true); local.set(name, 30);
    const central = new Uint8Array(46 + name.length + (entry.directoryExtra || 0)), cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(8, entry.flags || 0, true); cv.setUint16(10, method, true);
    cv.setUint32(20, packed.length, true); cv.setUint32(24, entry.declared ?? raw.length, true);
    cv.setUint16(28, name.length, true); cv.setUint16(30, entry.directoryExtra || 0, true); cv.setUint32(42, offset, true); central.set(name, 46);
    ranges[entry.name] = [offset, offset + local.length + packed.length];
    parts.push(local, packed); directory.push(central); offset += local.length + packed.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0), comment = text(options.comment || '');
  const end = new Uint8Array(22 + comment.length), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, directorySize, true); ev.setUint32(16, offset, true); ev.setUint16(20, comment.length, true); end.set(comment, 22);
  options.patchEnd?.(ev);
  ranges.directory = [offset, offset + directorySize]; ranges.tail = [offset + directorySize, offset + directorySize + end.length];
  const all = [...parts, ...directory, end], bytes = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0; for (const part of all) { bytes.set(part, at); at += part.length; }
  return { bytes, ranges };
}
function source(bytes: Uint8Array) {
  const reads: [number, number][] = [];
  const byteSource: ByteSource = { size: bytes.length, read: async (start, end) => { reads.push([start, end]); return bytes.slice(start, end); } };
  return { byteSource, reads };
}
const open = (bytes: Uint8Array, limits = PACKAGE_LIMITS) => readProjectXml(source(bytes).byteSource, limits);
const OTHER = { name: 'Bin/Fictional.Loyalty.dll', data: 'SECRET-COMPILED-CODE'.repeat(40) };

it('unpacks a deflated project.xml, the layout Acumatica exports', async () => {
  expect(await open(zip([{ name: 'project.xml', data: XML }, OTHER]).bytes)).toEqual({ xml: XML, from: 'zip' });
});

it('reads a stored project.xml and one that is not the first entry, whatever the case of its name', async () => {
  expect(await open(zip([{ name: 'project.xml', data: XML, method: 0 }]).bytes)).toEqual({ xml: XML, from: 'zip' });
  expect(await open(zip([OTHER, { name: 'screens/ZZ/ZZ301000/ZZ301000.html', data: '<template />' }, { name: 'Project.XML', data: XML }]).bytes)).toEqual({ xml: XML, from: 'zip' });
});

it('requests only the end record, the directory and the project.xml entry', async () => {
  const layout = zip([OTHER, { name: 'project.xml', data: XML }, { name: 'screens/ZZ/ZZ301000/ZZ301000.ts', data: 'SECRET-SCREEN-CODE'.repeat(40) }]);
  const { byteSource, reads } = source(layout.bytes);
  expect(await readProjectXml(byteSource)).toEqual({ xml: XML, from: 'zip' });
  // The first four bytes tell a ZIP from a loose file; they belong to whichever entry comes first.
  const allowed = [[0, 4], layout.ranges.tail, layout.ranges.directory, layout.ranges['project.xml']];
  expect(reads.length).toBeGreaterThanOrEqual(5);
  for (const [start, end] of reads) expect(allowed.some(([from, to]) => start >= from && end <= to)).toBe(true);
});

it('searches a wider tail only when an archive comment follows the end record', async () => {
  const layout = zip([{ name: 'project.xml', data: XML }, OTHER], { comment: 'exported by a fictional tool' });
  const { byteSource, reads } = source(layout.bytes);
  expect(await readProjectXml(byteSource)).toEqual({ xml: XML, from: 'zip' });
  expect(reads.slice(0, 3)).toEqual([[0, 4], [layout.bytes.length - 22, layout.bytes.length], [0, layout.bytes.length]]);
});

it('finds the end record before an archive comment and honours an extra field on the local header only', async () => {
  expect(await open(zip([{ name: 'project.xml', data: XML }], { comment: 'exported by a fictional tool' }).bytes)).toEqual({ xml: XML, from: 'zip' });
  expect(await open(zip([{ name: 'project.xml', data: XML, localExtra: 28 }, OTHER]).bytes)).toEqual({ xml: XML, from: 'zip' });
  expect(await open(zip([{ name: 'project.xml', data: XML, directoryExtra: 12 }, OTHER]).bytes)).toEqual({ xml: XML, from: 'zip' });
});

it('says a ZIP without a top-level project.xml is not a package', async () => {
  expect(await open(zip([OTHER]).bytes)).toEqual({ error: 'no-project' });
  expect(await open(zip([{ name: 'backup/project.xml', data: XML }]).bytes)).toEqual({ error: 'no-project' });
  expect(await open(zip([]).bytes)).toEqual({ error: 'no-project' });
});

it('refuses encrypted, ZIP64, multi-disk and unusually compressed packages with the reason', async () => {
  expect(await open(zip([{ name: 'project.xml', data: XML, flags: 1 }]).bytes)).toEqual({ error: 'unsupported', detail: 'encrypted' });
  expect(await open(zip([{ name: 'project.xml', data: XML, method: 0, declared: 0xFFFFFFFF }]).bytes)).toEqual({ error: 'unsupported', detail: 'ZIP64' });
  expect(await open(zip([{ name: 'project.xml', data: XML }], { patchEnd: end => end.setUint16(10, 0xFFFF, true) }).bytes)).toEqual({ error: 'unsupported', detail: 'ZIP64' });
  expect(await open(zip([{ name: 'project.xml', data: XML }], { patchEnd: end => end.setUint16(4, 1, true) }).bytes)).toEqual({ error: 'unsupported', detail: 'multi-disk' });
  expect(await open(zip([{ name: 'project.xml', data: XML, method: 12 }]).bytes)).toEqual({ error: 'unsupported', detail: 'method 12' });
});

it('stops at the size limit even when the ZIP declares a smaller size', async () => {
  const big = '<Customization>' + '<Page path="x" />'.repeat(5000) + '</Customization>', limits = { xmlBytes: 4096, directoryBytes: 4096 };
  expect(await open(zip([{ name: 'project.xml', data: big }]).bytes, limits)).toEqual({ error: 'too-large' });
  expect(await open(zip([{ name: 'project.xml', data: big, declared: 100 }]).bytes, limits)).toEqual({ error: 'too-large' });
  expect(await open(zip([{ name: 'project.xml', data: big, method: 0, declared: 100 }]).bytes, limits)).toEqual({ error: 'too-large' });
  expect(await open(text(big), limits)).toEqual({ error: 'too-large' });
  expect(await open(zip([{ name: 'project.xml', data: XML }], { patchEnd: end => end.setUint32(12, 5000, true) }).bytes, limits)).toEqual({ error: 'too-large' });
});

it('reports damaged or cut-off archives as not a package', async () => {
  const { bytes } = zip([{ name: 'project.xml', data: XML }, OTHER]);
  expect(await open(bytes.slice(0, bytes.length - 30))).toEqual({ error: 'not-package' });
  expect(await open(bytes.slice(0, 3))).toEqual({ error: 'not-package' });
  const corrupt = zip([{ name: 'project.xml', data: XML }]); corrupt.bytes.fill(0xFF, 45, 60);
  expect(await open(corrupt.bytes)).toEqual({ error: 'not-package' });
  expect(await open(zip([{ name: 'project.xml', data: XML }], { patchEnd: end => end.setUint32(16, 900_000, true) }).bytes)).toEqual({ error: 'not-package' });
});

it('returns a loose file as text for the caller to parse, without its byte-order mark', async () => {
  expect(await open(text(XML))).toEqual({ xml: XML, from: 'file' });
  const marked = new Uint8Array([0xEF, 0xBB, 0xBF, ...text(XML)]);
  expect(await open(marked)).toEqual({ xml: XML, from: 'file' });
  expect(await open(text('just some notes'))).toEqual({ xml: 'just some notes', from: 'file' });
});

it('reports a file the browser will not read, and a browser that cannot inflate', async () => {
  expect(await readProjectXml({ size: 500, read: async () => { throw new Error('NotReadableError'); } })).toEqual({ error: 'unreadable' });
  expect(await readProjectXml({ size: 500, read: async () => new Uint8Array(0) })).toEqual({ error: 'unreadable' });
  vi.stubGlobal('DecompressionStream', undefined);
  expect(await open(zip([{ name: 'project.xml', data: XML }]).bytes)).toEqual({ error: 'no-inflate' });
  expect(await open(zip([{ name: 'project.xml', data: XML, method: 0 }]).bytes)).toEqual({ xml: XML, from: 'zip' });
  vi.unstubAllGlobals();
});
