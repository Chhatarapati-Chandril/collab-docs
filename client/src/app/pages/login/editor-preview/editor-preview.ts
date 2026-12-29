import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import type Quill from 'quill';
import type { Doc } from 'yjs';
import type { QuillBinding } from 'y-quill';

@Component({
    selector: 'app-login-editor-preview',
    standalone: true,
    imports: [MatIconModule],
    templateUrl: './editor-preview.html',
    styleUrl: './editor-preview.scss',
})
export class LoginEditorPreview {
    private readonly editorHost = viewChild.required<ElementRef<HTMLDivElement>>('editorHost');
    private readonly toolbar = viewChild.required<ElementRef<HTMLDivElement>>('toolbar');
    private readonly destroyRef = inject(DestroyRef);
    readonly state = signal<'preview' | 'loading' | 'ready' | 'error'>('preview');
    private editor?: Quill;
    private binding?: QuillBinding;
    private local?: Doc;
    private teammate?: Doc;
    readonly teammateEdited = signal(false);
    private destroyed = false;

    constructor() {
        this.destroyRef.onDestroy(() => {
            this.destroyed = true;
            this.editor?.root.removeEventListener('paste', this.pasteText, true);
            this.editor?.root.removeEventListener('drop', this.blockDrop, true);
            this.binding?.destroy();
            this.local?.destroy();
            this.teammate?.destroy();
            this.editor = undefined;
        });
    }

    async activate(focusEditor = true): Promise<void> {
        if (this.state() === 'loading' || this.state() === 'ready') return;
        this.state.set('loading');
        try {
            const [{ default: Editor }, Y, { QuillBinding }] = await Promise.all([
                import('quill'),
                import('yjs'),
                import('y-quill'),
            ]);
            if (this.destroyed) return;
            const editor = new Editor(this.editorHost().nativeElement, {
                formats: ['header', 'bold', 'italic', 'underline', 'list'],
                modules: {
                    toolbar: { container: this.toolbar().nativeElement },
                    history: { userOnly: true },
                    keyboard: {
                        bindings: {
                            tab: false,
                            'remove tab': false,
                            indent: false,
                            outdent: false,
                        },
                    },
                    uploader: { mimetypes: [] },
                },
            });
            this.editor = editor;
            editor.root.setAttribute('role', 'textbox');
            editor.root.setAttribute('aria-label', 'Sample document');
            editor.root.setAttribute('aria-multiline', 'true');
            editor.root.setAttribute('tabindex', '0');
            // Never interpret pasted HTML or files in this unauthenticated local example.
            editor.root.addEventListener('paste', this.pasteText, true);
            editor.root.addEventListener('drop', this.blockDrop, true);
            const local = new Y.Doc();
            const teammate = new Y.Doc();
            this.local = local;
            this.teammate = teammate;
            // Two isolated CRDT replicas, same protocol as the application but
            // intentionally no transport, credentials, persistence or backend.
            local.on('update', (update: Uint8Array, origin: unknown) => {
                if (origin !== teammate) Y.applyUpdate(teammate, update, local);
            });
            teammate.on('update', (update: Uint8Array, origin: unknown) => {
                if (origin !== local) Y.applyUpdate(local, update, teammate);
            });
            this.binding = new QuillBinding(local.getText('demo'), editor);
            this.reset();
            this.state.set('ready');
            requestAnimationFrame(() => {
                if (focusEditor && !this.destroyed && this.editor?.root.getClientRects().length) {
                    this.editor.focus({ preventScroll: true });
                }
            });
        } catch {
            if (!this.destroyed) this.state.set('error');
        }
    }

    reset(): void {
        const editor = this.editor;
        if (!editor) return;
        editor.setContents([
            { insert: 'Make good ideas happen.' },
            { insert: '\n', attributes: { header: 2 } },
            { insert: 'A little progress, together.', attributes: { italic: true } },
            {
                insert: '\n\nEvery great idea starts with a first draft. Make this one your own.\n\n',
            },
            { insert: 'Next steps', attributes: { bold: true } },
            { insert: '\nGather ideas' },
            { insert: '\n', attributes: { list: 'bullet' } },
            { insert: 'Write the first draft' },
            { insert: '\n', attributes: { list: 'bullet' } },
        ]);
        editor.history.clear();
        this.teammateEdited.set(false);
    }

    addTeammateNote(): void {
        if (!this.teammate || this.teammateEdited()) return;
        const text = this.teammate.getText('demo');
        const firstBreak = text.toString().indexOf('\n');
        const index = firstBreak < 0 ? text.length : firstBreak + 1;
        const note = 'New idea from the local teammate: add a project outline.';
        text.insert(index, firstBreak < 0 ? '\n' + note : note + '\n', { italic: true });
        this.teammateEdited.set(true);
    }

    async tryTeammateEdit(): Promise<void> {
        if (this.state() !== 'ready') await this.activate(false);
        if (!this.destroyed) this.addTeammateNote();
    }

    private readonly pasteText = (event: ClipboardEvent): void => {
        event.preventDefault();
        const editor = this.editor;
        const text = event.clipboardData?.getData('text/plain') ?? '';
        const range = editor?.getSelection();
        if (!editor || !range || !text) return;
        editor.deleteText(range.index, range.length, 'user');
        editor.insertText(range.index, text.slice(0, 4000), 'user');
        editor.setSelection(range.index + Math.min(text.length, 4000), 0, 'silent');
    };

    private readonly blockDrop = (event: DragEvent): void => {
        event.preventDefault();
        event.stopImmediatePropagation();
    };
}
