import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { zipSync, strToU8 } from 'fflate';
import { SafeZipReader, ZipLimitError } from '../../../core/parsers/zipSafety';

describe('SafeZipReader', () => {
	it('엔트리 수가 상한을 초과하면 ZipLimitError를 던진다', async () => {
		const zip = new JSZip();
		zip.file('a.txt', '1');
		zip.file('b.txt', '2');
		zip.file('c.txt', '3');
		zip.file('d.txt', '4');
		const buffer = await zip.generateAsync({ type: 'arraybuffer' });

		await expect(SafeZipReader.load(buffer, { maxEntries: 3 })).rejects.toBeInstanceOf(ZipLimitError);
	});

	it('고압축 데이터의 누적 해제 크기가 상한을 초과하면 즉시 중단한다', async () => {
		const zip = new JSZip();
		zip.file('bomb.xml', 'A'.repeat(4000));
		const buffer = await zip.generateAsync({
			type: 'arraybuffer',
			compression: 'DEFLATE',
			compressionOptions: { level: 9 },
		});

		const reader = await SafeZipReader.load(buffer, { maxTotalBytes: 1024 });
		await expect(reader.readText('bomb.xml')).rejects.toBeInstanceOf(ZipLimitError);
	});

	it('다중 엔트리 합산 해제 크기가 상한을 넘으면 두 번째 엔트리에서 차단한다', async () => {
		const zip = new JSZip();
		zip.file('part1.txt', 'X'.repeat(600));
		zip.file('part2.txt', 'Y'.repeat(600));
		const buffer = await zip.generateAsync({ type: 'arraybuffer' });

		const reader = await SafeZipReader.load(buffer, { maxTotalBytes: 1000 });
		expect(await reader.readText('part1.txt')).toBe('X'.repeat(600));
		await expect(reader.readText('part2.txt')).rejects.toBeInstanceOf(ZipLimitError);
	});

	it('제한 이내의 UTF-8 다국어 엔트리는 정상 디코딩하고 없는 경로는 null을 반환한다', async () => {
		const zip = new JSZip();
		zip.file('doc.xml', '<root>안녕하세요 Lumina</root>');
		const buffer = await zip.generateAsync({ type: 'arraybuffer' });

		const reader = await SafeZipReader.load(buffer);
		expect(reader.hasEntry('doc.xml')).toBe(true);
		expect(reader.hasEntry('missing.xml')).toBe(false);
		expect(reader.listEntries()).toContain('doc.xml');
		expect(await reader.readText('doc.xml')).toBe('<root>안녕하세요 Lumina</root>');
		expect(await reader.readText('missing.xml')).toBeNull();
	});

	it('비-ZIP(일반 CSV 텍스트) 및 빈 버퍼는 ZipLimitError가 아닌 일반 Error를 던진다', async () => {
		const csvBuffer = strToU8('Date,Value\n2026-12-24,42').buffer as ArrayBuffer;
		const emptyBuffer = new ArrayBuffer(0);

		for (const buf of [csvBuffer, emptyBuffer]) {
			let caught: unknown;
			try {
				await SafeZipReader.load(buf);
			} catch (err) {
				caught = err;
			}
			expect(caught).toBeInstanceOf(Error);
			expect(caught).not.toBeInstanceOf(ZipLimitError);
		}
	});

	it('무압축(STORE) 및 DEFLATE 혼합 엔트리를 모두 정상 디코딩한다', async () => {
		const zipped = zipSync({
			'stored.txt': [strToU8('hello stored'), { level: 0 }],
			'deflated.txt': [strToU8('hello deflated '.repeat(20)), { level: 9 }],
		});
		const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer;

		const reader = await SafeZipReader.load(buffer);
		expect(reader.listEntries().sort()).toEqual(['deflated.txt', 'stored.txt']);
		expect(await reader.readText('stored.txt')).toBe('hello stored');
		expect(await reader.readText('deflated.txt')).toBe('hello deflated '.repeat(20));
	});

	it('헤더의 originalSize가 실제보다 작게 위조된 스트리밍 Zip Bomb도 해제 도중 즉시 차단한다', async () => {
		const payload = strToU8('Z'.repeat(5000));
		const zipped = zipSync({
			'spoofed.xml': [payload, { level: 9 }],
		});
		// Local File Header의 uncompressed size 필드(offset 22, uint32 LE)를 10바이트로 위조
		const tampered = new Uint8Array(zipped);
		const view = new DataView(tampered.buffer, tampered.byteOffset, tampered.byteLength);
		view.setUint32(22, 10, true);
		const buffer = tampered.buffer.slice(tampered.byteOffset, tampered.byteOffset + tampered.byteLength) as ArrayBuffer;

		const reader = await SafeZipReader.load(buffer, { maxTotalBytes: 1024 });
		await expect(reader.readText('spoofed.xml')).rejects.toBeInstanceOf(ZipLimitError);
	});
});
