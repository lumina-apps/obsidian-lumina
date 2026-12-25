import { describe, it, expect } from 'vitest';
import { escapeHtml } from './ConnectionsTab';

describe('ConnectionsTab escapeHtml', () => {
	it('HTML 특수문자를 안전하게 이스케이프해 태그 오인식을 방지한다', () => {
		expect(escapeHtml('<script>alert("x")</script>')).toBe(
			'&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
		);
		expect(escapeHtml("Project <Alpha> & 'Beta'")).toBe(
			'Project &lt;Alpha&gt; &amp; &#39;Beta&#39;',
		);
	});
});
