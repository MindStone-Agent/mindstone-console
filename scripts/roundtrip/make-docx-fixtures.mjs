#!/usr/bin/env node
/**
 * Writes the two small .docx fixtures that the document round-trip rows read
 * (packages/api/src/files/documents/roundtrip.spec.ts):
 *
 * - revisions-customxml.docx: a heading, escaped markup characters, a block and an
 *   inline w:customXml, a moved run (w:moveTo and w:moveFrom), a HYPERLINK field
 *   with an unquoted address, and a table.
 * - stray-field-end.docx: a paragraph whose field end has no field begin.
 *
 * Every zip entry has a fixed date, so the files are byte for byte the same on
 * every run. Run it from the repository root:
 *
 *   node scripts/roundtrip/make-docx-fixtures.mjs
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'packages/api/src/files/documents');
const require = createRequire(import.meta.url);
const JSZip = require('jszip');

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';

const RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner) => `<w:p>${inner}</w:p>`;

const REVISIONS_BODY = [
  '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + run('Round trip fixture') + '</w:p>',
  para(run('Plain paragraph with &lt;b&gt;angle&lt;/b&gt; text &amp; an ampersand.')),
  '<w:customXml w:element="clause">' +
    para(run('Text inside a customXml block.')) +
    '</w:customXml>',
  para('<w:customXml w:element="inline">' + run('Inline customXml run.') + '</w:customXml>'),
  para(
    '<w:moveTo w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z">' +
      run('Moved run (moveTo).') +
      '</w:moveTo>',
  ),
  para(
    '<w:moveFrom w:id="2" w:author="a" w:date="2026-01-01T00:00:00Z">' +
      run('Moved-away run (moveFrom).') +
      '</w:moveFrom>',
  ),
  para(
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> HYPERLINK https://example.com/unquoted </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      run('unquoted field link') +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
  ),
  '<w:tbl><w:tr>' +
    `<w:tc>${para(run('A1'))}</w:tc>` +
    `<w:tc>${para(run('B1'))}</w:tc>` +
    '</w:tr></w:tbl>',
].join('');

const STRAY_FIELD_END_BODY = [
  para(run('Text before a field end without a field begin.')),
  para(run('Stray field end follows') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'),
  para(run('Text after it.')),
].join('');

const DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

async function writeDocx(name, body) {
  const zip = new JSZip();
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document ${NS}><w:body>${body}</w:body></w:document>`;
  for (const [path, data] of [
    ['[Content_Types].xml', CONTENT_TYPES],
    ['_rels/.rels', RELS],
    ['word/document.xml', document],
  ]) {
    zip.file(path, data, { date: DATE, createFolders: false });
  }
  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    platform: 'UNIX',
  });
  writeFileSync(join(OUT, name), buffer);
  console.log(`wrote ${join('packages/api/src/files/documents', name)} (${buffer.length} bytes)`);
}

await writeDocx('revisions-customxml.docx', REVISIONS_BODY);
await writeDocx('stray-field-end.docx', STRAY_FIELD_END_BODY);
