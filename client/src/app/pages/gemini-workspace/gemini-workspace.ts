import {
    Component,
    DestroyRef,
    ElementRef,
    OnInit,
    Pipe,
    PipeTransform,
    ViewChild,
    computed,
    effect,
    inject,
    signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import {
    LucideArrowLeft,
    LucideArrowUp,
    LucideArrowUpRight,
    LucideBookOpenText,
    LucideCheck,
    LucideChevronDown,
    LucideCopy,
    LucideFileText,
    LucideListPlus,
    LucideRotateCcw,
    LucideSlidersHorizontal,
    LucideSquare,
    LucideSquarePen,
} from '@lucide/angular';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { HttpErrorResponse } from '@angular/common/http';
import * as Y from 'yjs';
import Quill from 'quill';
import { Docs } from '../../core/services/docs';
import { Collab } from '../../core/services/collab';
import { Ai, StreamCallbacks } from '../../core/services/ai';
import { Notifier } from '../../shared/services/notifier';
import { Document } from '../../core/models/doc.model';
import {
    formatMarkdownForDisplay,
    parseMarkdownToSanitizedHtml,
} from '../../core/utils/markdown-to-html.util';
import {
    AiActionPayload,
    AiActionType,
    AiChatPayload,
    AiTone,
    ChatMessage,
} from '../../core/models/ai.model';
import { GEMINI_WORKSPACE_CONSTANTS } from './gemini-workspace.constants';

// Each rendered turn caches its own last value. Streaming a new reply does not
// repeatedly parse and sanitize every earlier response on each Angular pass.
@Pipe({ name: 'deskMarkdown', standalone: true })
export class DeskMarkdown implements PipeTransform {
    transform(text: string): string {
        return formatMarkdownForDisplay(text);
    }
}

@Component({
    selector: 'app-gemini-workspace',
    standalone: true,
    imports: [
        CommonModule,
        DeskMarkdown,
        ReactiveFormsModule,
        RouterLink,
        LucideArrowLeft,
        LucideArrowUp,
        LucideArrowUpRight,
        LucideBookOpenText,
        LucideCheck,
        LucideChevronDown,
        LucideCopy,
        LucideFileText,
        LucideListPlus,
        LucideRotateCcw,
        LucideSlidersHorizontal,
        LucideSquare,
        LucideSquarePen,
        MatMenuModule,
        MatProgressSpinnerModule,
    ],
    templateUrl: './gemini-workspace.html',
    styleUrl: './gemini-workspace.scss',
})
export class GeminiWorkspace implements OnInit {
    private route = inject(ActivatedRoute);
    private docsService = inject(Docs);
    private collabService = inject(Collab);
    private aiService = inject(Ai);
    private notifier = inject(Notifier);
    private destroyRef = inject(DestroyRef);

    @ViewChild('messagesScrollArea') private messagesScrollArea?: ElementRef<HTMLDivElement>;
    @ViewChild('promptTextareaRef') private promptTextareaRef?: ElementRef<HTMLTextAreaElement>;

    // Constants
    readonly CONSTANTS = GEMINI_WORKSPACE_CONSTANTS;
    readonly AiActionType = AiActionType;

    // Document State
    docId = signal<string>('');
    document = signal<Document | null>(null);
    documentText = signal<string>('');
    isLoading = signal<boolean>(true);
    accessDenied = signal<boolean>(false);
    fatalError = signal<string | null>(null);

    readonly closedSource = computed(() => {
        // Ignore terminal flags from an older route while this document loads.
        if (this.isLoading() || this.fatalError() || this.accessDenied()) return null;
        if (this.collabService.documentDeleted()) return 'deleted';
        return this.collabService.accessRevoked() ? 'revoked' : null;
    });
    private ydoc: Y.Doc | null = null;
    private sourceText?: Y.Text;
    private readonly readSource = () => this.documentText.set(this.sourceText?.toString() ?? '');
    private releaseSource(): void {
        this.sourceText?.unobserve(this.readSource);
        this.sourceText = undefined;
        this.ydoc = null;
    }
    private clipboardConverter: Quill | null = null;
    private abortController: AbortController | null = null;
    private lastOperation: (() => Promise<void>) | null = null;
    private followConversation = true;
    private scrollFrame: number | null = null;
    readonly contextOpen = signal(false);
    readonly lastReplyId = signal('');
    readonly announcement = signal('');
    readonly hasDocumentContext = this.collabService.ready;
    readonly connectionLabel = computed(() => {
        if (this.connectionStatus() === 'disconnected') return 'Offline';
        return this.hasDocumentContext() ? 'Live' : 'Connecting';
    });
    readonly excerpt = computed(() => this.documentText().trim().slice(0, 360));

    // Collaboration Status
    connectionStatus = this.collabService.status;
    role = this.collabService.role;
    canEdit = computed(() => this.collabService.canEdit());
    canAppend = computed(() => !this.isLoading() && this.collabService.ready() && this.canEdit());
    appendedResponses = signal<ReadonlySet<string>>(new Set());
    uncertainResponses = signal<ReadonlySet<string>>(new Set());

    wordCount = computed(() => {
        const text = this.documentText().trim();
        return text ? text.split(/\s+/).filter(Boolean).length : 0;
    });

    // Chat State
    readonly messages = signal<(ChatMessage & { stopped?: boolean })[]>([]);

    promptControl = new FormControl('', { nonNullable: true });
    isStreaming = signal<boolean>(false);
    copiedMessageId = signal<string | null>(null);

    constructor() {
        effect(() => {
            if (!this.closedSource()) return;
            this.abortCurrentStream();
            this.isStreaming.set(false);
            this.releaseSource();
            this.lastOperation = null;
            this.announcement.set('');
            this.document.set(null);
            this.documentText.set('');
            this.messages.set([]);
            this.promptControl.reset('');
        });
        this.destroyRef.onDestroy(() => {
            this.releaseSource();
            this.abortCurrentStream();
            if (this.scrollFrame !== null) cancelAnimationFrame(this.scrollFrame);
            this.clipboardConverter = null;
            this.collabService.disconnect();
        });
    }

    async ngOnInit(): Promise<void> {
        const id = this.route.snapshot.paramMap.get('id');
        if (!id) {
            this.fatalError.set('No document ID specified');
            this.isLoading.set(false);
            return;
        }

        this.docId.set(id);

        try {
            // 1. Fetch document metadata
            const doc = await this.docsService.getDocument(id);
            if (this.destroyRef.destroyed) return;
            this.document.set(doc);

            // 2. Connect via Socket.IO/Yjs to load live document content
            this.ydoc = this.collabService.connect(id);
            this.sourceText = this.ydoc.getText('content');
            this.readSource();
            this.sourceText.observe(this.readSource);
            this.isLoading.set(false);
        } catch (err: unknown) {
            this.isLoading.set(false);
            if (err instanceof HttpErrorResponse && err.status === 403) {
                this.accessDenied.set(true);
            } else {
                this.fatalError.set(
                    'Unable to load document or you do not have permission to access it.',
                );
            }
        }
    }

    // =========================================================
    // CONVERSATION EXECUTION
    // =========================================================

    onPromptKeydown(event: KeyboardEvent): void {
        if (!event.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            this.sendPrompt();
        }
    }

    onPromptInput(event: Event): void {
        const textarea = event.target as HTMLTextAreaElement;
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 140) + 'px';
    }

    async sendPrompt(promptTextOverride?: string): Promise<void> {
        const text = promptTextOverride ?? this.promptControl.value.trim();
        if (!text || this.isStreaming() || this.closedSource()) return;

        if (!promptTextOverride) {
            this.promptControl.setValue('');
            if (this.promptTextareaRef) {
                this.promptTextareaRef.nativeElement.style.height = 'auto';
            }
        }

        const history = this.messages()
            .filter((m) => m.content && !m.error)
            .map((m) => ({ role: m.role, content: m.content }));
        const modelMsgId = this.newTurn(text);

        const payload: AiChatPayload = {
            docId: this.docId(),
            message: text,
            history,
            documentContent: this.documentText(),
        };

        this.lastOperation = () =>
            this.readReply(modelMsgId, (events, signal) =>
                this.aiService.streamChat(payload, events, signal),
            );
        await this.lastOperation();
    }

    // =========================================================
    // COMPACT TOOLS MENU ACTIONS
    // =========================================================

    async runAction(
        action: AiActionType,
        opts?: { tone?: AiTone; targetLanguage?: string; prompt?: string },
    ): Promise<void> {
        if (this.isStreaming() || this.closedSource()) return;

        let label = action.toString().toLowerCase().replace('_', ' ');
        if (opts?.tone) label += ` (${opts.tone})`;
        if (opts?.targetLanguage) label += ` (${opts.targetLanguage})`;

        const modelMsgId = this.newTurn('Run tool: ' + label, action);

        const payload: AiActionPayload = {
            docId: this.docId(),
            action,
            prompt: opts?.prompt,
            documentContent: this.documentText(),
            tone: opts?.tone,
            targetLanguage: opts?.targetLanguage,
        };

        this.lastOperation = () =>
            this.readReply(modelMsgId, (events, signal) =>
                this.aiService.streamAction(payload, events, signal),
            );
        await this.lastOperation();
    }

    private newTurn(content: string, action?: AiActionType): string {
        const turn = crypto.randomUUID();
        const timestamp = new Date();
        const reply = 'reply-' + turn;
        this.messages.update((messages) => [
            ...messages,
            { id: 'request-' + turn, role: 'user', content, timestamp },
            { id: reply, role: 'model', content: '', timestamp, action, isStreaming: true },
        ]);
        this.lastReplyId.set(reply);
        this.followConversation = true;
        this.scrollToBottom();
        return reply;
    }

    private async readReply(
        id: string,
        read: (events: StreamCallbacks, signal: AbortSignal) => Promise<void>,
    ): Promise<void> {
        const controller = new AbortController();
        this.abortController = controller;
        this.isStreaming.set(true);
        this.announcement.set('Generating response.');
        this.updateMessageContent(id, '', true);
        let text = '';
        const current = () => this.abortController === controller && !this.closedSource();
        const finish = () => {
            this.abortController = null;
            this.isStreaming.set(false);
        };
        await read(
            {
                onChunk: (chunk) => {
                    if (!current()) return;
                    text += chunk;
                    this.updateMessageContent(id, text, true);
                    this.scrollToBottom();
                },
                onComplete: () => {
                    if (!current()) return;
                    this.updateMessageContent(id, text, false);
                    this.announcement.set('Response ready.');
                    finish();
                },
                onError: (message) => {
                    if (!current()) return;
                    this.updateMessageError(id, message);
                    this.announcement.set('The response could not be completed.');
                    this.notifier.showError(message);
                    finish();
                },
            },
            controller.signal,
        );
    }

    stopGeneration(): void {
        if (!this.isStreaming()) return;
        const id = this.lastReplyId();
        this.abortCurrentStream();
        this.messages.update((items) =>
            items.map((item) =>
                item.id === id ? { ...item, isStreaming: false, stopped: true } : item,
            ),
        );
        this.announcement.set('Response stopped.');
        this.isStreaming.set(false);
        this.promptTextareaRef?.nativeElement.focus({ preventScroll: true });
    }

    async regenerateLast(): Promise<void> {
        if (!this.isStreaming() && !this.closedSource() && this.lastOperation)
            await this.lastOperation();
    }

    // =========================================================
    // DOCUMENT INTEGRATION
    // =========================================================

    insertIntoDocument(text: string, messageId: string): void {
        if (
            !text.trim() ||
            this.appendedResponses().has(messageId) ||
            this.uncertainResponses().has(messageId)
        )
            return;
        if (!this.canEdit()) {
            this.notifier.showError('Editing is not permitted for this document.');
            return;
        }
        if (!this.canAppend() || !this.ydoc) {
            this.notifier.showError(
                'Wait for the document to reconnect and sync before appending.',
            );
            return;
        }
        try {
            // Convert with the same sanitized Markdown/Quill clipboard path
            // as the editor, but apply exactly one Yjs transaction in THIS tab.
            // Editor tabs receive the resulting CRDT update, not an edit command.
            this.clipboardConverter ??= new Quill(document.createElement('div'), {
                modules: { toolbar: false },
            });
            const content = this.clipboardConverter.clipboard.convert({
                html: parseMarkdownToSanitizedHtml(text),
            });
            if (!content.ops.length || !content.ops.some((op) => op.insert !== undefined)) {
                this.notifier.showError('No content to append.');
                return;
            }

            const ytext = this.ydoc.getText('content');
            const end = ytext.length;
            const separator = end > 0 && !ytext.toString().endsWith('\n') ? '\n' : '';
            // If an exception occurs after mutation begins, Yjs does not
            // roll back the transaction; do not allow an uncertain retry.
            this.uncertainResponses.update((previous) => new Set([...previous, messageId]));
            this.ydoc.transact(() => {
                // Quill's editor represents its terminal newline implicitly.
                // Append at the end of the synchronized Y.Text, never to a
                // cursor/selection belonging to a different browser tab.
                ytext.applyDelta([
                    ...(end ? [{ retain: end }] : []),
                    ...(separator ? [{ insert: separator }] : []),
                    ...content.ops,
                ]);
            }, 'gemini-workspace-append');
            this.appendedResponses.update((previous) => new Set([...previous, messageId]));
            this.uncertainResponses.update((previous) => {
                const remaining = new Set(previous);
                remaining.delete(messageId);
                return remaining;
            });
        } catch {
            this.notifier.showError(
                'Unable to append the response. Check the document before retrying.',
            );
        }
    }

    async copyToClipboard(id: string, text: string): Promise<void> {
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            this.copiedMessageId.set(id);
            this.notifier.showSuccess('Copied to clipboard');
            setTimeout(() => {
                if (this.copiedMessageId() === id) {
                    this.copiedMessageId.set(null);
                }
            }, 2000);
        } catch {
            this.notifier.showError('Failed to copy to clipboard');
        }
    }

    // =========================================================
    // MARKDOWN & SCROLL
    // =========================================================

    private updateMessageContent(id: string, content: string, isStreaming: boolean): void {
        this.messages.update((msgs) =>
            msgs.map((m) =>
                m.id === id ? { ...m, content, isStreaming, stopped: false, error: undefined } : m,
            ),
        );
    }

    private updateMessageError(id: string, error: string): void {
        this.messages.update((msgs) =>
            msgs.map((m) =>
                m.id === id
                    ? {
                          ...m,
                          content: '',
                          isStreaming: false,
                          error,
                      }
                    : m,
            ),
        );
    }

    private abortCurrentStream(): void {
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
    }

    onConversationScroll(element: HTMLElement): void {
        // Once the reader moves up, incoming chunks must not take their place away.
        this.followConversation =
            element.scrollHeight - element.clientHeight - element.scrollTop <= 32;
    }

    private scrollToBottom(): void {
        if (!this.followConversation || !this.messagesScrollArea || this.scrollFrame !== null)
            return;
        this.scrollFrame = requestAnimationFrame(() => {
            this.scrollFrame = null;
            const element = this.messagesScrollArea?.nativeElement;
            if (this.followConversation && element) element.scrollTop = element.scrollHeight;
        });
    }
}
