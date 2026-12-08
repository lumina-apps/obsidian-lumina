import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { SafeZipReader, ZipLimitError } from './zipSafety';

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
		expect(await reader.readText('doc.xml')).toBe('<root>안녕하세요 Lumina</root>');
		expect(await reader.readText('missing.xml')).toBeNull();
	});
});
