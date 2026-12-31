import { Delta } from 'quill';
import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import {
    anchorSelection,
    DocumentOutline,
    documentWordCount,
    labelFormattingControls,
    parseToolbarDisplay,
    resolveSelection,
} from './editor-view';

describe('Document workspace view helpers', () => {
    it('derives navigable headings without modifying editor DOM and preserves existing identities', () => {
        const root = document.createElement('div');
        root.innerHTML = '<p>Body</p><h1>Overview</h1><h2> Details </h2><h3> </h3>';
        const model = new DocumentOutline();
        const before = root.innerHTML;
        const first = model.read(root);
        expect(first.map(({ level, label }) => ({ level, label }))).toEqual([
            { level: 1, label: 'Overview' },
            { level: 2, label: 'Details' },
        ]);
        expect(root.innerHTML).toBe(before);
        const newHeading = document.createElement('h1');
        newHeading.textContent = 'New section';
        root.prepend(newHeading);
        first[1].element.textContent = 'Renamed details';
        const next = model.read(root);
        expect(next.map((heading) => heading.label)).toEqual([
            'New section',
            'Overview',
            'Renamed details',
        ]);
        expect(next[1].key).toBe(first[0].key);
        expect(next[2].key).toBe(first[1].key);
    });

    it('counts actual document words without treating empty Quill sentinel as a word', () => {
        expect(documentWordCount('\n')).toBe(0);
        expect(documentWordCount('  Shared  research\nnotes!\n')).toBe(3);
        expect(documentWordCount('नमस्ते दुनिया')).toBe(2);
    });

    it('names generated format buttons and picker options and supports Space through native handlers', () => {
        const toolbar = document.createElement('div');
        toolbar.innerHTML = `
            <span class="ql-formats"><button class="ql-bold"></button><button class="ql-strike"></button></span>
            <span class="ql-formats"><button class="ql-list" value="bullet"></button><button class="ql-list" value="ordered"></button></span>
            <span class="ql-picker ql-header"><span class="ql-picker-label"></span>
            <span class="ql-picker-options"><span class="ql-picker-item" data-value="1"></span>
            <span class="ql-picker-item ql-selected"></span></span></span>
            <span class="ql-picker ql-size"><span class="ql-picker-label"></span>
            <span class="ql-picker-options"><span class="ql-picker-item ql-selected"></span>
            <span class="ql-picker-item" data-value="large"></span></span></span>
            <span class="ql-formats"><span class="ql-picker ql-color"><span class="ql-picker-label"></span>
            <span class="ql-picker-options"><span class="ql-picker-item" data-value="#ff0000"></span></span></span></span>`;
        const remove = labelFormattingControls(toolbar);
        expect(toolbar.getAttribute('aria-label')).toBe('Document formatting controls');
        expect(toolbar.id).toBe('document-formatting-toolbar');
        expect(
            toolbar.querySelector('.ql-strike')?.classList.contains('secondary-format-control'),
        ).toBe(true);
        expect(
            toolbar
                .querySelector('button[value="ordered"]')
                ?.classList.contains('secondary-format-control'),
        ).toBe(true);
        expect(
            toolbar
                .querySelector('button[value="bullet"]')
                ?.classList.contains('secondary-format-control'),
        ).toBe(false);
        expect(
            toolbar
                .querySelector('.ql-bold')
                ?.parentElement?.classList.contains('secondary-format-group'),
        ).toBe(false);
        expect(
            toolbar
                .querySelector('.ql-color')
                ?.parentElement?.classList.contains('secondary-format-group'),
        ).toBe(true);
        expect(toolbar.querySelector('.ql-bold')?.getAttribute('aria-label')).toContain('Bold');
        expect(toolbar.querySelector('.ql-list')?.getAttribute('aria-label')).toBe('Bulleted list');
        const picker = toolbar.querySelector<HTMLElement>('.ql-header .ql-picker-label')!;
        expect(picker.getAttribute('aria-label')).toBe('Heading style');
        expect(picker.dataset['label']).toBe('Body text');
        expect(toolbar.querySelector('.ql-header .ql-selected')?.getAttribute('data-label')).toBe(
            'Body text',
        );
        expect(toolbar.querySelector('.ql-size .ql-picker-label')?.getAttribute('data-label')).toBe(
            'Default size',
        );
        expect(toolbar.querySelector('.ql-size .ql-selected')?.getAttribute('aria-label')).toBe(
            'Default size',
        );
        expect(
            toolbar.querySelector('.ql-size [data-value="large"]')?.getAttribute('data-value'),
        ).toBe('large');
        expect(toolbar.querySelector('.ql-bold')?.getAttribute('data-toolbar-label')).toBe('Bold');
        expect(parseToolbarDisplay('both')).toBe('both');
        expect(parseToolbarDisplay('text')).toBe('text');
        expect(parseToolbarDisplay('icons')).toBe('icons');
        expect(parseToolbarDisplay('invalid')).toBe('icons');
        expect(parseToolbarDisplay(null)).toBe('icons');
        expect(toolbar.querySelector('[data-value="1"]')?.getAttribute('aria-label')).toBe(
            'Heading 1',
        );
        expect(toolbar.querySelector('[data-value="#ff0000"]')?.getAttribute('aria-label')).toBe(
            'Text color: #ff0000',
        );
        const activate = vi.fn();
        picker.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') activate();
        });
        picker.dispatchEvent(
            new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
        );
        expect(activate).toHaveBeenCalledTimes(1);
        remove();
        picker.dispatchEvent(
            new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
        );
        expect(activate).toHaveBeenCalledTimes(1);
    });
});

describe('Local AI selection relative positions', () => {
    function fixture() {
        const original = new Y.Doc();
        const text = original.getText('content');
        text.insert(0, 'Before selected after');
        const peer = new Y.Doc();
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(original));
        const peerText = peer.getText('content');
        const contents = (index: number, length: number) =>
            new Delta(text.toDelta() as Delta['ops']).slice(index, index + length);
        const syncPeer = () => Y.applyUpdate(original, Y.encodeStateAsUpdate(peer));
        return { original, text, peer, peerText, contents, syncPeer };
    }
    it('follows concurrent inserts before selected text without changing shared document state', () => {
        const f = fixture();
        const anchor = anchorSelection(f.text, { index: 7, length: 8 }, f.contents(7, 8));
        f.peerText.insert(0, 'Remote ');
        f.syncPeer();
        const state = Y.encodeStateAsUpdate(f.original);
        expect(resolveSelection(f.text, anchor, f.contents)).toEqual({ index: 14, length: 8 });
        expect(f.text.toString()).toBe('Remote Before selected after');
        expect(Y.encodeStateAsUpdate(f.original)).toEqual(state);
        f.original.destroy();
        f.peer.destroy();
    });

    it('rejects a selection when a remote editor changes its actual contents or formatting', () => {
        const f = fixture();
        const anchor = anchorSelection(f.text, { index: 7, length: 8 }, f.contents(7, 8));
        f.peerText.format(9, 2, { bold: true });
        f.syncPeer();
        expect(resolveSelection(f.text, anchor, f.contents)).toBeNull();
        const changed = anchorSelection(f.text, { index: 7, length: 8 }, f.contents(7, 8));
        f.peerText.insert(10, 'changed');
        f.syncPeer();
        expect(resolveSelection(f.text, changed, f.contents)).toBeNull();
        f.original.destroy();
        f.peer.destroy();
    });

    it('keeps a zero-length caret zero-length through concurrent insertion', () => {
        const f = fixture();
        const anchor = anchorSelection(f.text, { index: 7, length: 0 }, f.contents(7, 0));
        f.peerText.insert(7, 'remote ');
        f.syncPeer();
        expect(resolveSelection(f.text, anchor, f.contents)).toEqual({ index: 14, length: 0 });
        f.original.destroy();
        f.peer.destroy();
    });
});
