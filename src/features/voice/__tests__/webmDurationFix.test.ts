import { describe, it, expect } from 'vitest';
import { patchWebmDuration, patchWebmHeaderBytes } from '../audio/webmDurationFix';

function concat(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const total = arrays.reduce((acc, a) => acc + a.length, 0);
	const out = new Uint8Array(new ArrayBuffer(total));
	let offset = 0;
	for (const a of arrays) {
		out.set(a, offset);
		offset += a.length;
	}
	return out;
}

/** 테스트용 최소 WebM 바이너리 생성기 */
function buildMockWebm(opts: {
	unknownSegmentSize?: boolean;
	timecodeScaleNs?: number;
	existingDuration?: { value: number; bytes: 4 | 8 };
	trailingCluster?: Uint8Array;
}): Uint8Array<ArrayBuffer> {
	// EBML Header: ID(1A45DFA3) + size(1B: 0x84 = 4) + dummy 4 bytes
	const ebmlHeader = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01]);

	const infoFields: Uint8Array[] = [];
	if (opts.timecodeScaleNs !== undefined) {
		// TimecodeScale: ID(2AD7B1) + size(0x84 = 4) + uint32 BE
		const scaleElem = new Uint8Array(8);
		scaleElem[0] = 0x2a;
		scaleElem[1] = 0xd7;
		scaleElem[2] = 0xb1;
		scaleElem[3] = 0x84;
		new DataView(scaleElem.buffer).setUint32(4, opts.timecodeScaleNs, false);
		infoFields.push(scaleElem);
	}
	if (opts.existingDuration) {
		const len = opts.existingDuration.bytes;
		const durElem = new Uint8Array(3 + len);
		durElem[0] = 0x44;
		durElem[1] = 0x89;
		durElem[2] = 0x80 | len;
		const dv = new DataView(durElem.buffer);
		if (len === 4) {
			dv.setFloat32(3, opts.existingDuration.value, false);
		} else {
			dv.setFloat64(3, opts.existingDuration.value, false);
		}
		infoFields.push(durElem);
	}

	const infoPayload = concat(...infoFields);
	const infoElem = concat(
		new Uint8Array([0x15, 0x49, 0xa9, 0x66, 0x80 | infoPayload.length]),
		infoPayload,
	);
	const cluster =
		opts.trailingCluster ?? new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x82, 0xde, 0xad]);

	const segPayload = concat(infoElem, cluster);
	const segSizeBytes = opts.unknownSegmentSize
		? new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
		: new Uint8Array([0x80 | segPayload.length]);

	return concat(ebmlHeader, new Uint8Array([0x18, 0x53, 0x80, 0x67]), segSizeBytes, segPayload);
}

describe('webmDurationFix', () => {
	it('Duration이 누락된 unknown-size Segment WebM에 float64 Duration을 주입하고 후속 Cluster를 보존한다', async () => {
		const cluster = new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x84, 0xca, 0xfe, 0xba, 0xbe]);
		const rawBytes = buildMockWebm({
			unknownSegmentSize: true,
			timecodeScaleNs: 1_000_000,
			trailingCluster: cluster,
		});
		const rawBlob = new Blob([rawBytes], { type: 'audio/webm;codecs=opus' });

		const patchedBlob = await patchWebmDuration(rawBlob, 365_500);
		expect(patchedBlob.type).toBe('audio/webm;codecs=opus');
		expect(patchedBlob.size).toBe(rawBytes.length + 11);

		const patchedBytes = new Uint8Array(await patchedBlob.arrayBuffer());
		// Segment 크기는 unknown-size 마커 그대로 유지
		expect(patchedBytes.slice(13, 21)).toEqual(
			new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
		);
		// Info 크기: 기존 8 + 11 = 19 (0x80 | 19 = 0x93)
		expect(patchedBytes[25]).toBe(0x80 | 19);
		// 추가된 Duration 요소 검증 (ID 0x4489, size 0x88, float64 = 365500)
		const durOffset = 26 + 8;
		expect(patchedBytes[durOffset]).toBe(0x44);
		expect(patchedBytes[durOffset + 1]).toBe(0x89);
		expect(patchedBytes[durOffset + 2]).toBe(0x88);
		const dv = new DataView(patchedBytes.buffer, patchedBytes.byteOffset);
		expect(dv.getFloat64(durOffset + 3, false)).toBeCloseTo(365_500, 3);
		// 후속 Cluster 페이로드가 바이트 단위 그대로 보존
		expect(patchedBytes.slice(durOffset + 11)).toEqual(cluster);
	});

	it('커스텀 TimecodeScale(500,000ns)을 반영해 Duration 틱 값을 정확히 계산한다', async () => {
		const rawBytes = buildMockWebm({
			unknownSegmentSize: true,
			timecodeScaleNs: 500_000,
		});
		const result = patchWebmHeaderBytes(rawBytes, 120_000);
		expect(result).not.toBeNull();

		const dv = new DataView(result!.patched.buffer, result!.patched.byteOffset);
		// 120,000ms * 1,000,000 / 500,000 = 240,000 ticks
		expect(dv.getFloat64(result!.patched.length - 8, false)).toBeCloseTo(240_000, 3);
	});

	it('기존 Duration(4바이트/8바이트)이 이미 존재하면 파일 크기 변경 없이 제자리 덮어쓰기한다', async () => {
		const raw4 = buildMockWebm({
			unknownSegmentSize: true,
			timecodeScaleNs: 1_000_000,
			existingDuration: { value: 1000, bytes: 4 },
		});
		const patched4 = await patchWebmDuration(new Blob([raw4], { type: 'audio/webm' }), 360_000);
		expect(patched4.size).toBe(raw4.length);
		const bytes4 = new Uint8Array(await patched4.arrayBuffer());
		const durIdx4 = bytes4.indexOf(0x44);
		expect(new DataView(bytes4.buffer).getFloat32(durIdx4 + 3, false)).toBeCloseTo(360_000, 1);

		const raw8 = buildMockWebm({
			unknownSegmentSize: true,
			timecodeScaleNs: 1_000_000,
			existingDuration: { value: 1000, bytes: 8 },
		});
		const patched8 = await patchWebmDuration(new Blob([raw8], { type: 'audio/webm' }), 420_250);
		expect(patched8.size).toBe(raw8.length);
		const bytes8 = new Uint8Array(await patched8.arrayBuffer());
		const durIdx8 = bytes8.indexOf(0x44);
		expect(new DataView(bytes8.buffer).getFloat64(durIdx8 + 3, false)).toBeCloseTo(420_250, 3);
	});

	it('유한 크기 Segment인 경우 Segment 크기 헤더도 델타만큼 함께 갱신한다', async () => {
		const rawBytes = buildMockWebm({
			unknownSegmentSize: false,
			timecodeScaleNs: 1_000_000,
		});
		const origSegSize = rawBytes[13] & 0x7f;

		const patchedBlob = await patchWebmDuration(new Blob([rawBytes], { type: 'audio/webm' }), 60_000);
		const patchedBytes = new Uint8Array(await patchedBlob.arrayBuffer());
		expect(patchedBytes[13] & 0x7f).toBe(origSegSize + 11);
	});

	it('비-WebM MIME·손상된 바이트·0 이하 길이는 원본 Blob을 그대로 반환한다', async () => {
		const mp4Blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mp4' });
		expect(await patchWebmDuration(mp4Blob, 60_000)).toBe(mp4Blob);

		const junkWebm = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
		expect(await patchWebmDuration(junkWebm, 60_000)).toBe(junkWebm);

		const validWebm = new Blob([buildMockWebm({ unknownSegmentSize: true })], {
			type: 'audio/webm',
		});
		expect(await patchWebmDuration(validWebm, 0)).toBe(validWebm);
		expect(await patchWebmDuration(validWebm, -5)).toBe(validWebm);
	});
});
