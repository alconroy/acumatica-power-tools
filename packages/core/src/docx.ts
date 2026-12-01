// A small writer for Word documents (.docx): headings, paragraphs, a boxed note, and tables of tests with
// clickable Pass / Fail / Other boxes. It builds the file in memory from plain data and has no dependency.
// A .docx is a ZIP of XML parts; entries are stored uncompressed, which every reader accepts.

export interface TestRow { id: string; test: string; expected: string }
export type DocBlock =
  | { kind: 'title' | 'heading1' | 'heading2' | 'text' | 'small'; text: string }
  | { kind: 'callout'; title: string; lines: string[] }
  | { kind: 'bullets'; items: string[] }
  | { kind: 'facts'; rows: [label: string, value: string][] }
  | { kind: 'tests'; rows: TestRow[] }
  | { kind: 'signoff'; roles: string[] }
  | { kind: 'pageBreak' };
export interface DocMeta { /** Shown in the footer beside the page number. */ footer: string }

export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const RESULT_COLUMNS = ['Pass', 'Fail', 'Other'] as const;

// A4 landscape with 0.5 inch margins, in twentieths of a point.
const PAGE = { width: 16838, height: 11906, margin: 720 };
const USABLE = PAGE.width - 2 * PAGE.margin;
/** #, Test, Expected result, Pass, Fail, Other, Notes. */
const TEST_COLUMNS = [800, 5300, 4700, 600, 600, 700, USABLE - 12700];
const TEST_HEADINGS = ['#', 'Test', 'Expected result', ...RESULT_COLUMNS, 'Notes'];
const FACT_COLUMNS = [3000, USABLE - 3000];
const SIGNOFF_COLUMNS = [2600, 3400, 2000, 4200, USABLE - 12200];
const ACCENT = 'AE1800', RULE = 'A6A6A6', HEAD_FILL = 'E7E6E6', NOTE_FILL = 'FDECEA', NOTE_RULE = 'C00000';

/** Text from a package can hold anything; XML allows neither markup characters nor most control characters. */
export function xmlText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const run = (text: string, bold = false) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>`;
const paragraph = (inner: string, properties = '') => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${inner}</w:p>`;
const styled = (style: string, text: string) => paragraph(run(text), `<w:pStyle w:val="${style}"/>`);
/** A box the reader can click in Word; elsewhere it shows as an empty box to tick by hand. */
const CHECKBOX = '<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr>'
  + '<w:sdtContent><w:r><w:rPr><w:rFonts w:ascii="MS Gothic" w:eastAsia="MS Gothic" w:hAnsi="MS Gothic" w:hint="eastAsia"/></w:rPr><w:t>☐</w:t></w:r></w:sdtContent></w:sdt>';

function cell(width: number, inner: string, fill = ''): string {
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>${inner}</w:tc>`;
}
function table(widths: number[], rows: string[]): string {
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${RULE}"/>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>`
    + '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`
    // Word needs a paragraph between two tables, and after a table at the end of the body.
    + paragraph('', '<w:spacing w:after="0"/>');
}
const row = (cells: string[], header = false) => `<w:tr><w:trPr><w:cantSplit/>${header ? '<w:tblHeader/>' : ''}</w:trPr>${cells.join('')}</w:tr>`;
const headerRow = (widths: number[], headings: string[]) => row(headings.map((heading, index) => cell(widths[index], paragraph(run(heading, true)), HEAD_FILL)), true);
const centred = '<w:jc w:val="center"/>';

function block(item: DocBlock): string {
  switch (item.kind) {
    case 'title': return styled('Title', item.text);
    case 'heading1': return styled('Heading1', item.text);
    case 'heading2': return styled('Heading2', item.text);
    // A section's lead-in stays on the page of the table it introduces.
    case 'small': return paragraph(run(item.text), '<w:pStyle w:val="Small"/><w:keepNext/>');
    case 'text': return paragraph(run(item.text));
    case 'pageBreak': return paragraph('<w:r><w:br w:type="page"/></w:r>');
    case 'bullets': return item.items.map(text => paragraph(run('•  ' + text), '<w:spacing w:after="40"/><w:ind w:left="360" w:hanging="240"/>')).join('');
    case 'callout': {
      // Paragraphs that share a border and shading are drawn by Word as one box.
      const sides = ['top', 'left', 'bottom', 'right'].map(side => `<w:${side} w:val="single" w:sz="12" w:space="6" w:color="${NOTE_RULE}"/>`).join('');
      const boxed = (inner: string) => paragraph(inner, `<w:keepLines/><w:pBdr>${sides}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${NOTE_FILL}"/><w:spacing w:before="0" w:after="60"/><w:ind w:left="160" w:right="160"/>`);
      return [boxed(run(item.title, true)), ...item.lines.map(text => boxed(run(text)))].join('') + paragraph('', '<w:spacing w:after="0"/>');
    }
    case 'facts': return table(FACT_COLUMNS, item.rows.map(([label, value]) => row([cell(FACT_COLUMNS[0], paragraph(run(label, true)), HEAD_FILL), cell(FACT_COLUMNS[1], paragraph(run(value)))])));
    case 'tests': return table(TEST_COLUMNS, [headerRow(TEST_COLUMNS, TEST_HEADINGS), ...item.rows.map(test => row([
      cell(TEST_COLUMNS[0], paragraph(run(test.id))), cell(TEST_COLUMNS[1], paragraph(run(test.test))), cell(TEST_COLUMNS[2], paragraph(run(test.expected))),
      ...RESULT_COLUMNS.map((_, index) => cell(TEST_COLUMNS[3 + index], paragraph(CHECKBOX, centred))), cell(TEST_COLUMNS[6], paragraph(''))
    ]))]);
    case 'signoff': return table(SIGNOFF_COLUMNS, [headerRow(SIGNOFF_COLUMNS, ['Role', 'Name', 'Date', 'Overall result', 'Signature']), ...item.roles.map(role => row([
      cell(SIGNOFF_COLUMNS[0], paragraph(run(role, true))), cell(SIGNOFF_COLUMNS[1], paragraph('')), cell(SIGNOFF_COLUMNS[2], paragraph('')),
      cell(SIGNOFF_COLUMNS[3], paragraph(RESULT_COLUMNS.map(result => CHECKBOX + run(` ${result}     `)).join(''))), cell(SIGNOFF_COLUMNS[4], paragraph('', '<w:spacing w:before="240" w:after="240"/>'))
    ]))]);
  }
}

const NAMESPACES = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
  + 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const field = (code: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const style = (id: string, name: string, properties: string, basedOn = 'Normal') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ''}<w:qFormat/>${properties}</w:style>`;
const STYLES = `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
  + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>'
  + '<w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
  + style('Title', 'Title', '<w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr>')
  + style('Heading1', 'heading 1', `<w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="${ACCENT}"/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr>`)
  + style('Heading2', 'heading 2', '<w:pPr><w:keepNext/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>')
  + style('Small', 'Small', '<w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:color w:val="595959"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>')
  + '</w:styles>';
const CONTENT_TYPES = `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
  + '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
  + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships', OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ROOT_RELS = `${XML}<Relationships xmlns="${RELATIONSHIPS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`;
const DOCUMENT_RELS = `${XML}<Relationships xmlns="${RELATIONSHIPS}"><Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${OFFICE}/footer" Target="footer1.xml"/></Relationships>`;

/** The XML parts of the document, by their path inside the file. */
export function docxParts(blocks: DocBlock[], meta: DocMeta): Record<string, string> {
  const section = `<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}" w:orient="landscape"/>`
    + `<w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>`;
  return {
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'word/document.xml': `${XML}<w:document ${NAMESPACES}><w:body>${blocks.map(block).join('')}${section}</w:body></w:document>`,
    'word/styles.xml': STYLES,
    'word/footer1.xml': `${XML}<w:ftr ${NAMESPACES}>${paragraph(run(`${meta.footer}  ·  Page `) + field('PAGE') + run(' of ') + field('NUMPAGES'), '<w:pStyle w:val="Small"/><w:jc w:val="right"/>')}</w:ftr>`,
    'word/_rels/document.xml.rels': DOCUMENT_RELS
  };
}
export function docxBytes(blocks: DocBlock[], meta: DocMeta): Uint8Array {
  const encoder = new TextEncoder();
  return storedZip(Object.entries(docxParts(blocks, meta)).map(([name, text]) => ({ name, data: encoder.encode(text) })));
}

// ---------- ZIP, stored entries ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, index) => { let value = index; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF;
  for (let index = 0; index < data.length; index++) crc = CRC_TABLE[(crc ^ data[index]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
/** Writes a ZIP whose entries are stored as they are. Names must be ASCII; a fixed date keeps the bytes the same for the same content. */
export function storedZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder(), parts: Uint8Array[] = [], directory: Uint8Array[] = [];
  const DATE = (2026 - 1980) << 9 | 1 << 5 | 1;
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name), crc = crc32(entry.data);
    const local = new Uint8Array(30 + name.length), header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true); header.setUint16(4, 20, true); header.setUint16(12, DATE, true);
    header.setUint32(14, crc, true); header.setUint32(18, entry.data.length, true); header.setUint32(22, entry.data.length, true); header.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length), record = new DataView(central.buffer);
    record.setUint32(0, 0x02014b50, true); record.setUint16(4, 20, true); record.setUint16(6, 20, true); record.setUint16(14, DATE, true);
    record.setUint32(16, crc, true); record.setUint32(20, entry.data.length, true); record.setUint32(24, entry.data.length, true); record.setUint16(28, name.length, true); record.setUint32(42, offset, true);
    central.set(name, 46);
    parts.push(local, entry.data); directory.push(central); offset += local.length + entry.data.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0), end = new Uint8Array(22), record = new DataView(end.buffer);
  record.setUint32(0, 0x06054b50, true); record.setUint16(8, entries.length, true); record.setUint16(10, entries.length, true); record.setUint32(12, size, true); record.setUint32(16, offset, true);
  const all = [...parts, ...directory, end], bytes = new Uint8Array(offset + size + end.length);
  let at = 0; for (const part of all) { bytes.set(part, at); at += part.length; }
  return bytes;
}
