import { describe, expect, it } from 'vitest';
import { parseMarkdownToSanitizedHtml, sanitizeAiErrorMessage } from './markdown-to-html.util';

describe('AI content rendering boundary', () => {
    const parse = (value: string) =>
        new DOMParser().parseFromString(parseMarkdownToSanitizedHtml(value), 'text/html');
    it('retains rich text and safe HTTPS link while removing dangerous elements and attributes', () => {
        const result = parse(
            '<p onclick="alert(1)" style="color:red"><strong>Bold</strong><em>Italic</em><a href="https://example.test" onclick="alert(1)">Safe</a><a href="javascript:alert(1)">Unsafe</a><img src=x onerror=alert(1)><iframe src="https://example.test"></iframe><script>alert(1)</script></p>',
        );
        expect(result.querySelector('strong')?.textContent).toBe('Bold');
        expect(result.querySelector('em')?.textContent).toBe('Italic');
        const links = result.querySelectorAll('a');
        expect(links[0].getAttribute('href')).toBe('https://example.test');
        expect(links[1].hasAttribute('href')).toBe(false);
        expect(result.querySelector('script,iframe,img,[onclick],[onerror],[style]')).toBeNull();
    });
    it('renders Markdown headings, emphasis and lists as semantic elements', () => {
        const result = parse('# Summary\n\n**Important** and *detail*\n\n- First\n- Second');
        expect(result.querySelector('h1')?.textContent).toBe('Summary');
        expect(result.querySelector('strong')?.textContent).toBe('Important');
        expect(result.querySelector('em')?.textContent).toBe('detail');
        expect(Array.from(result.querySelectorAll('li'), (el) => el.textContent?.trim())).toEqual([
            'First',
            'Second',
        ]);
    });
    it('converts structured provider failure into readable error without raw JSON or provider quota detail', () => {
        expect(
            sanitizeAiErrorMessage(
                'provider: {"error":{"code":503,"message":"temporarily unavailable"}}',
            ),
        ).toBe(
            'Collab AI is currently experiencing high demand. Please try again in a few moments.',
        );
        expect(
            sanitizeAiErrorMessage('provider: {"error":{"code":429,"message":"quota exceeded"}}'),
        ).toBe('Collab AI rate limit reached. Please wait a moment before trying again.');
    });
});
