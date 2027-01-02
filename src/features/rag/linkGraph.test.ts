import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import { getOneHopLinkedNeighbors, getPprLinkedNeighbors } from './linkGraph';

function makeMockApp(resolvedLinks: Record<string, Record<string, number>>): App {
	return {
		metadataCache: {
			resolvedLinks,
		},
	} as unknown as App;
}

describe('linkGraph - getOneHopLinkedNeighbors', () => {
	it('resolvedLinks가 없거나 seedPaths가 비어 있으면 빈 배열을 반환한다', () => {
		expect(getOneHopLinkedNeighbors(undefined, ['a.md'])).toEqual([]);
		expect(getOneHopLinkedNeighbors(makeMockApp({}), [])).toEqual([]);
	});

	it('정방향 링크(outlink)와 역방향 링크(backlink)를 모두 1-hop 이웃으로 수집한다', () => {
		const app = makeMockApp({
			'notes/seed.md': { 'notes/out.md': 1, 'notes/seed.md': 2 },
			'notes/back.md': { 'notes/seed.md': 1 },
			'notes/twohop.md': { 'notes/out.md': 1 },
		});

		const neighbors = getOneHopLinkedNeighbors(app, ['notes/seed.md']);
		const paths = neighbors.map(n => n.path);

		expect(paths).toContain('notes/out.md');
		expect(paths).toContain('notes/back.md');
		expect(paths).not.toContain('notes/seed.md'); // 자기참조 제외
		expect(paths).not.toContain('notes/twohop.md'); // 2-hop 제외
	});

	it('양방향 링크 이웃이 단방향 링크보다 높은 가중치를 가진다', () => {
		const app = makeMockApp({
			'seed.md': { 'bi.md': 1, 'uni.md': 1 },
			'bi.md': { 'seed.md': 1 },
		});

		const neighbors = getOneHopLinkedNeighbors(app, ['seed.md']);
		const bi = neighbors.find(n => n.path === 'bi.md');
		const uni = neighbors.find(n => n.path === 'uni.md');
		expect(bi).toBeDefined();
		expect(uni).toBeDefined();
		expect(bi!.weight).toBeGreaterThan(uni!.weight);
	});

	it('허브 노드(연결 수 많음)는 감쇠되고 allowedPathSet 및 maxTotalNeighbors를 준수한다', () => {
		const hubTargets: Record<string, number> = {};
		for (let i = 0; i < 16; i++) {
			hubTargets[`other_${i}.md`] = 1;
		}
		const app = makeMockApp({
			'seed.md': { 'focused.md': 1, 'hub.md': 1, 'blocked.md': 1 },
			'hub.md': hubTargets,
		});

		const allowedPathSet = new Set(['seed.md', 'focused.md', 'hub.md']);
		const neighbors = getOneHopLinkedNeighbors(app, ['seed.md'], {
			allowedPathSet,
			maxTotalNeighbors: 2,
		});

		expect(neighbors.some(n => n.path === 'blocked.md')).toBe(false);
		expect(neighbors[0].path).toBe('focused.md');
		expect(neighbors.length).toBeLessThanOrEqual(2);
	});
});

describe('linkGraph - getPprLinkedNeighbors', () => {
	it('resolvedLinks가 없거나 seedPaths가 비어 있으면 빈 배열을 반환한다', () => {
		expect(getPprLinkedNeighbors(undefined, ['a.md'])).toEqual([]);
		expect(getPprLinkedNeighbors(makeMockApp({}), [])).toEqual([]);
	});

	it('2-hop 브릿지 노트를 탐색하고 hopDistance와 linkedFrom을 정확히 기록한다', () => {
		const app = makeMockApp({
			'seed.md': { 'mid.md': 1 },
			'mid.md': { 'bridge.md': 1 },
			'bridge.md': { 'threehop.md': 1 },
		});

		const neighbors = getPprLinkedNeighbors(app, ['seed.md'], { maxHops: 2 });
		const mid = neighbors.find(n => n.path === 'mid.md');
		const bridge = neighbors.find(n => n.path === 'bridge.md');
		const threeHop = neighbors.find(n => n.path === 'threehop.md');

		expect(mid).toBeDefined();
		expect(mid?.hopDistance).toBe(1);
		expect(mid?.linkedFrom).toBe('seed.md');
		expect(bridge).toBeDefined();
		expect(bridge?.hopDistance).toBe(2);
		expect(bridge?.linkedFrom).toBe('mid.md');
		expect(threeHop).toBeUndefined(); // maxHops=2 제한 준수
	});

	it('복수 경로가 수렴하는 2-hop 노드가 단일 경로 2-hop 노드보다 높은 가중치를 가진다', () => {
		const app = makeMockApp({
			'seed.md': { 'mid1.md': 1, 'mid2.md': 1 },
			'mid1.md': { 'shared.md': 1, 'leaf.md': 1 },
			'mid2.md': { 'shared.md': 1 },
		});

		const neighbors = getPprLinkedNeighbors(app, ['seed.md'], { maxHops: 2 });
		const shared = neighbors.find(n => n.path === 'shared.md');
		const leaf = neighbors.find(n => n.path === 'leaf.md');

		expect(shared).toBeDefined();
		expect(leaf).toBeDefined();
		expect(shared!.weight).toBeGreaterThan(leaf!.weight);
	});

	it('양방향 1-hop 이웃이 단방향 1-hop 이웃보다 높은 가중치를 가진다', () => {
		const app = makeMockApp({
			'seed.md': { 'bi.md': 1, 'uni.md': 1 },
			'bi.md': { 'seed.md': 1 },
		});

		const neighbors = getPprLinkedNeighbors(app, ['seed.md'], { maxHops: 2 });
		const bi = neighbors.find(n => n.path === 'bi.md');
		const uni = neighbors.find(n => n.path === 'uni.md');

		expect(bi).toBeDefined();
		expect(uni).toBeDefined();
		expect(bi!.weight).toBeGreaterThan(uni!.weight);
	});

	it('허브 감쇠 및 allowedPathSet/excludePathSet/maxTotalNeighbors/maxSubgraphNodes 제한을 준수한다', () => {
		const hubTargets: Record<string, number> = {};
		for (let i = 0; i < 20; i++) {
			hubTargets[`other_${i}.md`] = 1;
		}
		const app = makeMockApp({
			'seed.md': { 'focused.md': 1, 'hub.md': 1, 'blocked.md': 1, 'excluded.md': 1 },
			'hub.md': hubTargets,
		});

		const allowedPathSet = new Set(['seed.md', 'focused.md', 'hub.md', 'excluded.md']);
		const excludePathSet = new Set(['excluded.md']);
		const neighbors = getPprLinkedNeighbors(app, ['seed.md'], {
			allowedPathSet,
			excludePathSet,
			maxTotalNeighbors: 2,
			maxSubgraphNodes: 5,
		});

		expect(neighbors.some(n => n.path === 'blocked.md')).toBe(false);
		expect(neighbors.some(n => n.path === 'excluded.md')).toBe(false);
		expect(neighbors[0].path).toBe('focused.md');
		expect(neighbors.length).toBeLessThanOrEqual(2);
	});
});
