import type { Delta } from 'quill';
import * as Y from 'yjs';

export interface OutlineEntry {
    key: number;
    level: 1 | 2 | 3;
    label: string;
    element: HTMLElement;
}

/** View-only heading identities. Never write decoration nodes into the editable DOM. */
export class DocumentOutline {
    private nextKey = 0;
    private readonly keys = new WeakMap<HTMLElement, number>();

    read(root: HTMLElement): OutlineEntry[] {
        return Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3')).flatMap((element) => {
            const label = element.textContent?.trim();
            if (!label) return [];
            let key = this.keys.get(element);
            if (key === undefined) {
                key = this.nextKey++;
                this.keys.set(element, key);
            }
            const level = Number(element.tagName.slice(1)) as OutlineEntry['level'];
            return [{ key, level, label, element }];
        });
    }
}

export function documentWordCount(text: string): number {
    if (!text.trim()) return 0;
    if (typeof Intl.Segmenter === 'function') {
        const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text);
        let count = 0;
        for (const segment of segments) if (segment.isWordLike) count++;
        return count;
    }
    return text.trim().split(/\s+/u).length;
}

export interface EditorRange {
    index: number;
    length: number;
}

export interface SelectionAnchor {
    start: Y.RelativePosition;
    end: Y.RelativePosition;
    original: string;
}

/**
 * Keep a local selection across intentional focus transfer to the assistant.
 * Relative positions follow concurrent inserts before the range; comparing the
 * exact Delta refuses stale selections whose content or formatting changed.
 * These objects never enter the shared document or Socket.IO messages.
 */
export function anchorSelection(
    text: Y.Text,
    range: EditorRange,
    contents: Delta,
): SelectionAnchor {
    return {
        start: Y.createRelativePositionFromTypeIndex(text, range.index, 0),
        end: Y.createRelativePositionFromTypeIndex(
            text,
            range.index + range.length,
            range.length === 0 ? 0 : -1,
        ),
        original: JSON.stringify(contents.ops),
    };
}

export function resolveSelection(
    text: Y.Text,
    anchor: SelectionAnchor,
    getContents: (index: number, length: number) => Delta,
): EditorRange | null {
    const doc = text.doc;
    if (!doc) return null;
    const start = Y.createAbsolutePositionFromRelativePosition(anchor.start, doc);
    const end = Y.createAbsolutePositionFromRelativePosition(anchor.end, doc);
    if (!start || !end || start.type !== text || end.type !== text || end.index < start.index) {
        return null;
    }
    const range = { index: start.index, length: end.index - start.index };
    if (JSON.stringify(getContents(range.index, range.length).ops) !== anchor.original) return null;
    return range;
}

export const TOOLBAR_DISPLAY_OPTIONS = [
    { value: 'icons', label: 'Icon only' },
    { value: 'both', label: 'Icon and text' },
    { value: 'text', label: 'Text only' },
] as const;

export type ToolbarDisplay = (typeof TOOLBAR_DISPLAY_OPTIONS)[number]['value'];

export function parseToolbarDisplay(value: string | null): ToolbarDisplay {
    return TOOLBAR_DISPLAY_OPTIONS.find((option) => option.value === value)?.value ?? 'icons';
}

const FORMATS: Record<string, string> = {
    bold: 'Bold (Ctrl/⌘+B)',
    italic: 'Italic (Ctrl/⌘+I)',
    underline: 'Underline (Ctrl/⌘+U)',
    strike: 'Strikethrough',
    color: 'Text color',
    background: 'Highlight color',
    script: 'Script',
    header: 'Heading style',
    font: 'Font family',
    size: 'Text size',
    list: 'List',
    indent: 'Indent',
    align: 'Alignment',
    blockquote: 'Blockquote',
    'code-block': 'Code block',
    link: 'Insert link',
    video: 'Insert video',
    clean: 'Clear formatting',
};

const VALUES: Record<string, string> = {
    'list:ordered': 'Numbered list',
    'list:bullet': 'Bulleted list',
    'list:check': 'Checklist',
    'indent:-1': 'Decrease indent',
    'indent:+1': 'Increase indent',
    'script:sub': 'Subscript',
    'script:super': 'Superscript',
    'header:1': 'Heading 1',
    'header:2': 'Heading 2',
    'header:3': 'Heading 3',
    'header:false': 'Body text',
    'font:false': 'Sans-serif',
    'font:serif': 'Serif',
    'font:monospace': 'Monospace',
    'size:small': 'Small text',
    'size:false': 'Default size',
    'size:large': 'Large text',
    'size:huge': 'Huge text',
    'align:false': 'Align left',
    'align:center': 'Align center',
    'align:right': 'Align right',
    'align:justify': 'Justify',
};

/** Give Quill's generated icon controls discernible names; preserve its native handlers. */
export function labelFormattingControls(toolbar: HTMLElement): () => void {
    toolbar.setAttribute('id', 'document-formatting-toolbar');
    toolbar.setAttribute('role', 'group');
    // Use the original Quill controls at every width. Compact touch mode hides
    // secondary groups only, not any editor feature or stored format.
    for (const group of toolbar.querySelectorAll<HTMLElement>('.ql-formats')) {
        const primary = group.querySelector('.ql-header, .ql-bold, .ql-list');
        group.classList.toggle('secondary-format-group', !primary);
    }
    toolbar
        .querySelectorAll('.ql-strike, .ql-list:not([value=bullet])')
        .forEach((control) => control.classList.add('secondary-format-control'));
    toolbar.setAttribute('aria-label', 'Document formatting controls');
    const pickers = toolbar.querySelectorAll<HTMLElement>('.ql-picker');
    pickers.forEach((picker) => {
        const format = [...picker.classList]
            .find((name) => name.startsWith('ql-') && FORMATS[name.slice(3)])
            ?.slice(3);
        if (!format) return;
        const label = picker.querySelector<HTMLElement>('.ql-picker-label');
        const name = FORMATS[format];
        label?.setAttribute('aria-label', name);
        label?.setAttribute('title', name);
        const textPicker = ['header', 'font', 'size'].includes(format);
        picker.querySelectorAll<HTMLElement>('.ql-picker-item').forEach((item) => {
            const value = item.dataset['value'] || 'false';
            const itemLabel =
                VALUES[`${format}:${value}`] ??
                (value === 'false' ? `Default ${name.toLowerCase()}` : `${name}: ${value}`);
            item.setAttribute('aria-label', itemLabel);
            item.setAttribute('title', itemLabel);
            // Snow copies data-label to its current selection. Change only
            // visual words; the original option values and handlers stay intact.
            if (textPicker && value === 'false' && (format === 'header' || format === 'size')) {
                item.dataset['label'] = itemLabel;
                if (item.classList.contains('ql-selected') || !label?.hasAttribute('data-value')) {
                    label?.setAttribute('data-label', itemLabel);
                }
            }
        });
    });
    toolbar.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
        const format = [...button.classList]
            .find((name) => name.startsWith('ql-') && FORMATS[name.slice(3)])
            ?.slice(3);
        if (!format) return;
        const name = VALUES[`${format}:${button.value}`] ?? FORMATS[format];
        button.setAttribute('aria-label', name);
        button.setAttribute('title', name);
        button.setAttribute('data-toolbar-label', name.split(' (')[0]);
    });
    // Quill's span-based picker buttons natively support Enter/Escape.
    // Space invokes the same built-in handler, as expected for a button.
    const onKey = (event: KeyboardEvent) => {
        if (event.key !== ' ' || !(event.target instanceof HTMLElement)) return;
        if (!event.target.matches('.ql-picker-label, .ql-picker-item')) return;
        event.preventDefault();
        event.target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    toolbar.addEventListener('keydown', onKey);
    return () => toolbar.removeEventListener('keydown', onKey);
}
