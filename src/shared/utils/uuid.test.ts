/**
 * uuid.test.ts
 * UUID 생성 함수 검증
 */
import { describe, it, expect, vi } from 'vitest';
import { generateUUID } from './uuid';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('generateUUID', () => {
	it('UUID 형식 문자열을 반환한다', () => {
		const uuid = generateUUID();
		expect(uuid).toMatch(UUID_V4_REGEX);
	});

	it('호출할 때마다 다른 값을 반환한다', () => {
		const uuids = new Set(Array.from({ length: 100 }, () => generateUUID()));
		expect(uuids.size).toBe(100);
	});

	it('36자 문자열을 반환한다', () => {
		expect(generateUUID()).toHaveLength(36);
	});

	it('crypto.randomUUID가 없을 때 crypto.getRandomValues 기반 CSPRNG 폴백으로 UUID를 반환한다', () => {
		const originalCrypto = global.crypto;
		const getRandomValuesSpy = vi.fn((arr: Uint8Array) => {
			for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 5) & 0xff;
			return arr;
		});
		Object.defineProperty(global, 'crypto', {
			value: { getRandomValues: getRandomValuesSpy },
			configurable: true,
			writable: true,
		});

		try {
			const uuid = generateUUID();
			expect(getRandomValuesSpy).toHaveBeenCalledTimes(1);
			expect(uuid).toMatch(UUID_V4_REGEX);
			expect(uuid).toHaveLength(36);
		} finally {
			Object.defineProperty(global, 'crypto', {
				value: originalCrypto,
				configurable: true,
				writable: true,
			});
		}
	});

	it('crypto 객체가 없는 환경에서도 Math.random 최후 폴백으로 UUID를 반환한다', () => {
		const originalCrypto = global.crypto;
		Object.defineProperty(global, 'crypto', {
			value: undefined,
			configurable: true,
			writable: true,
		});

		try {
			const uuid = generateUUID();
			expect(uuid).toMatch(UUID_V4_REGEX);
			expect(uuid).toHaveLength(36);
		} finally {
			Object.defineProperty(global, 'crypto', {
				value: originalCrypto,
				configurable: true,
				writable: true,
			});
		}
	});
});