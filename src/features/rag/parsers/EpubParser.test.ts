import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { EpubParser } from '../../../core/parsers/EpubParser';

async function buildEpubBuffer(files: Record<string, string>): Promise<ArrayBuffer> {
	const zip = new JSZip();
	for (const [name, content] of Object.entries(files)) {
		zip.file(name, content);
	}
	return zip.generateAsync({ type: 'arraybuffer' });
}

describe('EpubParser', () => {
	it('spine 순서대로 XHTML 챕터 텍스트를 추출하고 script/style과 HTML 엔티티를 정리한다', async () => {
		const buffer = await buildEpubBuffer({
			'META-INF/container.xml': `<?xml version="1.0"?>
				<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
			'OEBPS/content.opf': `<?xml version="1.0"?>
				<package>
					<manifest>
						<item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
						<item media-type="application/xhtml+xml" id="ch1" href="ch1.xhtml"/>
					</manifest>
					<spine>
						<itemref idref="ch1"/>
						<itemref idref="ch2"/>
					</spine>
				</package>`,
			'OEBPS/ch1.xhtml': `<html><body><style>.a{color:red}</style><script>alert(1)</script><h1>Chapter 1 &amp; Intro</h1><p>Hello&nbsp;&#65;</p></body></html>`,
			'OEBPS/ch2.xhtml': `<html><body><p>&lt;Second&gt; &quot;Chapter&quot;</p></body></html>`,
		});

		const text = await EpubParser.parse(buffer);
		expect(text).toBe('Chapter 1 & Intro Hello A\n\n<Second> "Chapter"');
	});

	it('spine이 비어 있으면 manifest 항목을 폴백으로 파싱한다', async () => {
		const buffer = await buildEpubBuffer({
			'META-INF/container.xml': `<rootfile full-path="content.opf"/>`,
			'content.opf': `<package><manifest><item id="c1" href="chap.xhtml" media-type="application/xhtml+xml"/></manifest><spine/></package>`,
			'chap.xhtml': `<body>Only Chapter</body>`,
		});

		const text = await EpubParser.parse(buffer);
		expect(text).toBe('Only Chapter');
	});

	it('container.xml이 없거나 손상된 버퍼면 빈 문자열을 반환한다', async () => {
		const noContainer = await buildEpubBuffer({ 'dummy.txt': 'hi' });
		expect(await EpubParser.parse(noContainer)).toBe('');

		const invalidZip = new ArrayBuffer(16);
		new Uint8Array(invalidZip).set([0x50, 0x4b, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]);
		expect(await EpubParser.parse(invalidZip)).toBe('');
	});
});
