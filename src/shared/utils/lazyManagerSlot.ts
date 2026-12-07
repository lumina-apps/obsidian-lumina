/**
 * LazyManagerSlot — 지연 로드 매니저 싱글턴 슬롯
 *
 * 동시 호출 시 중복 import/생성을 방지하고, 로드 도중 플러그인 언로드나
 * 권한 비활성화가 발생하면 생성된 인스턴스를 즉시 정리합니다.
 * 인스턴스 참조는 getInstance/setInstance 콜백을 통해 소유자 필드와 동기화됩니다.
 */

/** 정리 메서드를 제공하는 매니저 계약 */
export interface Destroyable {
	destroy(): void;
}

/** LazyManagerSlot 동작 옵션 */
export interface LazyManagerSlotOptions<T extends Destroyable> {
	/** 현재 시점에 매니저 로드 및 유지가 허용되는지 여부 */
	canLoad: () => boolean;
	/** 소유자 객체에 보관된 현재 인스턴스 조회 */
	getInstance: () => T | null;
	/** 소유자 객체의 인스턴스 필드 갱신 */
	setInstance: (instance: T | null) => void;
	/** 동적 import 후 생성 팩토리를 반환하는 비동기 로더 */
	importFactory: () => Promise<() => T>;
	/** 인스턴스 생성 직후 1회 실행할 초기화 훅 (선택) */
	init?: (manager: T) => void | Promise<void>;
}

/**
 * 지연 로드 매니저의 동시성 제어·초기화·정리를 공통화하는 슬롯 유틸리티
 */
export class LazyManagerSlot<T extends Destroyable> {
	private loadingPromise: Promise<T | null> | null = null;
	private readonly options: LazyManagerSlotOptions<T>;

	constructor(options: LazyManagerSlotOptions<T>) {
		this.options = options;
	}

	/**
	 * 매니저를 1회 지연 로드·초기화하여 반환합니다.
	 * 조건이 맞지 않으면 null을 반환하고, 진행 중인 로드가 있으면 동일 Promise를 공유합니다.
	 */
	async ensure(): Promise<T | null> {
		if (!this.options.canLoad()) return null;

		const existing = this.options.getInstance();
		if (existing) return existing;

		if (this.loadingPromise) return this.loadingPromise;

		let runPromise!: Promise<T | null>;
		runPromise = this.loadAndInit().finally(() => {
			if (this.loadingPromise === runPromise) {
				this.loadingPromise = null;
			}
		});

		this.loadingPromise = runPromise;
		return runPromise;
	}

	/** 실제 동적 import·생성·초기화를 수행합니다. */
	private async loadAndInit(): Promise<T | null> {
		const create = await this.options.importFactory();
		if (!this.options.canLoad()) {
			return null;
		}
		const manager = create();
		if (this.options.init) {
			await this.options.init(manager);
		}
		if (!this.options.canLoad()) {
			manager.destroy();
			return null;
		}
		this.options.setInstance(manager);
		return manager;
	}

	/**
	 * 현재 보관된 인스턴스를 정리하고 참조 및 대기 중인 로더 상태를 초기화합니다.
	 */
	destroy(): void {
		const existing = this.options.getInstance();
		existing?.destroy();
		this.options.setInstance(null);
		this.loadingPromise = null;
	}
}
