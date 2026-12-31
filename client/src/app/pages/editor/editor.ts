import { HttpErrorResponse } from '@angular/common/http';
import {
    Component,
    DestroyRef,
    ElementRef,
    OnDestroy,
    OnInit,
    ViewChild,
    computed,
    effect,
    inject,
    signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom, map, of, take, timeout } from 'rxjs';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { FocusMonitor } from '@angular/cdk/a11y';
import {
    LucideArrowLeft,
    LucideFileDown,
    LucidePrinter,
    LucideImage,
    LucideSparkles,
    LucideUserPlus,
    LucideList,
    LucideEllipsis,
    LucideUndo2,
    LucideRedo2,
    LucideX,
    LucidePanelTop,
    LucideCheck,
} from '@lucide/angular';

import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { StableMenuFocus } from '../../shared/directives/stable-menu-focus';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { QuillEditorComponent, QuillModules } from 'ngx-quill';
import Quill, { Delta } from 'quill';
import QuillCursors from 'quill-cursors';
import { QuillBinding } from 'y-quill';
import * as Y from 'yjs';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { Auth } from '../../core/services/auth';
import { Docs } from '../../core/services/docs';
import { Collab } from '../../core/services/collab';
import { Share } from '../../core/services/share';
import { Document, Permission } from '../../core/models/doc.model';
import { appLogger } from '../../core/utils/app-logger.util';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { parseMarkdownToSanitizedHtml } from '../../core/utils/markdown-to-html.util';
import { Notifier } from '../../shared/services/notifier';
import { EDITOR_CONSTANTS } from './editor.constants';
import {
    anchorSelection,
    DocumentOutline,
    documentWordCount,
    EditorRange,
    labelFormattingControls,
    OutlineEntry,
    resolveSelection,
    SelectionAnchor,
    TOOLBAR_DISPLAY_OPTIONS,
    ToolbarDisplay,
    parseToolbarDisplay,
} from './editor-view';
import { PresenceBar } from '../../shared/presence-bar/presence-bar';
import { OfflineIndicator } from '../../shared/offline-indicator/offline-indicator';
import { SharePanel, SharePanelData } from '../../shared/share-panel/share-panel';
import {
    CoverDialog,
    CoverDialogData,
    CoverDialogResult,
} from '../../shared/cover-dialog/cover-dialog';
import { AiSidebar } from '../../shared/ai-sidebar/ai-sidebar';
import { PrintPreview, PrintPreviewData } from './print-preview/print-preview';
import { createPrintSnapshot } from './print-preview/print-snapshot';

Quill.register('modules/cursors', QuillCursors);

@Component({
    selector: 'app-editor',
    standalone: true,
    imports: [
        ReactiveFormsModule,
        MatIconModule,
        LucideArrowLeft,
        LucideFileDown,
        LucidePrinter,
        LucideImage,
        LucideSparkles,
        LucideUserPlus,
        LucideList,
        LucideEllipsis,
        LucideUndo2,
        LucideRedo2,
        LucideX,
        LucidePanelTop,
        LucideCheck,
        MatButtonModule,
        MatMenuModule,
        MatTooltipModule,
        StableMenuFocus,
        MatChipsModule,
        MatProgressSpinnerModule,
        MatSelectModule,
        MatFormFieldModule,
        QuillEditorComponent,
        RouterLink,
        PresenceBar,
        OfflineIndicator,
        AiSidebar,
    ],
    templateUrl: './editor.html',
    styleUrl: './editor.scss',
    host: { '(window:beforeunload)': 'warnBeforeUnload($event)' },
})
export class Editor implements OnInit, OnDestroy {
    @ViewChild('titleInput') private titleInputRef?: ElementRef<HTMLInputElement>;
    @ViewChild('outlineToggle') private outlineToggleRef?: ElementRef<HTMLButtonElement>;
    @ViewChild('documentActionsButton', { read: ElementRef })
    private documentActionsButton?: ElementRef<HTMLButtonElement>;

    private route = inject(ActivatedRoute);
    private router = inject(Router);
    private readonly destroyRef = inject(DestroyRef);
    private docsService = inject(Docs);
    private collabService = inject(Collab);
    private readonly focusMonitor = inject(FocusMonitor);

    docId!: string;
    private binding: QuillBinding | null = null;
    private quillInstance: Quill | null = null;
    private sharedText: Y.Text | null = null;
    private selectionAnchor: SelectionAnchor | null = null;
    private selectionInvalidated = false;
    private readonly outlineModel = new DocumentOutline();
    private cleanupToolbar?: () => void;
    private canvas?: HTMLElement;
    private formattingToolbar?: HTMLElement;
    private updateQueued = false;
    private destroyed = false;

    readonly outlineOpen = signal(false);
    readonly mobileFormatsExpanded = signal(false);
    readonly wideCanvas = signal(false);
    readonly toolbarDisplayOptions = TOOLBAR_DISPLAY_OPTIONS;
    readonly toolbarDisplay = signal<ToolbarDisplay>(this.loadToolbarDisplay());
    readonly outlineEntries = signal<OutlineEntry[]>([]);
    readonly undoAvailable = signal(false);
    readonly redoAvailable = signal(false);
    readonly wordCount = computed(() => documentWordCount(this.documentContent()));
    readonly pendingChanges = this.collabService.hasPendingChanges;
    readonly leavingEditor = signal(false);
    readonly connectionFeedback = computed(() =>
        this.connectionStatus() === 'connected'
            ? this.pendingChanges()
                ? EDITOR_CONSTANTS.connection.sending
                : EDITOR_CONSTANTS.connection.live
            : this.connectionStatus() === 'connecting'
              ? EDITOR_CONSTANTS.connection.connecting
              : EDITOR_CONSTANTS.connection.offline,
    );
    readonly connectionLabel = computed(() => this.connectionFeedback().label);
    readonly connectionTooltip = computed(() => this.connectionFeedback().description);

    readonly isAiSidebarOpen = signal(false);
    readonly selectedText = signal('');
    readonly documentContent = signal('');

    document = signal<Document | null>(null);
    isLoading = signal(true);
    fatalError = signal<string | null>(null);
    isEditingTitle = signal(false);

    readonly EDITOR_CONSTANTS = EDITOR_CONSTANTS;

    titleControl = new FormControl('', { nonNullable: true });

    connectionStatus = this.collabService.status;
    private readonly exitAccepted = computed(
        () => !this.pendingChanges() && this.connectionStatus() === 'connected',
    );
    private readonly exitAccepted$ = toObservable(this.exitAccepted);
    role = this.collabService.role;
    canEdit = computed(() => this.collabService.canEdit());

    constructor() {
        effect(() => {
            const canEdit = this.canEdit();
            this.quillInstance?.root.setAttribute('aria-readonly', String(!canEdit));
        });
    }

    quillModules: QuillModules = {
        cursors: true,
        // Quill transforms local history against remote updates rather than
        // adding a collaborator's edits to this user's undo stack.
        history: { userOnly: true },

        toolbar: [
            [{ header: [1, 2, 3, false] }],
            [{ font: [] }, { size: ['small', false, 'large', 'huge'] }],
            ['bold', 'italic', 'underline', 'strike'],
            [{ color: [] }, { background: [] }],
            [{ script: 'sub' }, { script: 'super' }],
            [{ list: 'ordered' }, { list: 'bullet' }, { list: 'check' }],
            [{ indent: '-1' }, { indent: '+1' }],
            [{ align: [] }],
            ['blockquote', 'code-block'],
            ['link', 'video'],
            ['clean'],
        ],
    };

    startTitleEdit(): void {
        if (this.role() !== 'OWNER') return;
        this.titleControl.setValue(this.document()?.title ?? '');
        this.isEditingTitle.set(true);
        setTimeout(() => this.titleInputRef?.nativeElement.focus());
    }

    async commitTitleEdit(): Promise<void> {
        if (!this.isEditingTitle()) return; // guard: blur fires after Enter — skip if already committed
        this.isEditingTitle.set(false);
        const newTitle = this.titleControl.value.trim();
        const currentDocument = this.document();
        const currentTitle = currentDocument?.title ?? '';

        if (newTitle && newTitle !== currentTitle) {
            // Optimistic UI Update
            this.document.update((doc) => (doc ? { ...doc, title: newTitle } : null));

            try {
                const updated = await this.docsService.updateDocument(this.docId, {
                    title: newTitle,
                });
                this.document.set(updated);
            } catch {
                // Revert on error
                this.document.update((doc) => (doc ? { ...doc, title: currentTitle } : null));
                appLogger.error(EDITOR_CONSTANTS.renameErrorLog);
                this.notifier.showError(EDITOR_CONSTANTS.renameErrorLog);
            }
        }
    }

    cancelTitleEdit(): void {
        this.isEditingTitle.set(false);
    }

    // Access Denied / Fatal Error state
    readonly accessDeniedDocId = signal<string | null>(null);
    readonly isRequestingAccess = signal(false);
    readonly accessRequestSent = signal(false);
    readonly requestedPermission = signal<Permission>('EDITOR');

    // PDF Export
    readonly isDownloadingPdf = signal(false);
    private printPreviewDialog: MatDialogRef<PrintPreview> | null = null;
    readonly canPreviewPrint = computed(
        () =>
            this.collabService.ready() &&
            (['OWNER', 'EDITOR', 'VIEWER'] as const).some((role) => role === this.role()) &&
            this.document() !== null &&
            !this.isLoading() &&
            !this.fatalError() &&
            !this.accessDeniedDocId() &&
            !!this.quillInstance &&
            !!this.binding,
    );

    private shareService = inject(Share);
    private notifier = inject(Notifier);
    private dialog = inject(MatDialog);
    private authService = inject(Auth);

    openShareDialog(): void {
        const doc = this.document();
        if (!doc) return;

        this.dialog.open<SharePanel, SharePanelData>(SharePanel, {
            data: {
                document: doc,
                isOwner: doc.ownerId === this.authService.user()?.id,
            },
            width: '800px',
            maxWidth: '90vw',
        });
    }

    openCoverDialog(): void {
        const doc = this.document();
        if (!doc) return;

        const dialogRef = this.dialog.open<CoverDialog, CoverDialogData, CoverDialogResult>(
            CoverDialog,
            {
                data: {
                    mode: 'edit',
                    currentCoverImageUrl: doc.coverImageUrl,
                    currentCoverPublicId: doc.coverPublicId,
                    currentCoverType: doc.coverType,
                    documentTitle: doc.title,
                },
                width: '880px',
                maxWidth: '92vw',
                panelClass: 'cover-dialog-panel',
                restoreFocus: this.documentActionsButton?.nativeElement ?? true,
            },
        );

        dialogRef.afterClosed().subscribe(async (result) => {
            if (!result) return;

            if (result.action === 'apply' && result.coverImageUrl) {
                this.document.update((d) =>
                    d
                        ? {
                              ...d,
                              coverImageUrl: result.coverImageUrl,
                              coverPublicId: result.coverPublicId,
                              coverType: result.coverType,
                          }
                        : d,
                );

                try {
                    await this.docsService.setCover(doc.id, {
                        coverImageUrl: result.coverImageUrl,
                        coverPublicId: result.coverPublicId,
                        coverType: result.coverType,
                    });
                    this.notifier.showSuccess('Document cover updated');
                } catch {
                    this.notifier.showError('Failed to update cover');
                }
            } else if (result.action === 'remove') {
                this.document.update((d) =>
                    d
                        ? {
                              ...d,
                              coverImageUrl: null,
                              coverPublicId: null,
                              coverType: null,
                          }
                        : d,
                );

                try {
                    await this.docsService.removeCover(doc.id);
                    this.notifier.showSuccess('Document cover removed');
                } catch {
                    this.notifier.showError('Failed to remove cover');
                }
            }
        });
    }

    openPrintPreview(): void {
        const doc = this.document();
        const role = this.role();
        if (
            !this.canPreviewPrint() ||
            !this.quillInstance ||
            !doc ||
            !role ||
            this.printPreviewDialog
        )
            return;
        try {
            const snapshot = createPrintSnapshot(this.quillInstance.getContents());
            const dialog = this.dialog.open<PrintPreview, PrintPreviewData>(PrintPreview, {
                data: {
                    title: doc.title,
                    snapshot,
                    authorized: () =>
                        this.canPreviewPrint() &&
                        this.document()?.id === doc.id &&
                        this.role() === role,
                },
                width: '960px',
                maxWidth: '96vw',
                maxHeight: '96dvh',
                panelClass: 'collabdocs-print-preview-overlay',
                autoFocus: 'first-heading',
                restoreFocus: this.documentActionsButton?.nativeElement ?? true,
                ariaLabel: 'Print preview',
            });
            this.printPreviewDialog = dialog;
            dialog.afterClosed().subscribe(() => {
                this.printPreviewDialog = null;
            });
        } catch {
            this.notifier.showError('Unable to prepare the print preview. Try Download as PDF.');
        }
    }

    async downloadPdf(): Promise<void> {
        // Target ONLY the content area (.ql-editor), bypassing the toolbar entirely
        const editorEl = this.quillInstance?.root;
        if (!editorEl) {
            this.notifier.showError(EDITOR_CONSTANTS.pdfError);
            return;
        }

        this.isDownloadingPdf.set(true);

        try {
            // Ensure jsPDF can find html2canvas
            (window as unknown as { html2canvas: unknown }).html2canvas = html2canvas;

            const doc = new jsPDF({
                orientation: 'p',
                unit: 'pt',
                format: 'a4',
            });

            const rawTitle = this.document()?.title || EDITOR_CONSTANTS.defaultPdfFilename;
            const safeTitle = rawTitle.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();

            const margins = EDITOR_CONSTANTS.pdfMarginPt;
            const contentWidth = 595.28 - margins[1] - margins[3];

            await doc.html(editorEl, {
                callback: (pdf) => {
                    pdf.save(`${safeTitle}.pdf`);
                    this.notifier.showSuccess(EDITOR_CONSTANTS.pdfSuccess);
                },
                margin: margins as unknown as number[], // Ensure type compatibility
                x: 0,
                y: 0,
                width: contentWidth,
                windowWidth: 687, // Maintains 0.75 ratio (515.28 / 687) so 16px renders as 12pt
                autoPaging: 'text',
                html2canvas: {
                    scale: 1, // Fixed scale to prevent retina/high-DPI zoom bugs in jsPDF
                    useCORS: true,
                    logging: false,
                    onclone: (clonedDoc) => {
                        // html2canvas clones the DOM into an iframe natively, preventing visible flashes.
                        // Strip UI padding from the clone so we don't double up on PDF margins.
                        const clonedEditor = clonedDoc.querySelector('.ql-editor') as HTMLElement;
                        if (clonedEditor) {
                            clonedEditor.style.padding = '0';
                            clonedEditor.style.height = 'auto';
                            clonedEditor.style.minHeight = '0';
                            clonedEditor.style.width = '687px';
                            clonedEditor.style.maxWidth = 'none';
                            clonedEditor.style.margin = '0';
                            clonedEditor.style.border = '0';
                            clonedEditor.style.boxShadow = 'none';
                            clonedEditor.style.background = '#ffffff';
                            clonedEditor.style.setProperty('--mat-sys-on-surface', '#202124');
                            clonedEditor.style.setProperty(
                                '--mat-sys-on-surface-variant',
                                '#454b54',
                            );
                            clonedEditor.style.overflow = 'visible';
                        }
                    },
                },
            });
        } catch (err) {
            appLogger.error(`PDF export failed: ${err}`);
            this.notifier.showError(EDITOR_CONSTANTS.pdfError);
        } finally {
            this.isDownloadingPdf.set(false);
        }
    }

    async requestAccess(): Promise<void> {
        const id = this.accessDeniedDocId();
        if (!id) return;

        this.isRequestingAccess.set(true);
        try {
            await this.shareService.requestAccess(id, this.requestedPermission());
            this.accessRequestSent.set(true);
            this.notifier.showSuccess(EDITOR_CONSTANTS.requestAccessSuccess);
        } catch (err) {
            this.notifier.showError(extractErrorMessage(err, EDITOR_CONSTANTS.requestAccessError));
        } finally {
            this.isRequestingAccess.set(false);
        }
    }

    async ngOnInit(): Promise<void> {
        this.docId = this.route.snapshot.paramMap.get('id')!;

        try {
            const doc = await this.docsService.getDocument(this.docId);
            this.document.set(doc);
        } catch (err: unknown) {
            if ((err as HttpErrorResponse).status === 403) {
                this.accessDeniedDocId.set(this.docId);
            } else {
                this.fatalError.set('Document not found or an unexpected error occurred.');
            }
            this.isLoading.set(false);
            return;
        }

        this.isLoading.set(false);
    }

    onEditorCreated(quill: Quill): void {
        this.quillInstance = quill;
        const toolbarModule = quill.getModule('toolbar') as { container: HTMLElement };
        this.formattingToolbar = toolbarModule.container;
        this.formattingToolbar.dataset['display'] = this.toolbarDisplay();
        this.cleanupToolbar = labelFormattingControls(this.formattingToolbar);
        quill.root.setAttribute('role', 'textbox');
        quill.root.setAttribute('aria-multiline', 'true');
        quill.root.setAttribute('aria-label', 'Document content');
        quill.root.setAttribute('aria-keyshortcuts', 'Escape');
        quill.root.setAttribute(
            'aria-description',
            'Press Escape to move focus to the document outline control.',
        );
        this.focusMonitor.monitor(quill.root);
        quill.root.addEventListener('pointerdown', this.onAlreadyFocusedPointer);
        quill.root.setAttribute('aria-readonly', String(!this.canEdit()));
        quill.root.addEventListener('keydown', this.onEditorEscape);
        this.canvas = quill.container;
        this.canvas.setAttribute('tabindex', '0');
        this.canvas.setAttribute('role', 'region');
        this.canvas.setAttribute('aria-label', 'Scrollable document canvas');
        this.focusMonitor.monitor(this.canvas);
        this.canvas.addEventListener('pointerdown', this.onAlreadyFocusedPointer);
        this.canvas.addEventListener('scroll', this.onCanvasScroll, { passive: true });

        const ydoc = this.collabService.connect(this.docId);
        this.sharedText = ydoc.getText('content');
        const awareness = this.collabService.getAwareness();
        if (!awareness) {
            appLogger.error('Awareness not initialized — cursors will not sync');
            return;
        }
        quill.on('selection-change', this.onSelectionChange);
        quill.on('editor-change', this.onEditorChange);
        this.binding = new QuillBinding(this.sharedText, quill, awareness);
        this.refreshView();
    }

    private readonly onSelectionChange = (
        range: EditorRange | null,
        _oldRange: EditorRange | null,
        source: string,
    ): void => {
        // Focus leaving the editor (e.g. the assistant) is not a new selection.
        // A programmatic remote reflow must not replace the user's original target.
        if (range && source === 'user') this.rememberSelection(range);
        else if (!range && !this.isAiSidebarOpen()) this.selectedText.set('');
    };

    // A pointer click on an already keyboard-focused editor does not emit
    // another native focus event. Update only that element's focus origin;
    // never programmatically focus an unfocused editor or change selection.
    private readonly onAlreadyFocusedPointer = (event: PointerEvent): void => {
        const target = event.currentTarget;
        if (target instanceof HTMLElement && document.activeElement === target) {
            this.focusMonitor.focusVia(target, event.pointerType === 'touch' ? 'touch' : 'mouse');
        }
    };

    private readonly onEditorEscape = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        const target = this.outlineToggleRef?.nativeElement;
        if (!target) return;
        event.preventDefault();
        this.invalidateSelection();
        target.focus();
    };

    private readonly onEditorChange = (eventName: string): void => {
        if (eventName !== 'text-change' || this.updateQueued) return;
        this.updateQueued = true;
        queueMicrotask(() => {
            this.updateQueued = false;
            this.refreshView();
        });
    };

    private readonly onCanvasScroll = (): void => {
        // A navigation scroll while the editor is blurred invalidates the old
        // assistant target rather than unexpectedly replacing an offscreen range.
        if (!this.quillInstance?.hasFocus()) this.invalidateSelection();
    };

    private invalidateSelection(): void {
        this.selectionInvalidated = this.selectionInvalidated || this.selectionAnchor !== null;
        this.selectionAnchor = null;
        this.selectedText.set('');
    }

    private refreshView(): void {
        const quill = this.quillInstance;
        if (!quill || this.destroyed) return;
        this.documentContent.set(quill.getText());
        this.outlineEntries.set(this.outlineModel.read(quill.root));
        this.undoAvailable.set(quill.history.stack.undo.length > 0);
        this.redoAvailable.set(quill.history.stack.redo.length > 0);
        const range = this.resolveAiRange();
        this.selectedText.set(range?.length ? quill.getText(range.index, range.length) : '');
    }

    private rememberSelection(range: EditorRange): void {
        const quill = this.quillInstance;
        if (!quill || !this.sharedText) return;
        // Y.Text can omit Quill's trailing sentinel; never anchor beyond its end.
        const index = Math.min(range.index, this.sharedText.length);
        const length = Math.min(range.length, this.sharedText.length - index);
        this.selectionInvalidated = false;
        this.selectionAnchor = anchorSelection(
            this.sharedText,
            { index, length },
            quill.getContents(index, length),
        );
        this.selectedText.set(length ? quill.getText(index, length) : '');
    }

    private resolveAiRange(): EditorRange | null {
        const quill = this.quillInstance;
        if (!quill || !this.sharedText || !this.selectionAnchor) return null;
        return resolveSelection(this.sharedText, this.selectionAnchor, (index, length) =>
            quill.getContents(index, length),
        );
    }

    toggleOutline(): void {
        this.outlineOpen.update((value) => !value);
    }

    private loadToolbarDisplay(): ToolbarDisplay {
        try {
            return parseToolbarDisplay(localStorage.getItem(EDITOR_CONSTANTS.toolbarDisplayKey));
        } catch {
            return 'icons';
        }
    }

    setToolbarDisplay(display: ToolbarDisplay): void {
        this.toolbarDisplay.set(display);
        if (this.formattingToolbar) this.formattingToolbar.dataset['display'] = display;
        try {
            localStorage.setItem(EDITOR_CONSTANTS.toolbarDisplayKey, display);
        } catch {
            // View preference remains usable for this editor even if storage is blocked.
        }
    }

    setWideCanvas(wide: boolean): void {
        this.wideCanvas.set(wide);
    }

    jumpToHeading(entry: OutlineEntry): void {
        const root = this.quillInstance?.root;
        if (!root?.contains(entry.element) || !this.canvas) return;
        const top =
            entry.element.getBoundingClientRect().top - this.canvas.getBoundingClientRect().top;
        this.canvas.scrollTo({ top: this.canvas.scrollTop + top - 16, behavior: 'auto' });
        // Keep focus on the outline link. Do not move the editing caret or write
        // a navigation marker into the shared document.
    }

    undo(): void {
        if (!this.quillInstance || !this.canEdit()) return;
        this.quillInstance.history.undo();
        this.refreshView();
    }

    redo(): void {
        if (!this.quillInstance || !this.canEdit()) return;
        this.quillInstance.history.redo();
        this.refreshView();
    }

    toggleAiSidebar(): void {
        this.isAiSidebarOpen.update((value) => !value);
        this.refreshView();
    }

    onAiInsert(markdownOrHtml: string): void {
        if (!this.quillInstance || !this.canEdit() || !this.collabService.ready()) {
            this.notifier.showError(
                'Wait for the editor to reconnect and sync with editing permission.',
            );
            return;
        }
        const cleanHtml = parseMarkdownToSanitizedHtml(markdownOrHtml);
        const range = this.resolveAiRange();
        if (this.selectionInvalidated || (this.selectionAnchor && !range)) {
            this.notifier.showError(
                'Your selection changed. Place the cursor again before inserting.',
            );
            return;
        }
        const index = range ? range.index : Math.max(0, this.quillInstance.getLength() - 1);
        this.quillInstance.history.cutoff();
        const lengthBefore = this.quillInstance.getLength();
        this.quillInstance.clipboard.dangerouslyPasteHTML(index, cleanHtml, 'user');
        const insertedLength = this.quillInstance.getLength() - lengthBefore;

        this.quillInstance.history.cutoff();
        const caret = index + Math.max(0, insertedLength);
        this.quillInstance.setSelection(caret, 0, 'user');
        this.rememberSelection({ index: caret, length: 0 });
        this.quillInstance.focus();
    }

    onAiReplace(markdownOrHtml: string): void {
        if (!this.quillInstance || !this.canEdit() || !this.collabService.ready()) {
            this.notifier.showError(
                'Wait for the editor to reconnect and sync with editing permission.',
            );
            return;
        }
        const cleanHtml = parseMarkdownToSanitizedHtml(markdownOrHtml);
        const range = this.resolveAiRange();

        if (!range || range.length === 0) {
            this.notifier.showError('Select the text you want to replace in this editor first.');
            return;
        }
        const replacement = this.quillInstance.clipboard.convert({ html: cleanHtml });
        if (!replacement.length()) {
            this.notifier.showError('No content to replace the selection with.');
            return;
        }
        this.quillInstance.history.cutoff();
        this.quillInstance.updateContents(
            new Delta().retain(range.index).delete(range.length).concat(replacement),
            'user',
        );
        this.quillInstance.history.cutoff();
        const caret = range.index + replacement.length();
        this.quillInstance.setSelection(caret, 0, 'user');
        this.rememberSelection({ index: caret, length: 0 });
        this.quillInstance.focus();
    }

    // Only the deliberate Back to documents action waits for pending local edits.
    // Existing forced lifecycle transitions remain unchanged.
    async returnToDocuments(): Promise<void> {
        if (this.leavingEditor() || this.destroyed) return;
        this.leavingEditor.set(true);
        try {
            if (this.pendingChanges()) {
                const accepted = await firstValueFrom(
                    this.exitAccepted$.pipe(
                        filter(() => this.exitAccepted()),
                        map(() => true),
                        take(1),
                        timeout({ first: EDITOR_CONSTANTS.leaveWaitMs, with: () => of(false) }),
                        takeUntilDestroyed(this.destroyRef),
                    ),
                    { defaultValue: false },
                );
                if (this.destroyed) return;
                if (!accepted || this.pendingChanges()) {
                    this.notifier.showError(EDITOR_CONSTANTS.leavePendingError);
                    return;
                }
            }
            await this.router.navigate(['/home']);
        } finally {
            if (!this.destroyed) this.leavingEditor.set(false);
        }
    }

    warnBeforeUnload(event: BeforeUnloadEvent): void {
        if (!this.pendingChanges()) return;
        event.preventDefault();
        event.returnValue = true;
    }

    openGeminiWorkspace(): void {
        if (this.docId) {
            window.open(`/documents/${this.docId}/ai`, '_blank');
        }
    }

    ngOnDestroy(): void {
        this.printPreviewDialog?.componentInstance?.invalidate();
        this.destroyed = true;
        this.quillInstance?.root.removeEventListener('keydown', this.onEditorEscape);
        if (this.quillInstance) {
            this.quillInstance.root.removeEventListener(
                'pointerdown',
                this.onAlreadyFocusedPointer,
            );
            this.focusMonitor.stopMonitoring(this.quillInstance.root);
        }
        this.quillInstance?.off('selection-change', this.onSelectionChange);
        this.quillInstance?.off('editor-change', this.onEditorChange);
        this.canvas?.removeEventListener('scroll', this.onCanvasScroll);
        if (this.canvas) {
            this.canvas.removeEventListener('pointerdown', this.onAlreadyFocusedPointer);
            this.focusMonitor.stopMonitoring(this.canvas);
        }
        this.cleanupToolbar?.();
        this.binding?.destroy();
        this.selectionAnchor = null;
        this.sharedText = null;
        this.quillInstance = null;
        this.collabService.disconnect();
    }
}
