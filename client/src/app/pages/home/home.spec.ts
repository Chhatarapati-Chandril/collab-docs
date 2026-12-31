import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Home } from './home';
import { HOME_CONSTANTS } from './home.constants';
import { Document } from '../../core/models/doc.model';
import { environment } from '../../../environments/environment';

describe('Rendered document dashboard', () => {
    let fixture: ComponentFixture<Home>;
    let http: HttpTestingController;
    let host: HTMLElement;
    let navigate: ReturnType<typeof vi.spyOn>;
    let result: Subject<unknown>;
    const open = vi.fn();
    const snack = vi.fn();
    const url = `${environment.apiUrl}/docs`;
    const owned: Document = {
        id: 'owned',
        title: 'My document',
        ownerId: 'me',
        isAnonymous: false,
        publicAccess: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-02',
    };
    const shared: Document = {
        ...owned,
        id: 'shared',
        title: 'Shared document',
        ownerId: 'others',
        owner: { id: 'others', displayName: 'Other User' },
        permission: 'VIEWER',
        updatedAt: '2026-02-01',
    };
    const refresh = (ownedDocs = [owned], sharedDocs = [shared]) =>
        http.expectOne(url).flush({
            data: {
                myDocuments: { count: ownedDocs.length, documents: ownedDocs },
                sharedWithMe: { count: sharedDocs.length, documents: sharedDocs },
            },
        });
    const render = async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
        fixture.detectChanges();
    };
    const titles = () =>
        Array.from(host.querySelectorAll('.doc-title,.list-title'), (el) => el.textContent?.trim());
    const toggle = (label: string) =>
        Array.from(host.querySelectorAll<HTMLButtonElement>('mat-button-toggle button'))
            .find(
                (el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label,
            )!
            .click();
    beforeEach(async () => {
        localStorage.removeItem(HOME_CONSTANTS.viewModeKey);
        open.mockReset();
        snack.mockClear();
        result = new Subject();
        open.mockReturnValue({ afterClosed: () => result.asObservable() });
        TestBed.configureTestingModule({
            imports: [Home],
            providers: [
                provideRouter([]),
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: MatDialog, useValue: { open } },
                { provide: MatSnackBar, useValue: { open: snack } },
            ],
        });
        TestBed.overrideComponent(Home, {
            add: {
                providers: [
                    { provide: MatSnackBar, useValue: { open: snack } },
                    { provide: MatDialog, useValue: { open } },
                ],
            },
        });
        http = TestBed.inject(HttpTestingController);
        navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        fixture = TestBed.createComponent(Home);
        host = fixture.nativeElement;
        fixture.detectChanges();
    });
    afterEach(() => {
        result.complete();
        http.verify();
        TestBed.resetTestingModule();
        localStorage.removeItem(HOME_CONSTANTS.viewModeKey);
    });
    it('renders failed initial load instead of empty documents and retries into real results', async () => {
        http.expectOne(url).flush({}, { status: 429, statusText: 'Too Many Requests' });
        await render();
        expect(host.textContent).not.toContain(HOME_CONSTANTS.emptyStateAll);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(
            'Failed to load documents',
        );
        host.querySelector<HTMLButtonElement>('.load-error button')!.click();
        fixture.detectChanges();
        expect(host.querySelector('.center-spinner')).not.toBeNull();
        refresh();
        await render();
        expect(host.querySelector('.load-error')).toBeNull();
        expect(titles()).toEqual(['Shared document', 'My document']);
    });
    it('retains loaded documents on a failed copy refresh and retries into a successful empty result', async () => {
        refresh();
        await render();
        const copying = fixture.componentInstance.onCopy(owned.id);
        http.expectOne(url + '/owned/copy').flush({ data: { ...owned, id: 'copy' } });
        await copying;
        http.expectOne(url).flush({}, { status: 503, statusText: 'Unavailable' });
        await render();
        expect(titles()).toEqual(['Shared document', 'My document']);
        expect(host.querySelector('[role="alert"]')).not.toBeNull();
        host.querySelector<HTMLButtonElement>('.load-error button')!.click();
        refresh([], []);
        await render();
        expect(host.querySelector('.load-error')).toBeNull();
        expect(host.textContent).toContain(HOME_CONSTANTS.emptyStateAll);
    });
    it('renders loading, sorted documents and owned/shared filters; opens a selected document', async () => {
        expect(host.querySelector('.center-spinner')).not.toBeNull();
        refresh();
        await render();
        expect(titles()).toEqual(['Shared document', 'My document']);
        expect(host.querySelector('.doc-meta')?.textContent).toContain('Edited');
        expect(host.querySelector('.card-strip')?.textContent).not.toMatch(
            /Viewer|Owner|Shared by|Owned by/,
        );
        toggle('Owned by me');
        fixture.detectChanges();
        expect(titles()).toEqual(['My document']);
        toggle('Shared with me');
        fixture.detectChanges();
        expect(titles()).toEqual(['Shared document']);
        host.querySelector<HTMLButtonElement>('.document-actions')!.click();
        await render();
        const actions = Array.from(document.body.querySelectorAll('[role="menuitem"]'), (el) =>
            el.textContent?.trim(),
        );
        expect(actions).toHaveLength(1);
        expect(actions[0]).toContain('Make a copy');
        host.querySelector<HTMLElement>('.document-open')!.click();
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/editor', 'shared']);
    });
    it('renders the appropriate shared empty state and persists list mode', async () => {
        refresh([owned], []);
        await render();
        toggle('Shared with me');
        fixture.detectChanges();
        expect(host.textContent).toContain(HOME_CONSTANTS.emptyStateShared);
        toggle('All');
        toggle('List view');
        fixture.detectChanges();
        expect(host.querySelector('.doc-list')).not.toBeNull();
        expect(localStorage.getItem(HOME_CONSTANTS.viewModeKey)).toBe('list');
    });
    it('searches title and owner within scope, distinguishes no matches and keeps source order immutable when sorting', async () => {
        refresh([owned], [shared]);
        await render();
        const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
        const sort = host.querySelector<HTMLSelectElement>('select')!;
        search.value = '  OTHER USER ';
        search.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(titles()).toEqual(['Shared document']);
        toggle('Owned by me');
        fixture.detectChanges();
        expect(titles()).toEqual([]);
        expect(host.textContent).toContain('No matching documents');
        expect(host.textContent).not.toContain(HOME_CONSTANTS.emptyStateAll);
        toggle('All');
        host.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!.click();
        sort.value = 'title';
        sort.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(titles()).toEqual(['My document', 'Shared document']);
        sort.value = 'created';
        sort.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(titles()).toEqual(['My document', 'Shared document']);
        sort.value = 'updated';
        sort.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(titles()).toEqual(['Shared document', 'My document']);
        expect(fixture.componentInstance.allDocuments().map((doc) => doc.id)).toEqual([
            'owned',
            'shared',
        ]);
        expect(host.querySelector('.result-count')?.textContent).toContain('2 of 2');
    });
    it('does not open a document from action menu keyboard events', async () => {
        refresh();
        await render();
        const menu = host.querySelector<HTMLButtonElement>('.document-actions')!;
        const open = host.querySelector<HTMLButtonElement>('.document-open')!;
        expect(menu.closest('.document-open')).toBeNull();
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(navigate).not.toHaveBeenCalled();
        open.click();
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/editor', 'shared']);
    });
    it('navigates only after successful blank creation and surfaces creation failure', async () => {
        refresh();
        await render();
        const first = fixture.componentInstance.onCreateBlank();
        const req = http.expectOne(url);
        expect(req.request.method).toBe('POST');
        req.flush({ data: { ...owned, id: 'new' } });
        await first;
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/editor', 'new']);
        const fail = fixture.componentInstance.onCreateBlank();
        http.expectOne(url).flush({}, { status: 503, statusText: 'Unavailable' });
        await fail;
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(snack).toHaveBeenCalledWith('Failed to create document', 'Close', expect.anything());
    });
    it('optimistic rename rolls back on server rejection', async () => {
        refresh();
        await render();
        fixture.componentInstance.onRename(owned);
        result.next('New title');
        fixture.detectChanges();
        expect(titles()).toContain('New title');
        const failed = http.expectOne(url + '/owned');
        expect(failed.request.method).toBe('PATCH');
        expect(failed.request.body).toEqual({ title: 'New title' });
        failed.flush({}, { status: 403, statusText: 'Forbidden' });
        await render();
        expect(titles()).toContain('My document');
        expect(titles()).not.toContain('New title');
    });
    it('never deletes on cancel, and removes the confirmed document only after server success', async () => {
        refresh();
        await render();
        fixture.componentInstance.onDelete('owned');
        result.next(false);
        result.complete();
        http.expectNone(url + '/owned');
        result = new Subject();
        open.mockReturnValue({ afterClosed: () => result.asObservable() });
        fixture.componentInstance.onDelete('owned');
        result.next(true);
        const req = http.expectOne(url + '/owned');
        expect(req.request.method).toBe('DELETE');
        expect(titles()).toContain('My document');
        req.flush({ data: null });
        await Promise.resolve();
        await Promise.resolve();
        refresh([], [shared]);
        await render();
        expect(titles()).toEqual(['Shared document']);
    });

    it('shows pending creation feedback, prevents duplicate requests and recovers after failure', async () => {
        refresh();
        await render();
        const creating = fixture.componentInstance.onCreateBlank();
        fixture.detectChanges();
        const trigger = host.querySelector<HTMLButtonElement>('.new-doc-btn')!;
        expect(trigger.disabled).toBe(true);
        expect(trigger.textContent).toContain('Creating…');
        await fixture.componentInstance.onCreateBlank();
        fixture.componentInstance.onCreateWithCover();
        expect(open).not.toHaveBeenCalled();
        http.expectOne(url).flush({}, { status: 503, statusText: 'Unavailable' });
        await creating;
        await render();
        expect(trigger.disabled).toBe(false);
        expect(snack).toHaveBeenCalledWith('Failed to create document', 'Close', expect.anything());
    });

    it('shows only the relevant card copying state and preserves the document after failure', async () => {
        refresh();
        await render();
        const copying = fixture.componentInstance.onCopy('owned');
        fixture.detectChanges();
        const mine = host.querySelector<HTMLButtonElement>(
            'button[aria-label="Actions for My document"]',
        )!;
        const other = host.querySelector<HTMLButtonElement>(
            'button[aria-label="Actions for Shared document"]',
        )!;
        expect(mine.disabled).toBe(true);
        expect(other.disabled).toBe(false);
        expect(mine.closest('article')?.textContent).toContain('Copying…');
        await fixture.componentInstance.onCopy('owned');
        fixture.componentInstance.onDelete('owned');
        expect(open).not.toHaveBeenCalled();
        http.expectOne(url + '/owned/copy').flush({}, { status: 503, statusText: 'Unavailable' });
        await copying;
        await render();
        expect(mine.disabled).toBe(false);
        expect(titles()).toContain('My document');
        expect(snack).toHaveBeenCalledWith('Failed to copy document', 'Close', expect.anything());
        http.expectNone(url);
    });

    it('prevents duplicate delete confirmation and retains the card on failed deletion', async () => {
        refresh();
        await render();
        fixture.componentInstance.onDelete('owned');
        fixture.componentInstance.onDelete('owned');
        expect(open).toHaveBeenCalledTimes(1);
        result.next(true);
        fixture.detectChanges();
        const mine = host.querySelector<HTMLButtonElement>(
            'button[aria-label="Actions for My document"]',
        )!;
        const doc = host.querySelector<HTMLButtonElement>('button[aria-label="Open My document"]')!;
        expect(mine.disabled).toBe(true);
        expect(doc.disabled).toBe(true);
        expect(mine.closest('article')?.textContent).toContain('Deleting…');
        http.expectOne(url + '/owned').flush({}, { status: 503, statusText: 'Unavailable' });
        await render();
        expect(mine.disabled).toBe(false);
        expect(doc.disabled).toBe(false);
        expect(titles()).toContain('My document');
        expect(snack).toHaveBeenCalledWith('Failed to delete document', 'Close', expect.anything());
        http.expectNone(url);
    });

    it('keeps the create menu guarded across a cover choice and restores it on cancellation', async () => {
        refresh();
        await render();
        fixture.componentInstance.onCreateWithCover();
        fixture.detectChanges();
        const trigger = host.querySelector<HTMLButtonElement>('.new-doc-btn')!;
        expect(trigger.disabled).toBe(true);
        fixture.componentInstance.onCreateWithCover();
        expect(open).toHaveBeenCalledOnce();
        result.next(undefined);
        await render();
        expect(trigger.disabled).toBe(false);
        http.expectNone(url);
    });
});
