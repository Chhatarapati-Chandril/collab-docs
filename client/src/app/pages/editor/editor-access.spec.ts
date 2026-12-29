import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { NEVER } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from './editor';
import { AiDocSync } from '../../core/services/ai-doc-sync';
import { Notifier } from '../../shared/services/notifier';
import { environment } from '../../../environments/environment';
import { EDITOR_CONSTANTS } from './editor.constants';

describe('Rendered editor access denial and recovery', () => {
    let fixture: ComponentFixture<Editor>;
    let http: HttpTestingController;
    let host: HTMLElement;
    const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
    const doc = `${environment.apiUrl}/docs/restricted`;
    const request = `${environment.apiUrl}/share/request-access`;
    const render = async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
        fixture.detectChanges();
    };
    const button = (text: string) =>
        Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
            (b) => b.textContent?.trim() === text,
        )!;
    beforeEach(() => {
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            imports: [Editor],
            providers: [
                provideRouter([]),
                provideHttpClient(),
                provideHttpClientTesting(),
                {
                    provide: ActivatedRoute,
                    useValue: { snapshot: { paramMap: convertToParamMap({ id: 'restricted' }) } },
                },
                { provide: AiDocSync, useValue: { events$: NEVER } },
                { provide: Notifier, useValue: notifier },
            ],
        });
        http = TestBed.inject(HttpTestingController);
        fixture = TestBed.createComponent(Editor);
        host = fixture.nativeElement;
        fixture.detectChanges();
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
    });
    it('offers access request instead of editor content for a 403; sends selected role and disables a completed request', async () => {
        http.expectOne(doc).flush({}, { status: 403, statusText: 'Forbidden' });
        await render();
        expect(host.textContent).toContain(EDITOR_CONSTANTS.accessDeniedMsg);
        expect(host.querySelector('quill-editor')).toBeNull();
        expect(host.querySelector('.doc-title')).toBeNull();
        fixture.componentInstance.requestedPermission.set('VIEWER');
        fixture.detectChanges();
        button(EDITOR_CONSTANTS.requestAccessBtn).click();
        fixture.detectChanges();
        const req = http.expectOne(request);
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ docId: 'restricted', permission: 'VIEWER' });
        expect(
            host.querySelector<HTMLButtonElement>('.fatal-error button[mat-flat-button]')?.disabled,
        ).toBe(true);
        req.flush({ data: null });
        await render();
        expect(button('Request sent').disabled).toBe(true);
        expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
        expect(host.querySelector('quill-editor')).toBeNull();
    });
    it('keeps request retryable and does not claim success after server rejection', async () => {
        http.expectOne(doc).flush({}, { status: 403, statusText: 'Forbidden' });
        await render();
        button(EDITOR_CONSTANTS.requestAccessBtn).click();
        http.expectOne(request).flush(
            { error: { message: 'Try later' } },
            { status: 503, statusText: 'Unavailable' },
        );
        await render();
        expect(notifier.showError).toHaveBeenCalledWith('Try later');
        expect(notifier.showSuccess).not.toHaveBeenCalled();
        expect(button(EDITOR_CONSTANTS.requestAccessBtn).disabled).toBe(false);
        expect(button('Request sent')).toBeUndefined();
    });
    it('renders not-found error, not an access request form, for missing documents', async () => {
        http.expectOne(doc).flush({}, { status: 404, statusText: 'Not Found' });
        await render();
        expect(host.textContent).toContain('Document not found or an unexpected error occurred.');
        expect(host.querySelector('quill-editor')).toBeNull();
        expect(button(EDITOR_CONSTANTS.requestAccessBtn)).toBeUndefined();
        http.expectNone(request);
    });
});
