import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';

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

const EOCD_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const MIN_EOCD_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 65_535;

/** 버퍼가 유효한 ZIP 시그니처(LFH 및 EOCD)를 포함하는지 검증합니다. */
function hasZipSignature(bytes: Uint8Array): boolean {
	if (bytes.byteLength < MIN_EOCD_BYTES) {
		return false;
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const startSig = view.getUint32(0, true);
	if (startSig !== LOCAL_HEADER_SIGNATURE && startSig !== EOCD_SIGNATURE) {
		return false;
	}

	const searchStart = Math.max(0, bytes.byteLength - (MIN_EOCD_BYTES + MAX_ZIP_COMMENT_BYTES));
	for (let offset = bytes.byteLength - MIN_EOCD_BYTES; offset >= searchStart; offset--) {
		if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
			return true;
		}
	}
	return false;
}

/**
 * 엔트리 수 및 누적 압축 해제 바이트 상한을 강제하는 fflate 스트리밍 ZIP 안전 리더.
 * 고압축 XML(Zip Bomb) 또는 대용량 아카이브로 인한 OOM을 방지합니다.
 */
export class SafeZipReader {
	private readonly bytes: Uint8Array;
	private readonly entryNames: string[];
	private readonly entrySet: Set<string>;
	private totalBytes = 0;
	private readonly maxTotalBytes: number;

	private constructor(bytes: Uint8Array, entryNames: string[], maxTotalBytes: number) {
		this.bytes = bytes;
		this.entryNames = entryNames;
		this.entrySet = new Set(entryNames);
		this.maxTotalBytes = maxTotalBytes;
	}

	/**
	 * ArrayBuffer로부터 ZIP 아카이브의 엔트리 목록을 검증·로드합니다.
	 * 비-ZIP 입력은 일반 Error를 던져 XlsxParser의 CSV 폴백과 호환됩니다.
	 */
	static async load(buffer: ArrayBuffer, opts?: SafeZipOptions): Promise<SafeZipReader> {
		const maxEntries = opts?.maxEntries ?? MAX_ZIP_ENTRIES;
		const maxTotalBytes = opts?.maxTotalBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;
		const bytes = new Uint8Array(buffer);

		if (!hasZipSignature(bytes)) {
			throw new Error('Invalid ZIP archive');
		}

		const entryNames: string[] = [];
		const limitErrors: ZipLimitError[] = [];

		const unzip = new Unzip((file) => {
			if (limitErrors.length > 0) return;
			entryNames.push(file.name);
			if (entryNames.length > maxEntries) {
				limitErrors.push(
					new ZipLimitError(
						`ZIP archive exceeds maximum entry limit (${entryNames.length} > ${maxEntries})`,
					),
				);
			}
		});
		unzip.register(UnzipInflate);
		unzip.register(UnzipPassThrough);

		try {
			unzip.push(bytes, true);
		} catch (err) {
			const [limitError] = limitErrors;
			if (limitError) throw limitError;
			throw err instanceof Error ? err : new Error(String(err));
		}

		const [limitError] = limitErrors;
		if (limitError) {
			throw limitError;
		}

		return new SafeZipReader(bytes, entryNames, maxTotalBytes);
	}

	/** 아카이브 내 모든 엔트리 경로 목록 복사본을 반환합니다. */
	listEntries(): string[] {
		return [...this.entryNames];
	}

	/** 지정한 경로의 엔트리가 아카이브에 존재하는지 반환합니다. */
	hasEntry(entryPath: string): boolean {
		return this.entrySet.has(entryPath);
	}

	/**
	 * 지정한 경로의 엔트리를 누적 바이트 상한 내에서 스트리밍 해제하여 UTF-8 문자열로 반환합니다.
	 * 엔트리가 존재하지 않으면 null을 반환합니다.
	 */
	async readText(entryPath: string): Promise<string | null> {
		if (!this.entrySet.has(entryPath)) {
			return null;
		}

		return await new Promise<string | null>((resolve, reject) => {
			const chunks: Uint8Array[] = [];
			let entryBytes = 0;
			let settled = false;
			let matched = false;

			const fail = (err: Error): void => {
				if (settled) return;
				settled = true;
				chunks.length = 0;
				reject(err);
			};

			const unzip = new Unzip((file) => {
				if (settled || matched || file.name !== entryPath) {
					return;
				}
				matched = true;

				const hintedSize = file.originalSize;
				if (typeof hintedSize === 'number' && hintedSize > 0 && this.totalBytes + hintedSize > this.maxTotalBytes) {
					fail(
						new ZipLimitError(
							`ZIP uncompressed size exceeds limit (${this.totalBytes + hintedSize} > ${this.maxTotalBytes} bytes)`,
						),
					);
					return;
				}

				file.ondata = (err, chunk, final) => {
					if (settled) return;
					if (err) {
						fail(err instanceof Error ? err : new Error(String(err)));
						return;
					}
					if (this.totalBytes + chunk.byteLength > this.maxTotalBytes) {
						settled = true;
						chunks.length = 0;
						try {
							file.terminate();
						} catch {
							// 스트림 종료 중 발생하는 보조 예외는 ZipLimitError를 가리지 않도록 무시
						}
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

					if (final) {
						settled = true;
						const merged = new Uint8Array(entryBytes);
						let offset = 0;
						for (const part of chunks) {
							merged.set(part, offset);
							offset += part.byteLength;
						}
						chunks.length = 0;
						resolve(new TextDecoder('utf-8').decode(merged));
					}
				};

				try {
					file.start();
				} catch (err) {
					fail(err instanceof Error ? err : new Error(String(err)));
				}
			});
			unzip.register(UnzipInflate);
			unzip.register(UnzipPassThrough);

			try {
				unzip.push(this.bytes, true);
			} catch (err) {
				fail(err instanceof Error ? err : new Error(String(err)));
				return;
			}

			if (!settled && !matched) {
				settled = true;
				resolve(null);
			}
		});
	}
}
