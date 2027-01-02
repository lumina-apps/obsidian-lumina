/**
 * audioChunker.ts
 *
 * 오디오 버퍼 처리, 표준 PCM WAV 인코딩, 무음 감지(Whisper 환각 차단),
 * 그리고 대용량(25MB 제한 우회) 자동 청크 분할 유틸리티를 제공합니다.
 */

import { Platform } from 'obsidian';

/** STT API 단일 요청 및 Gemini 인라인 base64(+33%) 20MB 한도를 안전하게 우회하기 위한 기본 최대 청크 크기 (14MB) */
export const DEFAULT_MAX_API_AUDIO_BYTES = 14 * 1024 * 1024;
/** 대용량 분할 시 청크당 길이 (초) — 16kHz 모노 16-bit WAV 기준 약 9.6MB */
export const DEFAULT_CHUNK_DURATION_SEC = 300;
/** 로컬 Whisper 및 API 청킹 표준 샘플레이트 (16kHz) */
export const TARGET_SAMPLE_RATE = 16000;
/** 기본 무음 RMS 임계값 */
export const DEFAULT_SILENCE_RMS_THRESHOLD = 0.008;
/** OfflineAudioContext 대신 단일 패스 리샘플링으로 전환하는 장시간 오디오 임계치(초) */
const DIRECT_RESAMPLE_DESKTOP_SEC = 300;
const DIRECT_RESAMPLE_MOBILE_SEC = 120;
/** 모바일에서 <audio> 메타데이터 실패 시 전체 디코딩 폴백을 차단하는 최대 파일 크기 (25MB) */
export const MOBILE_DURATION_DECODE_MAX_BYTES = 25 * 1024 * 1024;
/** <audio> 메타데이터 기반 재생 길이 측정 타임아웃(ms) */
export const AUDIO_METADATA_TIMEOUT_MS = 2000;

/** 모바일 환경에서 OOM 방지를 위해 대용량 오디오 분할을 차단할 때 발생하는 전용 오류 */
export class MobileAudioSplitLimitError extends Error {
	readonly code = 'MOBILE_AUDIO_SPLIT_LIMIT' as const;

	constructor(message = 'Audio file is too large to decode and split safely on mobile.') {
		super(message);
		this.name = 'MobileAudioSplitLimitError';
	}
}

/**
 * MIME 타입 또는 파일 확장자 기준으로 손실/압축 오디오 포맷 여부를 판별합니다.
 * 압축 오디오는 디코딩 시 PCM 버퍼가 10~50배 이상 팽창할 수 있습니다.
 */
export function isCompressedAudioBlob(
	blob: { type?: string },
	filename: string = '',
): boolean {
	const mime = (blob.type || '').toLowerCase();
	if (
		mime.includes('mpeg') ||
		mime.includes('mp3') ||
		mime.includes('mp4') ||
		mime.includes('m4a') ||
		mime.includes('aac') ||
		mime.includes('ogg') ||
		mime.includes('webm') ||
		mime.includes('opus')
	) {
		return true;
	}
	const lowerName = filename.toLowerCase();
	return /\.(mp3|m4a|aac|ogg|webm|opus|mp4)$/.test(lowerName);
}

/**
 * 모바일 환경에서 API 분할 디코딩(decodeAudioData)을 수행할 경우 OOM 위험이 있는지 판별합니다.
 * - 데스크톱이거나 엔진 직접 전송 상한(`maxDirectBytes`) 이하이면 항상 `false`
 * - 모바일에서 분할이 필요한 경우: 압축 오디오는 항상 차단(`true`), 비압축 오디오는 25MB 초과 시 차단
 */
export function exceedsMobileAudioSplitLimit(
	sizeBytes: number,
	mimeType: string,
	filename: string,
	maxDirectBytes: number = DEFAULT_MAX_API_AUDIO_BYTES,
): boolean {
	const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	if (!isMobile || sizeBytes <= maxDirectBytes) {
		return false;
	}
	if (isCompressedAudioBlob({ type: mimeType }, filename)) {
		return true;
	}
	return sizeBytes > MOBILE_DURATION_DECODE_MAX_BYTES;
}

/** 분할된 오디오 청크 정보 */
export interface AudioSplitChunk {
	/** 전송 가능한 독립 오디오 Blob */
	blob: Blob;
	/** 원본 오디오 기준 시작 오프셋 (초) */
	offsetSec: number;
	/** 해당 청크의 길이 (초) */
	durationSec: number;
	/** MIME 타입 */
	mimeType: string;
	/** 파일명 */
	filename: string;
}

/**
 * Float32 PCM 샘플 배열의 RMS(제곱평균제곱근) 에너지를 계산합니다.
 */
export function calculateRms(samples: Float32Array): number {
	if (samples.length === 0) return 0;
	let sumSq = 0;
	for (let i = 0; i < samples.length; i++) {
		const s = samples[i];
		sumSq += s * s;
	}
	return Math.sqrt(sumSq / samples.length);
}

/**
 * 오디오 버퍼가 무음 구간인지 판별합니다.
 * 무음 청크를 전송할 때 발생하는 Whisper 환각 출력을 차단하기 위해 사용합니다.
 */
export function isSilentBuffer(
	samples: Float32Array,
	threshold: number = DEFAULT_SILENCE_RMS_THRESHOLD,
): boolean {
	return calculateRms(samples) < threshold;
}

/**
 * 16kHz 모노 PCM 샘플의 앞뒤 무음 구간을 잘라내어 Whisper 환각 및 반복 루프를 방지합니다.
 * 전체가 무음인 경우 빈 Float32Array를 반환합니다.
 */
export function trimSilenceFromSamples(
	samples: Float32Array,
	sampleRate: number = TARGET_SAMPLE_RATE,
	threshold: number = 0.005,
	padSec: number = 0.25,
): { samples: Float32Array; leadingTrimSec: number } {
	if (samples.length === 0) {
		return { samples: new Float32Array(0), leadingTrimSec: 0 };
	}

	const frameSize = Math.max(1, Math.round(sampleRate * 0.02));
	if (samples.length <= frameSize) {
		if (isSilentBuffer(samples, threshold)) {
			return { samples: new Float32Array(0), leadingTrimSec: 0 };
		}
		return { samples: new Float32Array(samples), leadingTrimSec: 0 };
	}

	let firstActiveStart = -1;
	let lastActiveEnd = -1;

	for (let pos = 0; pos < samples.length; pos += frameSize) {
		const end = Math.min(pos + frameSize, samples.length);
		const frame = samples.subarray(pos, end);
		if (calculateRms(frame) >= threshold) {
			if (firstActiveStart === -1) {
				firstActiveStart = pos;
			}
			lastActiveEnd = end;
		}
	}

	if (firstActiveStart === -1 || lastActiveEnd === -1) {
		return { samples: new Float32Array(0), leadingTrimSec: 0 };
	}

	const padSamples = Math.max(0, Math.round(sampleRate * padSec));
	const startIdx = Math.max(0, firstActiveStart - padSamples);
	const endIdx = Math.min(samples.length, lastActiveEnd + padSamples);

	return {
		samples: samples.slice(startIdx, endIdx),
		leadingTrimSec: startIdx / sampleRate,
	};
}

/**
 * 오디오 Blob이 지정한 최대 길이(초)를 초과할 경우 앞부분만 16kHz 모노 WAV로 안전하게 잘라 반환합니다.
 * - 이미 `maxDurationSec` 이하이면 재인코딩 없이 원본 Blob을 반환합니다.
 * - 모바일 대용량(>25MB) 또는 디코딩 불가 환경에서는 메모리 보호를 위해 `null`을 반환합니다.
 */
export async function trimAudioBlobToMaxDuration(
	blob: Blob,
	filename: string,
	maxDurationSec: number,
): Promise<{ blob: Blob; filename: string } | null> {
	if (blob.size === 0 || maxDurationSec <= 0) {
		return null;
	}

	const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	if (isMobile && blob.size > MOBILE_DURATION_DECODE_MAX_BYTES) {
		return null;
	}

	const AudioCtx =
		typeof AudioContext !== 'undefined'
			? AudioContext
			: typeof window !== 'undefined'
				? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
				: undefined;

	if (!AudioCtx) {
		return null;
	}

	const ctx = new AudioCtx();
	try {
		const arrayBuf = await blob.arrayBuffer();
		const audioBuffer = await ctx.decodeAudioData(arrayBuf);
		if (audioBuffer.length === 0 || audioBuffer.numberOfChannels <= 0) {
			return null;
		}
		if (audioBuffer.duration <= maxDurationSec + 0.5) {
			return { blob, filename };
		}

		const srcSampleRate = audioBuffer.sampleRate > 0 ? audioBuffer.sampleRate : TARGET_SAMPLE_RATE;
		const maxSamples = Math.min(
			audioBuffer.length,
			Math.max(1, Math.floor(maxDurationSec * srcSampleRate)),
		);
		const slice = resampleAudioBufferDirectToMono16k(
			audioBuffer,
			0,
			maxSamples,
			TARGET_SAMPLE_RATE,
		);
		if (slice.length === 0) {
			return null;
		}
		const baseName = filename.replace(/\.[^.]+$/, '') || 'audio';
		return {
			blob: encodePcmToWav(slice, TARGET_SAMPLE_RATE),
			filename: `${baseName}_part000.wav`,
		};
	} catch {
		return null;
	} finally {
		await ctx.close().catch(() => {
			// 이미 닫힌 AudioContext 무시
		});
	}
}

/**
 * 다채널 AudioBuffer를 단일 모노(Float32Array) 채널로 믹스다운합니다.
 */
export function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
	const channels = audioBuffer.numberOfChannels;
	const length = audioBuffer.length;
	if (channels <= 0 || length === 0) {
		return new Float32Array(0);
	}
	if (channels === 1) {
		return new Float32Array(audioBuffer.getChannelData(0));
	}

	const mono = new Float32Array(length);
	for (let c = 0; c < channels; c++) {
		const chData = audioBuffer.getChannelData(c);
		for (let i = 0; i < length; i++) {
			mono[i] += chData[i];
		}
	}
	const inv = 1 / channels;
	for (let i = 0; i < length; i++) {
		mono[i] *= inv;
	}
	return mono;
}

/**
 * 선형 보간을 사용해 임의 샘플레이트의 모노 PCM을 목표 샘플레이트로 리샘플링합니다.
 */
export function resampleLinearMono(
	samples: Float32Array,
	sourceRate: number,
	targetRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
	if (samples.length === 0 || sourceRate <= 0 || targetRate <= 0) {
		return new Float32Array(0);
	}
	if (sourceRate === targetRate) {
		return samples;
	}

	const ratio = sourceRate / targetRate;
	const outputLength = Math.max(1, Math.round(samples.length / ratio));
	const output = new Float32Array(outputLength);

	for (let i = 0; i < outputLength; i++) {
		const srcPos = i * ratio;
		const idx0 = Math.floor(srcPos);
		const idx1 = Math.min(idx0 + 1, samples.length - 1);
		const frac = srcPos - idx0;
		output[i] = samples[idx0] * (1 - frac) + samples[idx1] * frac;
	}
	return output;
}

/**
 * 다채널 AudioBuffer를 중간 모노 버퍼 복제 없이 단일 패스로 모노 16kHz PCM으로 다운믹스·리샘플링합니다.
 * 장시간 녹음 파일 처리 및 청크 분할 시 피크 메모리를 크게 줄입니다.
 */
export function resampleAudioBufferDirectToMono16k(
	audioBuffer: AudioBuffer,
	startSample: number = 0,
	endSample?: number,
	targetRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
	const channels = audioBuffer.numberOfChannels;
	const sourceRate = audioBuffer.sampleRate;
	if (channels <= 0 || audioBuffer.length === 0 || sourceRate <= 0 || targetRate <= 0) {
		return new Float32Array(0);
	}

	const start = Math.max(0, Math.floor(startSample));
	const end = Math.min(audioBuffer.length, endSample !== undefined ? Math.floor(endSample) : audioBuffer.length);
	const srcLength = end - start;
	if (srcLength <= 0) {
		return new Float32Array(0);
	}

	const channelData: Float32Array[] = [];
	for (let c = 0; c < channels; c++) {
		channelData.push(audioBuffer.getChannelData(c));
	}
	const invChannels = 1 / channels;

	if (sourceRate === targetRate) {
		const out = new Float32Array(srcLength);
		if (channels === 1) {
			out.set(channelData[0].subarray(start, end));
			return out;
		}
		for (let i = 0; i < srcLength; i++) {
			let sum = 0;
			const srcIdx = start + i;
			for (let c = 0; c < channels; c++) {
				sum += channelData[c][srcIdx];
			}
			out[i] = sum * invChannels;
		}
		return out;
	}

	const ratio = sourceRate / targetRate;
	const outputLength = Math.max(1, Math.round(srcLength / ratio));
	const output = new Float32Array(outputLength);
	const maxIdx = end - 1;

	for (let i = 0; i < outputLength; i++) {
		const relPos = i * ratio;
		const floorPos = Math.floor(relPos);
		const idx0 = Math.min(maxIdx, start + floorPos);
		const idx1 = Math.min(maxIdx, idx0 + 1);
		const frac = relPos - floorPos;

		let s0 = 0;
		let s1 = 0;
		for (let c = 0; c < channels; c++) {
			const ch = channelData[c];
			s0 += ch[idx0];
			s1 += ch[idx1];
		}
		output[i] = (s0 * (1 - frac) + s1 * frac) * invChannels;
	}

	return output;
}

/**
 * AudioBuffer를 16kHz 모노 Float32Array로 변환합니다.
 * 짧은 오디오는 브라우저 OfflineAudioContext를 우선 사용하고, 장시간·모바일 환경에서는
 * 메모리 피크를 억제하기 위해 중간 복제 없는 단일 패스 리샘플링을 사용합니다.
 */
export async function resampleToMono16k(audioBuffer: AudioBuffer): Promise<Float32Array> {
	if (audioBuffer.numberOfChannels <= 0 || audioBuffer.length === 0) {
		return new Float32Array(0);
	}
	if (audioBuffer.sampleRate === TARGET_SAMPLE_RATE) {
		return mixAudioBufferToMono(audioBuffer);
	}

	const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	const directThresholdSec = isMobile ? DIRECT_RESAMPLE_MOBILE_SEC : DIRECT_RESAMPLE_DESKTOP_SEC;
	if (audioBuffer.duration > directThresholdSec) {
		return resampleAudioBufferDirectToMono16k(audioBuffer);
	}

	const OfflineCtx =
		typeof OfflineAudioContext !== 'undefined'
			? OfflineAudioContext
			: typeof window !== 'undefined'
				? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
						.webkitOfflineAudioContext
				: undefined;

	if (OfflineCtx) {
		try {
			const mono = mixAudioBufferToMono(audioBuffer);
			if (mono.length === 0) return mono;
			const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * TARGET_SAMPLE_RATE));
			const offlineCtx = new OfflineCtx(1, targetLength, TARGET_SAMPLE_RATE);
			const monoBuffer = offlineCtx.createBuffer(1, mono.length, audioBuffer.sampleRate);
			monoBuffer.getChannelData(0).set(mono);

			const source = offlineCtx.createBufferSource();
			source.buffer = monoBuffer;
			source.connect(offlineCtx.destination);
			source.start(0);

			const rendered = await offlineCtx.startRendering();
			return new Float32Array(rendered.getChannelData(0));
		} catch {
			// OfflineAudioContext 실패 시 아래 단일 패스 선형 보간으로 안전 폴백
		}
	}

	return resampleAudioBufferDirectToMono16k(audioBuffer);
}

/**
 * 모노 Float32 PCM 샘플을 표준 16-bit PCM WAV Blob으로 인코딩합니다.
 * MediaRecorder 조각 청크의 헤더 누락 문제를 피하기 위해 독립 디코딩 가능한 WAV 헤더를 부착합니다.
 */
export function encodePcmToWav(
	samples: Float32Array,
	sampleRate: number = TARGET_SAMPLE_RATE,
): Blob {
	const numChannels = 1;
	const bitsPerSample = 16;
	const bytesPerSample = bitsPerSample / 8;
	const blockAlign = numChannels * bytesPerSample;
	const byteRate = sampleRate * blockAlign;
	const dataByteLength = samples.length * bytesPerSample;
	const buffer = new ArrayBuffer(44 + dataByteLength);
	const view = new DataView(buffer);

	// RIFF 청크 디스크립터
	writeAsciiString(view, 0, 'RIFF');
	view.setUint32(4, 36 + dataByteLength, true);
	writeAsciiString(view, 8, 'WAVE');

	// fmt 서브청크
	writeAsciiString(view, 12, 'fmt ');
	view.setUint32(16, 16, true); // PCM 서브청크 크기
	view.setUint16(20, 1, true); // 오디오 포맷: PCM (1)
	view.setUint16(22, numChannels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);

	// data 서브청크
	writeAsciiString(view, 36, 'data');
	view.setUint32(40, dataByteLength, true);

	let offset = 44;
	for (let i = 0; i < samples.length; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]));
		const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
		view.setInt16(offset, int16, true);
		offset += 2;
	}

	return new Blob([buffer], { type: 'audio/wav' });
}

function writeAsciiString(view: DataView, offset: number, str: string): void {
	for (let i = 0; i < str.length; i++) {
		view.setUint8(offset + i, str.charCodeAt(i));
	}
}

/**
 * 오디오 Blob(또는 파일)을 디코딩해 16kHz 모노 PCM 샘플과 길이(초)를 추출합니다.
 */
export async function decodeBlobToMono16k(
	blob: Blob,
): Promise<{ samples: Float32Array; sampleRate: number; durationSec: number }> {
	const AudioCtx =
		typeof AudioContext !== 'undefined'
			? AudioContext
			: typeof window !== 'undefined'
				? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
				: undefined;

	if (!AudioCtx) {
		throw new Error('AudioContext is not supported in this environment.');
	}

	const ctx = new AudioCtx();
	try {
		const arrayBuf = await blob.arrayBuffer();
		const audioBuffer = await ctx.decodeAudioData(arrayBuf);
		const samples = await resampleToMono16k(audioBuffer);
		return {
			samples,
			sampleRate: TARGET_SAMPLE_RATE,
			durationSec: audioBuffer.duration,
		};
	} finally {
		await ctx.close().catch(() => {
			// 이미 닫힌 AudioContext 무시
		});
	}
}

/**
 * 오디오 Blob이 API 제한(기본 20MB)을 초과할 경우 16kHz 모노 WAV 청크로 분할합니다.
 * 제한 이하의 파일은 재인코딩 없이 원본 그대로 단일 청크로 반환하며,
 * 대용량 파일 분할 시에도 전체 16kHz PCM 버퍼를 한꺼번에 할당하지 않고 청크 구간별로 리샘플링합니다.
 */
export async function splitAudioBlobForApi(
	blob: Blob,
	filename: string,
	maxBytes: number = DEFAULT_MAX_API_AUDIO_BYTES,
	chunkDurationSec: number = DEFAULT_CHUNK_DURATION_SEC,
): Promise<AudioSplitChunk[]> {
	if (blob.size <= maxBytes) {
		return [
			{
				blob,
				offsetSec: 0,
				durationSec: 0,
				mimeType: blob.type || 'audio/webm',
				filename,
			},
		];
	}

	if (exceedsMobileAudioSplitLimit(blob.size, blob.type, filename, maxBytes)) {
		throw new MobileAudioSplitLimitError();
	}

	const AudioCtx =
		typeof AudioContext !== 'undefined'
			? AudioContext
			: typeof window !== 'undefined'
				? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
				: undefined;

	if (!AudioCtx) {
		throw new Error('AudioContext is not supported in this environment.');
	}

	const ctx = new AudioCtx();
	try {
		let arrayBuf: ArrayBuffer | null = await blob.arrayBuffer();
		const audioBuffer = await ctx.decodeAudioData(arrayBuf);
		// 디코딩 직후 원본 바이트 버퍼 참조를 해제해 피크 메모리 점유 완화
		arrayBuf = null;
		if (audioBuffer.length === 0 || audioBuffer.numberOfChannels <= 0) {
			return [];
		}

		const srcSampleRate = audioBuffer.sampleRate > 0 ? audioBuffer.sampleRate : TARGET_SAMPLE_RATE;
		const srcSamplesPerChunk = Math.max(srcSampleRate, Math.floor(chunkDurationSec * srcSampleRate));
		const chunks: AudioSplitChunk[] = [];
		const baseName = filename.replace(/\.[^.]+$/, '') || 'audio';

		for (let start = 0, idx = 0; start < audioBuffer.length; start += srcSamplesPerChunk, idx++) {
			const end = Math.min(start + srcSamplesPerChunk, audioBuffer.length);
			const slice = resampleAudioBufferDirectToMono16k(audioBuffer, start, end, TARGET_SAMPLE_RATE);
			if (slice.length === 0 || isSilentBuffer(slice)) {
				continue;
			}
			const wavBlob = encodePcmToWav(slice, TARGET_SAMPLE_RATE);
			const offsetSec = start / srcSampleRate;
			const chunkDur = slice.length / TARGET_SAMPLE_RATE;
			const paddedIdx = String(idx).padStart(3, '0');
			chunks.push({
				blob: wavBlob,
				offsetSec,
				durationSec: chunkDur > 0 ? chunkDur : audioBuffer.duration,
				mimeType: 'audio/wav',
				filename: `${baseName}_part${paddedIdx}.wav`,
			});
		}

		return chunks;
	} finally {
		await ctx.close().catch(() => {
			// 이미 닫힌 AudioContext 무시
		});
	}
}

/**
 * 오디오 Blob의 전체 재생 길이(초)를 비파괴적으로 측정합니다.
 * 무료 5분 제한 검사에 사용되며, 디코딩 불가 환경(테스트 jsdom 등)에서는 null을 반환합니다.
 */
export async function measureAudioBlobDurationSec(blob: Blob): Promise<number | null> {
	if (blob.size === 0) return 0;

	const AudioCtx =
		typeof AudioContext !== 'undefined'
			? AudioContext
			: typeof window !== 'undefined'
				? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
				: undefined;

	// AudioContext가 없는 환경(예: 단위 테스트용 jsdom)에서는 즉시 null을 반환해 대기 지연을 방지
	if (!AudioCtx) {
		return null;
	}

	if (
		typeof createEl === 'function' &&
		typeof URL !== 'undefined' &&
		typeof URL.createObjectURL === 'function'
	) {
		const audio = createEl('audio');
		// 오디오 코덱 재생을 지원하지 않는 환경(예: 단위 테스트용 jsdom)에서는 대기 없이 디코더 경로로 폴백
		const supportsAudioPlayback =
			typeof audio.canPlayType === 'function' &&
			Boolean(
				audio.canPlayType('audio/wav') ||
					audio.canPlayType('audio/mpeg') ||
					audio.canPlayType('audio/mp4'),
			);

		if (supportsAudioPlayback) {
			const metaDuration = await new Promise<number | null>((resolve) => {
				const objectUrl = URL.createObjectURL(blob);
				let settled = false;

				const finish = (val: number | null) => {
					if (settled) return;
					settled = true;
					window.clearTimeout(timerId);
					audio.removeAttribute('src');
					audio.load();
					URL.revokeObjectURL(objectUrl);
					resolve(val);
				};

				const timerId = window.setTimeout(() => finish(null), AUDIO_METADATA_TIMEOUT_MS);
				audio.preload = 'metadata';
				audio.onloadedmetadata = () => {
					finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
				};
				audio.onerror = () => finish(null);
				audio.src = objectUrl;
				audio.load();
			});

			if (metaDuration !== null) {
				return metaDuration;
			}
		}
	}

	const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	if (isMobile && blob.size > MOBILE_DURATION_DECODE_MAX_BYTES) {
		return null;
	}

	const ctx = new AudioCtx();
	try {
		const arrayBuf = await blob.arrayBuffer();
		const audioBuffer = await ctx.decodeAudioData(arrayBuf);
		return Number.isFinite(audioBuffer.duration) ? audioBuffer.duration : null;
	} catch {
		return null;
	} finally {
		await ctx.close().catch(() => {
			// 이미 닫힌 AudioContext 무시
		});
	}
}
