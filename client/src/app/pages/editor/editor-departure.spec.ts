import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { ActivatedRoute, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/services/auth';
import { Collab } from '../../core/services/collab';
import { Docs } from '../../core/services/docs';
import { Share } from '../../core/services/share';
import { Notifier } from '../../shared/services/notifier';
import { Editor } from './editor';
import { EDITOR_CONSTANTS } from './editor.constants';

describe('Editor deliberate document departure', () => {
    let editor: Editor;
    const pending = signal(false);
    const status = signal<'connected' | 'connecting' | 'disconnected'>('connected');
    const navigate = vi.fn(async () => true);
    const showError = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        pending.set(false);
        status.set('connected');
        TestBed.configureTestingModule({
            providers: [
                { provide: ActivatedRoute, useValue: {} },
                { provide: Router, useValue: { navigate } },
                {
                    provide: Collab,
                    useValue: {
                        hasPendingChanges: pending,
                        status,
                        role: signal(null),
                        canEdit: () => true,
                        disconnect: vi.fn(),
                    },
                },
                { provide: Docs, useValue: {} },
                { provide: Share, useValue: {} },
                { provide: Auth, useValue: {} },
                { provide: MatDialog, useValue: {} },
                { provide: Notifier, useValue: { showError } },
            ],
        });
        editor = TestBed.runInInjectionContext(() => new Editor());
        TestBed.tick();
    });

    afterEach(() => {
        editor.ngOnDestroy();
        TestBed.resetTestingModule();
        vi.useRealTimers();
    });

    it('uses truthful collaboration feedback for every connection state', () => {
        expect(editor.connectionLabel()).toBe(EDITOR_CONSTANTS.connection.live.label);
        expect(editor.connectionTooltip()).toBe(EDITOR_CONSTANTS.connection.live.description);
        pending.set(true);
        expect(editor.connectionTooltip()).toBe(EDITOR_CONSTANTS.connection.sending.description);
        status.set('connecting');
        expect(editor.connectionTooltip()).toBe(EDITOR_CONSTANTS.connection.connecting.description);
        status.set('disconnected');
        expect(editor.connectionTooltip()).toBe(EDITOR_CONSTANTS.connection.offline.description);
    });

    it('navigates immediately when there are no pending local edits', async () => {
        const departure = editor.returnToDocuments();
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/home']);
        await departure;
        expect(editor.leavingEditor()).toBe(false);
    });

    it('keeps the document open until pending local edits are accepted, even with repeated clicks', async () => {
        pending.set(true);
        TestBed.tick();
        const departure = editor.returnToDocuments();
        expect(editor.leavingEditor()).toBe(true);
        expect(navigate).not.toHaveBeenCalled();
        await editor.returnToDocuments();
        expect(navigate).not.toHaveBeenCalled();

        pending.set(false);
        TestBed.tick();
        await departure;
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/home']);
        expect(editor.leavingEditor()).toBe(false);
        expect(showError).not.toHaveBeenCalled();
    });

    it('stays in the editor on a bounded wait timeout without discarding pending changes', async () => {
        vi.useFakeTimers();
        pending.set(true);
        TestBed.tick();
        const departure = editor.returnToDocuments();
        await vi.advanceTimersByTimeAsync(EDITOR_CONSTANTS.leaveWaitMs);
        await departure;
        expect(navigate).not.toHaveBeenCalled();
        expect(pending()).toBe(true);
        expect(editor.leavingEditor()).toBe(false);
        expect(showError).toHaveBeenCalledExactlyOnceWith(EDITOR_CONSTANTS.leavePendingError);
    });

    it('warns on browser unload only while local edits remain pending', () => {
        const accepted = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
        editor.warnBeforeUnload(accepted);
        expect(accepted.defaultPrevented).toBe(false);
        pending.set(true);
        const unsent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
        editor.warnBeforeUnload(unsent);
        expect(unsent.defaultPrevented).toBe(true);
    });
});
