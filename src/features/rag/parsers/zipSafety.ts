import JSZip from 'jszip';

/** 단일 ZIP 아카이브에서 허용하는 최대 엔트리(파일/디렉토리) 수 */
export const MAX_ZIP_ENTRIES = 2000;

/** 단일 ZIP 아카이브 파싱 시 허용하는 누적 압축 해제 바이트 상한 (50 MiB) */
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

/** ZIP 엔트리 수 또는 누적 압축 해제 크기 제한 초과 시 발생하는 예외 */
export class ZipLimitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ZipLimitError';
	}
}

export interface SafeZipOptions {
	maxEntries?: number;
	maxTotalBytes?: number;
}

interface InternalStreamLike {
	on(event: 'data', cb: (chunk: Uint8Array) => void): InternalStreamLike;
	on(event: 'end', cb: () => void): InternalStreamLike;
	on(event: 'error', cb: (err: unknown) => void): InternalStreamLike;
	pause(): InternalStreamLike;
	resume(): InternalStreamLike;
}

type EntryWithInternalData = JSZip.JSZipObject & {
	_data?: { uncompressedSize?: number };
	internalStream?: (type: 'uint8array') => InternalStreamLike;
};

/**
 * 엔트리 수 및 누적 압축 해제 바이트 상한을 강제하는 JSZip 안전 리더.
 * 고압축 XML(Zip Bomb) 또는 대용량 아카이브로 인한 OOM을 방지합니다.
 */
export class SafeZipReader {
	public readonly zip: JSZip;
	private totalBytes = 0;
	private readonly maxTotalBytes: number;

	private constructor(zip: JSZip, maxTotalBytes: number) {
		this.zip = zip;
		this.maxTotalBytes = maxTotalBytes;
	}

	/**
	 * ArrayBuffer로부터 ZIP 아카이브를 로드하고 엔트리 수 상한을 검증합니다.
	 */
	static async load(buffer: ArrayBuffer, opts?: SafeZipOptions): Promise<SafeZipReader> {
		const maxEntries = opts?.maxEntries ?? MAX_ZIP_ENTRIES;
		const maxTotalBytes = opts?.maxTotalBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;

		const zip = await JSZip.loadAsync(buffer);
		const entryCount = Object.keys(zip.files).length;
		if (entryCount > maxEntries) {
			throw new ZipLimitError(`ZIP archive exceeds maximum entry limit (${entryCount} > ${maxEntries})`);
		}

		return new SafeZipReader(zip, maxTotalBytes);
	}

	/**
	 * 지정한 경로의 엔트리를 UTF-8 문자열로 안전하게 읽습니다.
	 * 엔트리가 존재하지 않으면 null을 반환합니다.
	 */
	async readText(entryPath: string): Promise<string | null> {
		const entry = this.zip.files[entryPath];
		if (!entry) return null;
		return await this.readEntryText(entry);
	}

	/**
	 * JSZipObject 엔트리를 누적 바이트 상한 내에서 UTF-8 문자열로 압축 해제합니다.
	 */
	async readEntryText(entry: JSZip.JSZipObject): Promise<string> {
		const rawEntry = entry as EntryWithInternalData;
		const hintedSize = rawEntry._data?.uncompressedSize;
		if (typeof hintedSize === 'number' && hintedSize > 0 && this.totalBytes + hintedSize > this.maxTotalBytes) {
			throw new ZipLimitError(
				`ZIP uncompressed size exceeds limit (${this.totalBytes + hintedSize} > ${this.maxTotalBytes} bytes)`,
			);
		}

		if (typeof rawEntry.internalStream === 'function') {
			return await this.readViaInternalStream(rawEntry.internalStream('uint8array'));
		}

		const bytes = await entry.async('uint8array');
		if (this.totalBytes + bytes.byteLength > this.maxTotalBytes) {
			throw new ZipLimitError(
				`ZIP uncompressed size exceeds limit (${this.totalBytes + bytes.byteLength} > ${this.maxTotalBytes} bytes)`,
			);
		}
		this.totalBytes += bytes.byteLength;
		return new TextDecoder('utf-8').decode(bytes);
	}

	private readViaInternalStream(stream: InternalStreamLike): Promise<string> {
		return new Promise((resolve, reject) => {
			const chunks: Uint8Array[] = [];
			let entryBytes = 0;
			let settled = false;

			stream
				.on('data', (chunk: Uint8Array) => {
					if (settled) return;
					if (this.totalBytes + chunk.byteLength > this.maxTotalBytes) {
						settled = true;
						chunks.length = 0;
						stream.pause();
						reject(
							new ZipLimitError(
								`ZIP uncompressed size exceeds limit (${this.totalBytes + chunk.byteLength} > ${this.maxTotalBytes} bytes)`,
							),
						);
						return;
					}
					this.totalBytes += chunk.byteLength;
					entryBytes += chunk.byteLength;
					chunks.push(chunk);
				})
				.on('error', (err: unknown) => {
					if (settled) return;
					settled = true;
					chunks.length = 0;
					reject(err instanceof Error ? err : new Error(String(err)));
				})
				.on('end', () => {
					if (settled) return;
					settled = true;
					const merged = new Uint8Array(entryBytes);
					let offset = 0;
					for (const chunk of chunks) {
						merged.set(chunk, offset);
						offset += chunk.byteLength;
					}
					chunks.length = 0;
					resolve(new TextDecoder('utf-8').decode(merged));
				})
				.resume();
		});
	}
}
