import { describe, it, expect } from 'vitest';
import { buildCanvas } from './canvasUtils';

describe('canvasUtils.buildCanvas', () => {
	it('nodes가 비어 있으면 에러를 반환한다', () => {
		expect(buildCanvas([], [], 'grid').error).toBe('nodes array cannot be empty');
	});

	it('유효하지 않은 노드 타입이나 필수 필드 누락 시 에러를 반환한다', () => {
		expect(buildCanvas([{ type: 'invalid' as never }], [], 'grid').error).toContain('Invalid node type');
		expect(buildCanvas([{ id: 't1', type: 'text' }], [], 'grid').error).toContain("requires a 'text' field");
		expect(buildCanvas([{ id: 'f1', type: 'file' }], [], 'grid').error).toContain("requires a 'file' field");
	});

	it('text/file/group 노드 기본 크기와 color·label·중복 ID 회피를 올바르게 처리한다', () => {
		const res = buildCanvas(
			[
				{ id: 'n1', type: 'text', text: 'Hello', color: '1' },
				{ id: 'n1', type: 'file', file: 'Notes/a.md' },
				{ id: 'g1', type: 'group', label: 'Group A' },
			],
			[{ fromNode: 'n1', toNode: 'g1', fromSide: 'right', toSide: 'left', label: 'rel', color: '4' }],
			'horizontal',
		);

		expect(res.error).toBeUndefined();
		const { nodes, edges } = res.canvasData!;
		expect(nodes).toHaveLength(3);
		expect(nodes[0]).toMatchObject({ id: 'n1', width: 250, height: 140, color: '1', x: 0, y: 0 });
		expect(nodes[1].id).not.toBe('n1');
		expect(nodes[1]).toMatchObject({ type: 'file', file: 'Notes/a.md', x: 290, y: 0 });
		expect(nodes[2]).toMatchObject({ id: 'g1', width: 400, height: 300, label: 'Group A', x: 580, y: 0 });

		expect(edges).toHaveLength(1);
		expect(edges[0]).toMatchObject({
			fromNode: 'n1',
			toNode: 'g1',
			fromSide: 'right',
			toSide: 'left',
			label: 'rel',
			color: '4',
		});
	});

	it('grid 및 vertical 레이아웃을 올바르게 배치하고 명시적 좌표 노드는 유지한다', () => {
		const gridRes = buildCanvas(
			[
				{ id: 'a', type: 'text', text: '1' },
				{ id: 'b', type: 'text', text: '2' },
				{ id: 'c', type: 'text', text: '3' },
				{ id: 'fixed', type: 'text', text: '4', x: 999, y: 888 },
			],
			[],
			'grid',
		);
		const gridNodes = gridRes.canvasData!.nodes;
		// 3 unpositioned -> cols = ceil(sqrt(3)) = 2
		expect([gridNodes[0].x, gridNodes[0].y]).toEqual([0, 0]);
		expect([gridNodes[1].x, gridNodes[1].y]).toEqual([290, 0]);
		expect([gridNodes[2].x, gridNodes[2].y]).toEqual([0, 180]);
		expect([gridNodes[3].x, gridNodes[3].y]).toEqual([999, 888]);

		const vertRes = buildCanvas(
			[
				{ id: 'v1', type: 'text', text: '1', height: 100 },
				{ id: 'v2', type: 'text', text: '2', height: 120 },
			],
			[],
			'vertical',
		);
		expect([vertRes.canvasData!.nodes[0].x, vertRes.canvasData!.nodes[0].y]).toEqual([0, 0]);
		expect([vertRes.canvasData!.nodes[1].x, vertRes.canvasData!.nodes[1].y]).toEqual([0, 140]);
	});

	it('엣지의 fromNode/toNode 누락 또는 존재하지 않는 노드 참조 시 에러를 반환한다', () => {
		const nodes = [{ id: 'n1', type: 'text' as const, text: 'a' }];
		expect(buildCanvas(nodes, [{ fromNode: 'n1' }], 'grid').error).toContain('must specify fromNode and toNode');
		expect(buildCanvas(nodes, [{ fromNode: 'missing', toNode: 'n1' }], 'grid').error).toContain('unknown fromNode');
		expect(buildCanvas(nodes, [{ fromNode: 'n1', toNode: 'missing' }], 'grid').error).toContain('unknown toNode');
	});
});
