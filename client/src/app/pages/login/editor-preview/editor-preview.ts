import {
    computed,
    Component,
    DestroyRef,
    ElementRef,
    inject,
    signal,
    viewChild,
} from '@angular/core';
import { SAMPLE_DOCUMENT } from './sample-document';
import { PROOF, normalWord, mergedSentence } from './merge-copy';
import type Quill from 'quill';
import type { Doc } from 'yjs';
import type { QuillBinding } from 'y-quill';

@Component({
    selector: 'app-login-editor-preview',
    standalone: true,
    templateUrl: './editor-preview.html',
    styleUrl: './editor-preview.scss',
})
export class LoginEditorPreview {
    readonly sample = SAMPLE_DOCUMENT;
    readonly originalLine = PROOF.original;
    readonly documentName = signal('Working draft');
    rename(value: string) {
        this.documentName.set(value.slice(0, 38));
    }
    private readonly editorHost = viewChild.required<ElementRef<HTMLDivElement>>('editorHost');
    private readonly toolbar = viewChild.required<ElementRef<HTMLDivElement>>('toolbar');
    private readonly destroyRef = inject(DestroyRef);
    readonly state = signal<'preview' | 'loading' | 'ready' | 'error'>('preview');
    private editor?: Quill;
    private binding?: QuillBinding;
    private local?: Doc;
    private teammate?: Doc;
    readonly teammateEdited = signal(false);
    readonly proof = signal<string>(PROOF.original);
    readonly term = signal('old');
    readonly expected = computed(() => mergedSentence(this.term()));
    amend(value: string): void {
        if (!this.proofBusy() && this.proof() === PROOF.original) this.term.set(value.slice(0, 18));
    }
    readonly proofBusy = signal(false);
    private runtime?: typeof import('yjs');
    private transportPaused = false;
    private destroyed = false;

    // The authors work from the same state vector, on genuinely disconnected
    // replicas. Only the two incremental updates are exchanged. Quill is bound
    // to the first of these very same documents in the notebook below.
    async mergeScene(): Promise<void> {
        if (this.proofBusy() || this.proof() !== PROOF.original || !normalWord(this.term())) return;
        this.proofBusy.set(true);
        try {
            if (this.state() !== 'ready') await this.activate(false);
            const a = this.local,
                b = this.teammate,
                Y = this.runtime;
            if (this.destroyed || !a || !b || !Y) return;
            const left = a.getText('demo'),
                right = b.getText('demo');
            const start = left.toString().indexOf(PROOF.original);
            if (start < 0 || right.toString() !== left.toString()) {
                this.proof.set(PROOF.changed);
                return;
            }
            const sa = Y.encodeStateVector(a),
                sb = Y.encodeStateVector(b);
            this.transportPaused = true;
            try {
                left.insert(
                    start + PROOF.original.indexOf('station'),
                    normalWord(this.term()) + ' ',
                );
                right.insert(start + PROOF.original.length - 1, PROOF.second);
                const firstEdit = Y.encodeStateAsUpdate(a, sb);
                const secondEdit = Y.encodeStateAsUpdate(b, sa);
                Y.applyUpdate(a, secondEdit);
                Y.applyUpdate(b, firstEdit);
            } finally {
                this.transportPaused = false;
            }
            const merged = left.toString().slice(start, start + this.expected().length);
            if (merged === this.expected() && right.toString() === left.toString()) {
                this.proof.set(merged);
            }
        } finally {
            this.proofBusy.set(false);
        }
    }
    private clearMarkTimer?: ReturnType<typeof setTimeout>;
    private readonly markName = 'collabdocs-local-peer-edit';

    constructor() {
        this.destroyRef.onDestroy(() => {
            this.destroyed = true;
            this.clearPeerMark();
            this.editor?.root.removeEventListener('paste', this.pasteText, true);
            this.editor?.root.removeEventListener('drop', this.blockDrop, true);
            this.binding?.destroy();
            this.local?.destroy();
            this.teammate?.destroy();
            this.editor = undefined;
        });
    }

    private activation?: Promise<void>;
    activate(focusEditor = true): Promise<void> {
        if (this.activation) return this.activation;
        if (this.state() === 'ready') return Promise.resolve();
        this.activation = this.initializeEditor(focusEditor).finally(() => {
            this.activation = undefined;
        });
        return this.activation;
    }
    private async initializeEditor(focusEditor: boolean): Promise<void> {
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
            this.runtime = Y;
            this.local = local;
            this.teammate = teammate;
            // Two isolated CRDT replicas, same protocol as the application but
            // intentionally no transport, credentials, persistence or backend.
            local.on('update', (update: Uint8Array, origin: unknown) => {
                if (!this.transportPaused && origin !== teammate)
                    Y.applyUpdate(teammate, update, local);
            });
            teammate.on('update', (update: Uint8Array, origin: unknown) => {
                if (!this.transportPaused && origin !== local)
                    Y.applyUpdate(local, update, teammate);
            });
            this.binding = new QuillBinding(local.getText('demo'), editor);
            this.reset(false);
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

    reset(resetProposal = true): void {
        const editor = this.editor;
        if (!editor) return;
        this.clearPeerMark();
        editor.setContents([
            { insert: this.sample.title },
            { insert: '\n', attributes: { header: 2 } },
            { insert: this.sample.subtitle, attributes: { italic: true } },
            {
                insert: '\n\n' + PROOF.original + '\n' + this.sample.copy + '\n\n',
            },
            { insert: this.sample.section, attributes: { bold: true } },
            { insert: '\n' + this.sample.items[0] },
            { insert: '\n', attributes: { list: 'bullet' } },
            { insert: this.sample.items[1] },
            { insert: '\n', attributes: { list: 'bullet' } },
        ]);
        editor.history.clear();
        this.teammateEdited.set(false);
        this.proof.set(PROOF.original);
        if (resetProposal) this.term.set('old');
    }

    addTeammateNote(): void {
        if (!this.teammate || this.teammateEdited()) return;
        const text = this.teammate.getText('demo');
        const firstBreak = text.toString().indexOf('\n');
        const index = firstBreak < 0 ? text.length : firstBreak + 1;
        const note = 'Meet at the old bookshop at nine.';
        text.insert(index, firstBreak < 0 ? '\n' + note : note + '\n', { italic: true });
        this.teammateEdited.set(true);
        this.markPeerNote(index + (firstBreak < 0 ? 1 : 0), note.length);
    }

    // Highlight the real inserted characters in this tab only. Do not write a temporary
    // format into the CRDT or move the visitor's caret. The live footer is the fallback.
    private markPeerNote(index: number, length: number): void {
        if (!this.editor || typeof Highlight === 'undefined' || !globalThis.CSS?.highlights) return;
        const [leaf, offset] = this.editor.getLeaf(index + 1);
        const node = leaf?.domNode;
        if (!(node instanceof Text) || offset < 1 || offset - 1 + length > node.length) return;
        const range = node.ownerDocument.createRange();
        range.setStart(node, offset - 1);
        range.setEnd(node, offset - 1 + length);
        CSS.highlights.set(this.markName, new Highlight(range));
        this.clearMarkTimer = setTimeout(() => this.clearPeerMark(), 3200);
    }

    private clearPeerMark(): void {
        clearTimeout(this.clearMarkTimer);
        globalThis.CSS?.highlights?.delete(this.markName);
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
