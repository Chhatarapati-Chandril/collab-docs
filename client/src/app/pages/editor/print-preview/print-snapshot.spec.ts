import { describe, expect, it } from 'vitest';
import { Delta } from 'quill';
import * as Y from 'yjs';
import { createPrintSnapshot } from './print-snapshot';

describe('Safe local print snapshot', () => {
    it('preserves all supported formats, plain text and the source Yjs state', () => {
        const formatting = {
            bold: true,
            italic: true,
            underline: true,
            strike: true,
            font: 'serif',
            size: 'large',
            color: '#123abc',
            background: 'rgba(10, 20, 30, .5)',
            script: 'super',
            link: 'https://example.invalid',
            align: 'center',
            direction: 'rtl',
            header: 2,
            list: 'checked',
            indent: 1,
            blockquote: true,
            'code-block': 'typescript',
            width: '200',
            height: 120,
        };
        const ydoc = new Y.Doc();
        const text = ydoc.getText('content');
        const delta = new Delta().insert('Sample', formatting).insert('\n');
        text.applyDelta(delta.ops);
        const source = JSON.stringify(delta.ops);
        const state = Y.encodeStateAsUpdate(ydoc);
        const result = createPrintSnapshot(delta);
        expect(result.contents.ops).toEqual(delta.ops);
        expect(result.contents).not.toBe(delta);
        expect(result.replacedMedia).toBe(0);
        expect(result.omittedFormats).toBe(0);
        expect(JSON.stringify(delta.ops)).toBe(source);
        expect(Y.encodeStateAsUpdate(ydoc)).toEqual(state);
        ydoc.destroy();
    });

    it('uses only text inserts and local raster images; never embeds remote or active media', () => {
        const png = 'data:image/png;base64,AAAA';
        const jpeg = 'data:image/jpeg;base64,AABB';
        const webp = 'data:image/webp;base64,AACC';
        const result = createPrintSnapshot(
            new Delta()
                .insert('<img src="x" onerror="alert(1)"> literal text', {
                    link: 'javascript:alert(1)',
                })
                .insert({ image: png })
                .insert({ image: jpeg })
                .insert({ image: webp })
                .insert({ image: 'https://example.invalid/image?token=example-sensitive' })
                .insert({ video: 'https://example.invalid/video' })
                .insert({ image: 'data:image/svg+xml;base64,AAAA' })
                .insert({ formula: 'a^2' })
                .insert('\n'),
        );
        expect(result.replacedMedia).toBe(4);
        expect(result.omittedFormats).toBe(1);
        expect(result.contents.ops.filter((op) => typeof op.insert === 'object')).toEqual([
            { insert: { image: png } },
            { insert: { image: jpeg } },
            { insert: { image: webp } },
        ]);
        expect(JSON.stringify(result.contents.ops)).not.toContain('example-sensitive');
        expect(JSON.stringify(result.contents.ops)).not.toContain('javascript:');
        const printed = result.contents.ops.map((op) => op.insert).join('');
        expect(printed).toContain('<img src="x" onerror="alert(1)"> literal text');
        expect(printed).toContain('[Video not shown in print preview]');
        expect(printed).toContain('[Media not shown in print preview]');
    });

    it('drops unsupported attributes and retains all supported link schemes and valid formats', () => {
        const delta = new Delta()
            .insert('invalid', {
                unknown: 'x',
                bold: false,
                header: 7,
                indent: 9,
                list: 'unexpected',
                align: 'left',
                script: 'other',
                direction: 'ltr',
                font: 'custom',
                size: '21pt',
                'code-block': 'bad script!',
                color: 'url(https://example.invalid)',
                background: { bad: true },
                link: 'not-a-url',
                width: '100%',
                height: '0',
            })
            .insert('http', { link: 'http://example.invalid' })
            .insert('email', { link: 'mailto:person@example.invalid' })
            .insert('phone', { link: 'tel:12345' })
            .insert('ordered', { list: 'ordered', 'code-block': true })
            .retain(1)
            .delete(1);
        const result = createPrintSnapshot(delta);
        expect(result.omittedFormats).toBe(16);
        expect(result.contents.ops[0]).toEqual({ insert: 'invalid' });
        expect(result.contents.ops.slice(1)).toEqual([
            { insert: 'http', attributes: { link: 'http://example.invalid' } },
            { insert: 'email', attributes: { link: 'mailto:person@example.invalid' } },
            { insert: 'phone', attributes: { link: 'tel:12345' } },
            { insert: 'ordered', attributes: { list: 'ordered', 'code-block': true } },
        ]);
    });

    it('bounds oversized images and aggregate data and never converts them to a remote resource', () => {
        const nearlyMax = 'data:image/png;base64,' + 'A'.repeat(4 * 1024 * 1024 - 28);
        const tooLarge = 'data:image/png;base64,' + 'A'.repeat(4 * 1024 * 1024);
        const source = new Delta()
            .insert({ image: tooLarge })
            .insert({ image: nearlyMax })
            .insert({ image: nearlyMax })
            .insert({ image: nearlyMax })
            .insert({ image: nearlyMax });
        const copy = createPrintSnapshot(source);
        expect(copy.replacedMedia).toBe(2);
        expect(copy.contents.ops.filter((op) => typeof op.insert === 'object')).toHaveLength(3);
    });
});
