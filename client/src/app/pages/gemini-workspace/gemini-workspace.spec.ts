import {
    createEnvironmentInjector,
    EnvironmentInjector,
    runInInjectionContext,
    signal,
    WritableSignal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import Quill from 'quill';
import { Ai } from '../../core/services/ai';
import { Auth } from '../../core/services/auth';
import { Collab } from '../../core/services/collab';
import { Docs } from '../../core/services/docs';
import { Share } from '../../core/services/share';
import { Notifier } from '../../shared/services/notifier';
import { GeminiWorkspace } from './gemini-workspace';
import { Editor } from '../editor/editor';

// A BroadcastChannel delivery model with distinct channels and asynchronous
// cross-tab delivery. The source never receives its own posted message.
class TabChannel {
    static channels = new Set<TabChannel>();
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly name: string) {
        TabChannel.channels.add(this);
    }
    postMessage(value: unknown) {
        for (const channel of TabChannel.channels) {
            if (channel !== this && channel.name === this.name) {
                queueMicrotask(() =>
                    channel.onmessage?.({ data: structuredClone(value) } as MessageEvent),
                );
            }
        }
    }
    close() {
        TabChannel.channels.delete(this);
    }
}

describe('Gemini Workspace document application across tabs', () => {
    const tabs: {
        injector: EnvironmentInjector;
        doc: Y.Doc;
        awareness: Awareness;
        editor?: Editor;
        container?: HTMLDivElement;
        quill?: Quill;
        role: WritableSignal<string>;
        ready: WritableSignal<boolean>;
        status: WritableSignal<string>;
        notifier: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
    }[] = [];
    let workspace: GeminiWorkspace;
    let workspaceDoc: Y.Doc;
    let notices: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
    const docId = 'fixture-doc';
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    function tab() {
        const doc = new Y.Doc();
        const awareness = new Awareness(doc);
        const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
        const status = signal('connected');
        const role = signal('EDITOR');
        const ready = signal(true);
        const injector = createEnvironmentInjector(
            [
                {
                    provide: ActivatedRoute,
                    useValue: { snapshot: { paramMap: { get: () => docId } } },
                },
                { provide: Router, useValue: {} },
                { provide: MatDialog, useValue: {} },
                { provide: Auth, useValue: {} },
                { provide: Share, useValue: {} },
                {
                    provide: Docs,
                    useValue: { getDocument: async () => ({ id: docId, title: 'Fixture' }) },
                },
                { provide: Ai, useValue: {} },
                { provide: Notifier, useValue: notifier },
                {
                    provide: Collab,
                    useValue: {
                        status,
                        role,
                        ready,
                        canEdit: () => role() === 'EDITOR',
                        connect: () => doc,
                        disconnect: vi.fn(),
                        getAwareness: () => awareness,
                    },
                },
            ],
            TestBed.inject(EnvironmentInjector),
        );
        const t = {
            doc,
            awareness,
            injector,
            status,
            role,
            ready,
            notifier,
            editor: undefined as Editor | undefined,
            container: undefined as HTMLDivElement | undefined,
            quill: undefined as Quill | undefined,
        };
        tabs.push(t);
        return t;
    }

    async function editorTab() {
        const t = tab();
        // Real Quill and Yjs binding, independent tab replicas.
        const container = document.createElement('div');
        document.body.appendChild(container);
        const quill = new Quill(container, { modules: { toolbar: [['bold']] } });
        vi.spyOn(quill, 'getSelection').mockReturnValue(null);
        vi.spyOn(quill, 'setSelection').mockImplementation(() => undefined);
        vi.spyOn(quill, 'focus').mockImplementation(() => undefined);
        t.container = container;
        t.quill = quill;
        t.editor = runInInjectionContext(t.injector, () => new Editor());
        await t.editor.ngOnInit();
        t.editor.onEditorCreated(quill);
        return t.doc;
    }

    beforeEach(async () => {
        vi.stubGlobal('BroadcastChannel', TabChannel);
        TestBed.configureTestingModule({});
        const t = tab();
        workspaceDoc = t.doc;
        notices = t.notifier;
        workspace = runInInjectionContext(t.injector, () => new GeminiWorkspace());
        await workspace.ngOnInit();
    });

    afterEach(() => {
        for (const t of tabs.splice(0)) {
            t.editor?.ngOnDestroy();
            t.container?.previousElementSibling?.remove();
            t.container?.remove();
            t.injector.destroy();
            t.awareness.destroy();
            t.doc.destroy();
        }
        for (const channel of TabChannel.channels) channel.close();
        vi.unstubAllGlobals();
        TestBed.resetTestingModule();
    });

    it('applies once with no editor tab and never claims persistence', async () => {
        workspace.insertIntoDocument('Draft', 'reply-1');
        await turn();
        expect(workspaceDoc.getText('content').toString()).toContain('Draft');
        expect(notices.showSuccess).not.toHaveBeenCalled();
    });

    it('applies one insertion when two independent editor tabs receive converging updates', async () => {
        const first = await editorTab();
        const second = await editorTab();
        workspace.insertIntoDocument('Draft', 'reply-1');
        await turn();
        const merged = new Y.Doc();
        for (const doc of [workspaceDoc, first, second])
            Y.applyUpdate(merged, Y.encodeStateAsUpdate(doc));
        const text = merged.getText('content').toString();
        merged.destroy();
        expect(text.match(/Draft/g)).toHaveLength(1);
        // Replayed CRDT updates converge idempotently in both real editors.
        const update = Y.encodeStateAsUpdate(workspaceDoc);
        for (const replica of [first, second]) {
            Y.applyUpdate(replica, update);
            Y.applyUpdate(replica, update);
            expect(replica.getText('content').toString().match(/Draft/g)).toHaveLength(1);
        }
        expect(tabs[1].quill?.getText().match(/Draft/g)).toHaveLength(1);
        expect(tabs[2].quill?.getText().match(/Draft/g)).toHaveLength(1);
    });
    it('appends formatted content once per response, with no destructive replacement', async () => {
        workspaceDoc.getText('content').insert(0, 'Original');
        workspace.insertIntoDocument('**Draft**', 'reply-1');
        workspace.insertIntoDocument('**Draft**', 'reply-1');
        expect(workspaceDoc.getText('content').toString()).toBe('Original\nDraft');
        expect(workspaceDoc.getText('content').toDelta()).toContainEqual({
            insert: 'Draft',
            attributes: { bold: true },
        });
        expect(workspace.appendedResponses().has('reply-1')).toBe(true);
        expect(notices.showSuccess).not.toHaveBeenCalled();
    });

    it('does not append before sync, offline or after viewer downgrade', () => {
        const t = tabs[0];
        t.ready.set(false);
        workspace.insertIntoDocument('Draft', 'reply-1');
        t.status.set('disconnected');
        workspace.insertIntoDocument('Draft', 'reply-2');
        t.ready.set(true);
        t.role.set('VIEWER');
        workspace.insertIntoDocument('Draft', 'reply-3');
        expect(workspaceDoc.getText('content').toString()).toBe('');
        expect(notices.showError).toHaveBeenCalledTimes(3);
        expect(notices.showSuccess).not.toHaveBeenCalled();
        expect(workspace.appendedResponses().size).toBe(0);
    });

    it('requires the actual editor selection for local replacement and never falls back to inserting', async () => {
        const doc = await editorTab();
        const t = tabs[1];
        doc.getText('content').insert(0, 'Original text');
        t.editor!.onAiReplace('replacement');
        expect(doc.getText('content').toString()).toBe('Original text');
        expect(t.notifier.showError).toHaveBeenCalled();
        vi.mocked(t.quill!.getSelection).mockReturnValue({ index: 0, length: 8 });
        t.editor!.onAiReplace('Updated');
        expect(doc.getText('content').toString()).toBe('Updated text');
        expect(workspaceDoc.getText('content').toString()).toBe('');
        expect(t.notifier.showSuccess).not.toHaveBeenCalled();
    });
    it('marks an uncertain transaction without offering a duplicate retry', () => {
        const transact = workspaceDoc.transact.bind(workspaceDoc);
        vi.spyOn(workspaceDoc, 'transact').mockImplementationOnce((fn, origin) => {
            transact(fn, origin);
            throw new Error('Synthetic failure after applying transaction');
        });
        workspace.insertIntoDocument('Draft', 'reply-1');
        workspace.insertIntoDocument('Draft', 'reply-1');
        expect(workspaceDoc.getText('content').toString()).toBe('Draft');
        expect(workspace.uncertainResponses().has('reply-1')).toBe(true);
        expect(workspace.appendedResponses().has('reply-1')).toBe(false);
        expect(notices.showError).toHaveBeenCalledTimes(1);
        expect(notices.showSuccess).not.toHaveBeenCalled();
    });
});
