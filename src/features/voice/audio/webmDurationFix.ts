/**
 * webmDurationFix.ts
 *
 * Chromium/Electron `MediaRecorder`가 생성하는 `.webm` 파일에는 전체 재생 길이(`Duration`)
 * 메타데이터가 누락되어 옵시디언 `<audio>` 플레이어의 진행바 시크(탐색)가 어긋나는 문제가 있습니다.
 * 이 모듈은 재인코딩이나 전체 파일 메모리 복사 없이 앞부분 EBML 헤더(`Segment > Info`)만
 * 읽어 `Duration` 요소를 안전하게 패치합니다.
 */

const EBML_HEADER_ID = 0x1a45dfa3;
const SEGMENT_ID = 0x18538067;
const INFO_ID = 0x1549a966;
const CLUSTER_ID = 0x1f43b675;
const TIMECODE_SCALE_ID = 0x2ad7b1;
const DURATION_ID = 0x4489;

/** WebM 기본 타임코드 단위 (1,000,000 ns = 1 ms) */
const DEFAULT_TIMECODE_SCALE_NS = 1_000_000;
/** 헤더 파싱을 위해 읽어들이는 최대 선두 바이트 수 (64KB) */
const MAX_HEADER_SCAN_BYTES = 65536;

interface VintIdResult {
	id: number;
	length: number;
}

interface VintSizeResult {
	value: number;
	length: number;
	isUnknown: boolean;
}

/** EBML Element ID(1~4바이트, 마커 비트 포함)를 파싱합니다. */
function readVintId(bytes: Uint8Array, offset: number): VintIdResult | null {
	if (offset >= bytes.length) return null;
	const first = bytes[offset];
	let length: number;
	if ((first & 0x80) !== 0) length = 1;
	else if ((first & 0x40) !== 0) length = 2;
	else if ((first & 0x20) !== 0) length = 3;
	else if ((first & 0x10) !== 0) length = 4;
	else return null;

	if (offset + length > bytes.length) return null;

	let id = 0;
	for (let i = 0; i < length; i++) {
		id = id * 256 + bytes[offset + i];
	}
	return { id, length };
}

/** EBML Data Size VINT(1~8바이트, 마커 비트 제외)를 파싱합니다. */
function readVintSize(bytes: Uint8Array, offset: number): VintSizeResult | null {
	if (offset >= bytes.length) return null;
	const first = bytes[offset];
	let length = 0;
	let mask = 0x80;
	for (let i = 1; i <= 8; i++) {
		if ((first & mask) !== 0) {
			length = i;
			break;
		}
		mask >>= 1;
	}
	if (length === 0 || offset + length > bytes.length) return null;

	const firstValueMask = mask - 1;
	let value = first & firstValueMask;
	let allOnes = value === firstValueMask;

	for (let i = 1; i < length; i++) {
		const b = bytes[offset + i];
		value = value * 256 + b;
		if (b !== 0xff) {
			allOnes = false;
		}
	}

	return { value, length, isUnknown: allOnes };
}

/** 지정한 바이트 길이의 VINT가 표현할 수 있는 최대 유한 크기(미지 크기 마커 제외)를 반환합니다. */
function maxFiniteVintSize(length: number): number {
	if (length >= 8) return Number.MAX_SAFE_INTEGER;
	return Math.pow(2, 7 * length) - 2;
}

/** 양의 정수 크기를 EBML Data Size VINT 바이트 배열로 인코딩합니다. */
function encodeVintSize(value: number, preferredLength?: number): Uint8Array {
	const safeVal = Math.max(0, Math.floor(value));
	let length = preferredLength && preferredLength >= 1 && preferredLength <= 8 ? preferredLength : 1;
	if (!preferredLength || safeVal > maxFiniteVintSize(length)) {
		length = 1;
		while (length < 8 && safeVal > maxFiniteVintSize(length)) {
			length++;
		}
	}

	const out = new Uint8Array(length);
	let remaining = safeVal;
	for (let i = length - 1; i >= 0; i--) {
		out[i] = remaining % 256;
		remaining = Math.floor(remaining / 256);
	}
	out[0] |= 0x80 >> (length - 1);
	return out;
}

/** 빅엔디언 부호 없는 정수를 읽습니다. */
function readUnsignedInt(bytes: Uint8Array, offset: number, length: number): number {
	let val = 0;
	for (let i = 0; i < length; i++) {
		val = val * 256 + bytes[offset + i];
	}
	return val;
}

/** 여러 바이트 조각을 단일 Uint8Array로 결합합니다. */
function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const p of parts) {
		total += p.length;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.length;
	}
	return out;
}

/**
 * WebM 파일 선두 바이트 배열의 `Segment > Info`에 `Duration` 메타데이터를 패치합니다.
 * 유효한 WebM 헤더가 아니거나 `Info` 섹션을 찾을 수 없으면 `null`을 반환합니다.
 */
export function patchWebmHeaderBytes(
	headerBytes: Uint8Array,
	durationMs: number,
): { patched: Uint8Array; consumedEndOffset: number } | null {
	if (headerBytes.length < 16 || !Number.isFinite(durationMs) || durationMs <= 0) {
		return null;
	}

	// 1. EBML 매직 헤더 확인 및 건너뛰기
	const ebmlId = readVintId(headerBytes, 0);
	if (!ebmlId || ebmlId.id !== EBML_HEADER_ID) {
		return null;
	}
	const ebmlSize = readVintSize(headerBytes, ebmlId.length);
	if (!ebmlSize || ebmlSize.isUnknown) {
		return null;
	}
	const segmentStart = ebmlId.length + ebmlSize.length + ebmlSize.value;
	if (segmentStart >= headerBytes.length) {
		return null;
	}

	// 2. Segment 헤더 파싱
	const segId = readVintId(headerBytes, segmentStart);
	if (!segId || segId.id !== SEGMENT_ID) {
		return null;
	}
	const segSizeOffset = segmentStart + segId.length;
	const segSize = readVintSize(headerBytes, segSizeOffset);
	if (!segSize) {
		return null;
	}
	const segDataStart = segSizeOffset + segSize.length;

	// 3. Segment 직계 자식 중 Info 섹션 탐색 (Cluster 이전에 위치해야 함)
	let cursor = segDataStart;
	let infoSizeOffset = -1;
	let infoSize: VintSizeResult | null = null;
	let infoDataStart = -1;
	let infoDataEnd = -1;

	while (cursor < headerBytes.length) {
		const childId = readVintId(headerBytes, cursor);
		if (!childId) return null;
		const childSizeOffset = cursor + childId.length;
		const childSize = readVintSize(headerBytes, childSizeOffset);
		if (!childSize) return null;
		const childDataStart = childSizeOffset + childSize.length;

		if (childId.id === INFO_ID) {
			if (childSize.isUnknown) return null;
			const end = childDataStart + childSize.value;
			if (end > headerBytes.length) return null;
			infoSizeOffset = childSizeOffset;
			infoSize = childSize;
			infoDataStart = childDataStart;
			infoDataEnd = end;
			break;
		}

		// Cluster에 도달했는데 Info가 없었으면 패치 중단
		if (childId.id === CLUSTER_ID || childSize.isUnknown) {
			return null;
		}
		cursor = childDataStart + childSize.value;
	}

	if (!infoSize || infoSizeOffset < 0 || infoDataStart < 0 || infoDataEnd < 0) {
		return null;
	}

	// 4. Info 내부에서 TimecodeScale 및 기존 Duration 탐색
	let timecodeScaleNs = DEFAULT_TIMECODE_SCALE_NS;
	let existingDuration: { dataOffset: number; dataLength: number } | null = null;
	let infoCursor = infoDataStart;

	while (infoCursor < infoDataEnd) {
		const fieldId = readVintId(headerBytes, infoCursor);
		if (!fieldId) return null;
		const fieldSizeOffset = infoCursor + fieldId.length;
		const fieldSize = readVintSize(headerBytes, fieldSizeOffset);
		if (!fieldSize || fieldSize.isUnknown) return null;
		const fieldDataStart = fieldSizeOffset + fieldSize.length;
		const fieldDataEnd = fieldDataStart + fieldSize.value;
		if (fieldDataEnd > infoDataEnd) return null;

		if (fieldId.id === TIMECODE_SCALE_ID && fieldSize.value >= 1 && fieldSize.value <= 8) {
			const parsedScale = readUnsignedInt(headerBytes, fieldDataStart, fieldSize.value);
			if (parsedScale > 0) {
				timecodeScaleNs = parsedScale;
			}
		} else if (fieldId.id === DURATION_ID && (fieldSize.value === 4 || fieldSize.value === 8)) {
			existingDuration = { dataOffset: fieldDataStart, dataLength: fieldSize.value };
		}

		infoCursor = fieldDataEnd;
	}

	const durationTicks = (durationMs * 1_000_000) / timecodeScaleNs;

	// 5-A. 기존 Duration 요소가 이미 있으면 제자리 덮어쓰기 (바이트 오프셋 변화 0)
	if (existingDuration) {
		const patched = headerBytes.slice(0, infoDataEnd);
		const dv = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
		if (existingDuration.dataLength === 4) {
			dv.setFloat32(existingDuration.dataOffset, durationTicks, false);
		} else {
			dv.setFloat64(existingDuration.dataOffset, durationTicks, false);
		}
		return { patched, consumedEndOffset: infoDataEnd };
	}

	// 5-B. Duration 요소가 없으면 Info 끝에 11바이트(ID 2B + VINT Size 1B + float64 8B) 추가
	const durationElem = new Uint8Array(11);
	durationElem[0] = 0x44;
	durationElem[1] = 0x89;
	durationElem[2] = 0x88; // VINT size = 8
	const elemView = new DataView(durationElem.buffer);
	elemView.setFloat64(3, durationTicks, false);

	const newInfoDataSize = infoSize.value + durationElem.length;
	const newInfoSizeBytes = encodeVintSize(newInfoDataSize, infoSize.length);
	const infoTotalDelta = newInfoSizeBytes.length - infoSize.length + durationElem.length;

	if (!segSize.isUnknown) {
		const newSegSizeBytes = encodeVintSize(segSize.value + infoTotalDelta, segSize.length);
		const patched = concatUint8Arrays([
			headerBytes.subarray(0, segSizeOffset),
			newSegSizeBytes,
			headerBytes.subarray(segDataStart, infoSizeOffset),
			newInfoSizeBytes,
			headerBytes.subarray(infoDataStart, infoDataEnd),
			durationElem,
		]);
		return { patched, consumedEndOffset: infoDataEnd };
	}

	const patched = concatUint8Arrays([
		headerBytes.subarray(0, infoSizeOffset),
		newInfoSizeBytes,
		headerBytes.subarray(infoDataStart, infoDataEnd),
		durationElem,
	]);
	return { patched, consumedEndOffset: infoDataEnd };
}

/**
 * 녹음된 WebM Blob에 정확한 `Duration` 메타데이터를 비파괴 패치해 반환합니다.
 * WebM이 아니거나 파싱할 수 없는 입력은 원본 Blob을 그대로 반환합니다.
 */
export async function patchWebmDuration(blob: Blob, durationMs: number): Promise<Blob> {
	if (blob.size === 0 || !Number.isFinite(durationMs) || durationMs <= 0) {
		return blob;
	}
	const mime = (blob.type || '').toLowerCase();
	if (mime && !mime.includes('webm')) {
		return blob;
	}

	try {
		const prefixLen = Math.min(blob.size, MAX_HEADER_SCAN_BYTES);
		const headerBuf = await blob.slice(0, prefixLen).arrayBuffer();
		const result = patchWebmHeaderBytes(new Uint8Array(headerBuf), durationMs);
		if (!result) {
			return blob;
		}
		const patchedBuf = result.patched.buffer.slice(
			result.patched.byteOffset,
			result.patched.byteOffset + result.patched.byteLength,
		) as ArrayBuffer;
		return new Blob([patchedBuf, blob.slice(result.consumedEndOffset)], {
			type: blob.type || 'audio/webm',
		});
	} catch {
		return blob;
	}
}
