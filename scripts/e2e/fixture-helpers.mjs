/**
 * E2E 테스트 전용 경량 바이너리 픽스처 생성 헬퍼.
 * 외부 파일이나 네트워크 의존성 없이 유효한 PDF/ZIP/DOCX/XLSX/PPTX/EPUB 바이트를 생성합니다.
 */

const textEncoder = new TextEncoder();

/**
 * PDF 문자열 리터럴(`(...)`) 내부 특수문자를 이스케이프합니다.
 * @param {string} text
 * @returns {string}
 */
function escapePdfLiteral(text) {
	return String(text ?? '')
		.replace(/\\/g, '\\\\')
		.replace(/\(/g, '\\(')
		.replace(/\)/g, '\\)')
		.replace(/[\r\n]+/g, ' ')
		.replace(/[^\x20-\x7E]/g, '?');
}

/**
 * XML 특수문자를 이스케이프합니다.
 * @param {string} text
 * @returns {string}
 */
function escapeXml(text) {
	return String(text ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/**
 * 지정된 페이지 수와 텍스트를 포함한 유효한 PDF 1.4 바이너리(`Uint8Array`)를 생성합니다.
 * @param {string[]} [pageTexts=['Lumina E2E PDF Page 1']]
 * @returns {Uint8Array}
 */
export function buildMinimalPdfBytes(pageTexts = ['Lumina E2E PDF Page 1']) {
	const pages = Array.isArray(pageTexts) && pageTexts.length > 0 ? pageTexts : ['Lumina E2E PDF Page 1'];
	const pageCount = pages.length;

	// 객체 ID 할당:
	// 1: Catalog, 2: Pages, 3: Helvetica Font
	// 각 페이지 i (0-based): Page = 4 + i*2, Contents = 5 + i*2
	const fontObjId = 3;
	const objects = new Map();

	const kidsRefs = [];
	for (let i = 0; i < pageCount; i++) {
		const pageObjId = 4 + i * 2;
		const contentObjId = 5 + i * 2;
		kidsRefs.push(`${pageObjId} 0 R`);

		const literal = escapePdfLiteral(pages[i]);
		const streamBody = `BT /F1 12 Tf 72 720 Td (${literal}) Tj ET`;
		const streamByteLen = textEncoder.encode(streamBody).length;

		objects.set(
			pageObjId,
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`,
		);
		objects.set(
			contentObjId,
			`<< /Length ${streamByteLen} >>\nstream\n${streamBody}\nendstream`,
		);
	}

	objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
	objects.set(2, `<< /Type /Pages /Kids [${kidsRefs.join(' ')}] /Count ${pageCount} >>`);
	objects.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

	const totalObjs = 3 + pageCount * 2;
	const chunks = ['%PDF-1.4\n'];
	let byteOffset = textEncoder.encode(chunks[0]).length;
	const offsets = new Array(totalObjs + 1).fill(0);

	for (let objId = 1; objId <= totalObjs; objId++) {
		offsets[objId] = byteOffset;
		const block = `${objId} 0 obj\n${objects.get(objId)}\nendobj\n`;
		chunks.push(block);
		byteOffset += textEncoder.encode(block).length;
	}

	const xrefOffset = byteOffset;
	const xrefLines = [`xref\n0 ${totalObjs + 1}\n`, '0000000000 65535 f \n'];
	for (let objId = 1; objId <= totalObjs; objId++) {
		xrefLines.push(`${String(offsets[objId]).padStart(10, '0')} 00000 n \n`);
	}
	xrefLines.push(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

	chunks.push(xrefLines.join(''));
	return textEncoder.encode(chunks.join(''));
}

// ── 표준 CRC-32 테이블 (ZIP Stored 아카이브용) ──────────────────────────────────
const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(bytes) {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

/**
 * Stored(비압축) 방식의 표준 ZIP 아카이브(`Uint8Array`)를 생성합니다.
 * @param {Array<{ name: string, data: string | Uint8Array }>} entries
 * @returns {Uint8Array}
 */
export function buildMinimalZipBytes(entries) {
	const localChunks = [];
	const centralChunks = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBytes = textEncoder.encode(entry.name);
		const dataBytes = typeof entry.data === 'string' ? textEncoder.encode(entry.data) : new Uint8Array(entry.data);
		const crc = crc32(dataBytes);

		// Local File Header (30 bytes + name)
		const lfh = new Uint8Array(30 + nameBytes.length);
		const lfhView = new DataView(lfh.buffer);
		lfhView.setUint32(0, 0x04034b50, true);
		lfhView.setUint16(4, 20, true); // version needed
		lfhView.setUint16(6, 0x0800, true); // UTF-8 filename flag
		lfhView.setUint16(8, 0, true); // compression: 0 (store)
		lfhView.setUint16(10, 0, true); // mod time
		lfhView.setUint16(12, 0x5421, true); // mod date
		lfhView.setUint32(14, crc, true);
		lfhView.setUint32(18, dataBytes.length, true);
		lfhView.setUint32(22, dataBytes.length, true);
		lfhView.setUint16(26, nameBytes.length, true);
		lfhView.setUint16(28, 0, true); // extra length
		lfh.set(nameBytes, 30);

		localChunks.push(lfh, dataBytes);

		// Central Directory Header (46 bytes + name)
		const cdh = new Uint8Array(46 + nameBytes.length);
		const cdhView = new DataView(cdh.buffer);
		cdhView.setUint32(0, 0x02014b50, true);
		cdhView.setUint16(4, 20, true); // version made by
		cdhView.setUint16(6, 20, true); // version needed
		cdhView.setUint16(8, 0x0800, true); // UTF-8
		cdhView.setUint16(10, 0, true); // store
		cdhView.setUint16(12, 0, true);
		cdhView.setUint16(14, 0x5421, true);
		cdhView.setUint32(16, crc, true);
		cdhView.setUint32(20, dataBytes.length, true);
		cdhView.setUint32(24, dataBytes.length, true);
		cdhView.setUint16(28, nameBytes.length, true);
		cdhView.setUint16(30, 0, true); // extra len
		cdhView.setUint16(32, 0, true); // comment len
		cdhView.setUint16(34, 0, true); // disk start
		cdhView.setUint16(36, 0, true); // internal attrs
		cdhView.setUint32(38, 0, true); // external attrs
		cdhView.setUint32(42, offset, true); // relative offset of local header
		cdh.set(nameBytes, 46);

		centralChunks.push(cdh);
		offset += lfh.length + dataBytes.length;
	}

	const centralDirOffset = offset;
	let centralDirSize = 0;
	for (const c of centralChunks) {
		centralDirSize += c.length;
	}

	// End of Central Directory (22 bytes)
	const eocd = new Uint8Array(22);
	const eocdView = new DataView(eocd.buffer);
	eocdView.setUint32(0, 0x06054b50, true);
	eocdView.setUint16(4, 0, true);
	eocdView.setUint16(6, 0, true);
	eocdView.setUint16(8, entries.length, true);
	eocdView.setUint16(10, entries.length, true);
	eocdView.setUint32(12, centralDirSize, true);
	eocdView.setUint32(16, centralDirOffset, true);
	eocdView.setUint16(20, 0, true);

	const totalSize = offset + centralDirSize + eocd.length;
	const result = new Uint8Array(totalSize);
	let cursor = 0;
	for (const chunk of localChunks) {
		result.set(chunk, cursor);
		cursor += chunk.length;
	}
	for (const chunk of centralChunks) {
		result.set(chunk, cursor);
		cursor += chunk.length;
	}
	result.set(eocd, cursor);
	return result;
}

/**
 * `DocxParser`가 파싱할 수 있는 최소 DOCX 바이너리(`Uint8Array`)를 생성합니다.
 * @param {string[]} paragraphs
 * @returns {Uint8Array}
 */
export function buildMinimalDocxBytes(paragraphs = ['Lumina E2E DOCX Paragraph']) {
	const parasXml = paragraphs
		.map((p) => `<w:p><w:r><w:t>${escapeXml(p)}</w:t></w:r></w:p>`)
		.join('');
	const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${parasXml}</w:body></w:document>`;
	const relsXml = `<?xml version="1.0" encoding="UTF-8"?>` +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
		`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
		`</Relationships>`;

	return buildMinimalZipBytes([
		{ name: '_rels/.rels', data: relsXml },
		{ name: 'word/document.xml', data: documentXml },
	]);
}

/**
 * `XlsxParser`가 파싱할 수 있는 최소 XLSX 바이너리(`Uint8Array`)를 생성합니다.
 * @param {string} [sheetName='E2ESheet']
 * @param {string[][]} [rows=[['ColA', 'ColB'], ['Val1', 'Val2']]]
 * @returns {Uint8Array}
 */
export function buildMinimalXlsxBytes(sheetName = 'E2ESheet', rows = [['ColA', 'ColB'], ['Val1', 'Val2']]) {
	const sharedStrings = [];
	const stringIdxMap = new Map();
	const getIdx = (val) => {
		const s = String(val ?? '');
		if (!stringIdxMap.has(s)) {
			stringIdxMap.set(s, sharedStrings.length);
			sharedStrings.push(s);
		}
		return stringIdxMap.get(s);
	};

	const colName = (idx) => {
		let n = idx + 1;
		let out = '';
		while (n > 0) {
			const rem = (n - 1) % 26;
			out = String.fromCharCode(65 + rem) + out;
			n = Math.floor((n - 1) / 26);
		}
		return out;
	};

	const rowsXml = rows
		.map((row, rIdx) => {
			const rowNum = rIdx + 1;
			const cellsXml = row
				.map((cell, cIdx) => {
					const sIdx = getIdx(cell);
					const ref = `${colName(cIdx)}${rowNum}`;
					return `<c r="${ref}" t="s"><v>${sIdx}</v></c>`;
				})
				.join('');
			return `<row r="${rowNum}">${cellsXml}</row>`;
		})
		.join('');

	const sstXml = `<?xml version="1.0" encoding="UTF-8"?>` +
		`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
		sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('') +
		`</sst>`;
	const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>` +
		`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
		`<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
	const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>` +
		`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;

	return buildMinimalZipBytes([
		{ name: 'xl/sharedStrings.xml', data: sstXml },
		{ name: 'xl/workbook.xml', data: workbookXml },
		{ name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
	]);
}

/**
 * `PptxParser`가 파싱할 수 있는 최소 PPTX 바이너리(`Uint8Array`)를 생성합니다.
 * @param {string[]} [slides=['Lumina E2E Slide 1']]
 * @returns {Uint8Array}
 */
export function buildMinimalPptxBytes(slides = ['Lumina E2E Slide 1']) {
	const entries = slides.map((text, idx) => {
		const slideNum = idx + 1;
		const xml = `<?xml version="1.0" encoding="UTF-8"?>` +
			`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
			`<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${escapeXml(text)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
		return { name: `ppt/slides/slide${slideNum}.xml`, data: xml };
	});
	return buildMinimalZipBytes(entries);
}

/**
 * `EpubParser`가 파싱할 수 있는 최소 EPUB 바이너리(`Uint8Array`)를 생성합니다.
 * @param {string} [title='Lumina E2E EPUB']
 * @param {string[]} [chapterTexts=['Lumina E2E Chapter 1']]
 * @returns {Uint8Array}
 */
export function buildMinimalEpubBytes(title = 'Lumina E2E EPUB', chapterTexts = ['Lumina E2E Chapter 1']) {
	const containerXml = `<?xml version="1.0" encoding="UTF-8"?>` +
		`<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
		`<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

	const manifestItems = chapterTexts
		.map((_, i) => `<item id="ch${i + 1}" href="ch${i + 1}.xhtml" media-type="application/xhtml+xml"/>`)
		.join('');
	const spineItems = chapterTexts
		.map((_, i) => `<itemref idref="ch${i + 1}"/>`)
		.join('');
	const opfXml = `<?xml version="1.0" encoding="UTF-8"?>` +
		`<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">${escapeXml(title)}</dc:title></metadata>` +
		`<manifest>${manifestItems}</manifest><spine>${spineItems}</spine></package>`;

	const entries = [
		{ name: 'mimetype', data: 'application/epub+zip' },
		{ name: 'META-INF/container.xml', data: containerXml },
		{ name: 'OEBPS/content.opf', data: opfXml },
	];

	chapterTexts.forEach((txt, i) => {
		const xhtml = `<?xml version="1.0" encoding="UTF-8"?>` +
			`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(title)}</title></head>` +
			`<body><p>${escapeXml(txt)}</p></body></html>`;
		entries.push({ name: `OEBPS/ch${i + 1}.xhtml`, data: xhtml });
	});

	return buildMinimalZipBytes(entries);
}

/**
 * `SafeZipReader`의 엔트리 수 상한(`MAX_ZIP_ENTRIES = 2000`)을 초과하는 초경량 ZIP 바이트를 생성합니다.
 * 압축 폭탄(ZIP bomb) 방어 로직 E2E 검증에 사용됩니다.
 * @param {number} [entryCount=2005]
 * @returns {Uint8Array}
 */
export function buildZipBombEntryLimitBytes(entryCount = 2005) {
	const count = Math.max(1, Number(entryCount) || 2005);
	const entries = new Array(count);
	for (let i = 0; i < count; i++) {
		entries[i] = { name: `entry_${i}.txt`, data: '' };
	}
	return buildMinimalZipBytes(entries);
}
