import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ElementRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSelect } from '@angular/material/select';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharePanel, SharePanelData } from './share-panel';
import { Notifier } from '../services/notifier';
import { environment } from '../../../environments/environment';

describe('Rendered document sharing and role controls', () => {
    let fixture: ComponentFixture<SharePanel>;
    let http: HttpTestingController;
    let host: HTMLElement;
    let data: SharePanelData;
    let confirmation: Subject<boolean>;
    const notify = { showSuccess: vi.fn(), showError: vi.fn() };
    const base = `${environment.apiUrl}/share`;
    const permissionUser = {
        id: 'grant',
        permission: 'EDITOR' as const,
        user: { id: 'person', displayName: 'Synthetic Person', email: 'person@example.test' },
    };
    const render = async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
        fixture.detectChanges();
    };
    const start = async (owner = true) => {
        data.isOwner = owner;
        fixture = TestBed.createComponent(SharePanel);
        host = fixture.nativeElement;
        fixture.detectChanges();
        http.expectOne(base + '/doc/users').flush({ data: [permissionUser] });
        await render();
    };
    beforeEach(() => {
        data = {
            document: {
                id: 'doc',
                title: 'Synthetic doc',
                ownerId: 'me',
                isAnonymous: false,
                publicAccess: null,
                createdAt: '2026-01-01',
                updatedAt: '2026-01-01',
            },
        };
        confirmation = new Subject();
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            imports: [SharePanel],
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: MAT_DIALOG_DATA, useValue: data },
                { provide: MatDialogRef, useValue: { close: vi.fn(), addPanelClass: vi.fn() } },
                {
                    provide: MatDialog,
                    useValue: { open: () => ({ afterClosed: () => confirmation.asObservable() }) },
                },
                { provide: Notifier, useValue: notify },
            ],
        });
        TestBed.overrideComponent(SharePanel, {
            add: {
                providers: [
                    {
                        provide: MatDialog,
                        useValue: {
                            open: () => ({ afterClosed: () => confirmation.asObservable() }),
                        },
                    },
                ],
            },
        });
        http = TestBed.inject(HttpTestingController);
    });
    afterEach(() => {
        confirmation.complete();
        http.verify();
        TestBed.resetTestingModule();
    });
    it('exposes names for invitation, collaborator role, general access and removal controls', async () => {
        await start();
        expect(host.querySelector('input')?.getAttribute('placeholder')).toBe('Email address');
        expect(host.querySelector('.role-field mat-select')?.getAttribute('aria-label')).toBe(
            'Invite permission',
        );
        expect(host.querySelector('.user-role-field mat-select')?.getAttribute('aria-label')).toBe(
            'Permission for Synthetic Person',
        );
        expect(
            host.querySelector('.public-access-field mat-select')?.getAttribute('aria-label'),
        ).toBe('General access');
        expect(host.querySelector('.revoke-button')?.getAttribute('aria-label')).toBe(
            'Remove access for Synthetic Person',
        );
        const avatar = host.querySelector<HTMLElement>('.user-avatar')!;
        expect(avatar.style.backgroundColor).not.toBe('');
        expect(['rgb(0, 0, 0)', 'rgb(255, 255, 255)']).toContain(avatar.style.color);
    });
    it('hides mutation controls from non-owners and disables all role selections', async () => {
        await start(false);
        expect(host.querySelector('form.share-form')).toBeNull();
        expect(host.querySelector('.revoke-button')).toBeNull();
        expect(host.textContent).toContain('Synthetic Person');
        expect(
            Array.from(host.querySelectorAll('mat-select'), (el) =>
                el.getAttribute('aria-disabled'),
            ),
        ).toEqual(['true', 'true']);
        await fixture.componentInstance.changeUserPermission(permissionUser, 'VIEWER');
        await fixture.componentInstance.onPublicAccessChange('EDITOR');
        fixture.componentInstance.revokeUserAccess(permissionUser);
        http.expectNone(base + '/email');
        http.expectNone(base + '/doc/public-access');
        http.expectNone(base + '/doc/users/person');
    });
    it('blocks invalid email and displays failed invite without claiming success', async () => {
        await start();
        const button = host.querySelector<HTMLButtonElement>('.share-button')!;
        expect(button.disabled).toBe(true);
        await fixture.componentInstance.onShareSubmit();
        http.expectNone(base + '/email');
        // Set valid input via reactive control; cancel debounce by destroying fixture at test end.
        fixture.componentInstance.shareForm.controls.email.setValue('person@example.test');
        fixture.detectChanges();
        expect(button.disabled).toBe(false);
        button.click();
        fixture.detectChanges();
        const req = http.expectOne(base + '/email');
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({
            docId: 'doc',
            email: 'person@example.test',
            permission: 'EDITOR',
        });
        expect(button.disabled).toBe(true);
        expect(fixture.componentInstance.shareForm.disabled).toBe(true);
        req.flush(
            { error: { message: 'No permission' } },
            { status: 403, statusText: 'Forbidden' },
        );
        await render();
        expect(host.querySelector('.error-text')?.textContent).toContain('No permission');
        expect(notify.showSuccess).not.toHaveBeenCalled();
        expect(button.disabled).toBe(false);
        expect(fixture.componentInstance.shareForm.enabled).toBe(true);
    });
    it('sends correct invite role and clears input only on success', async () => {
        await start();
        fixture.componentInstance.shareForm.setValue({
            email: 'person@example.test',
            permission: 'VIEWER',
        });
        const submit = fixture.componentInstance.onShareSubmit();
        const req = http.expectOne(base + '/email');
        expect(req.request.body).toEqual({
            docId: 'doc',
            email: 'person@example.test',
            permission: 'VIEWER',
        });
        req.flush({ data: null });
        await Promise.resolve();
        await Promise.resolve();
        http.expectOne(base + '/doc/users').flush({
            data: [{ ...permissionUser, permission: 'VIEWER' }],
        });
        await submit;
        expect(fixture.componentInstance.shareForm.controls.email.value).toBe('');
        expect(fixture.componentInstance.documentUsers()[0].permission).toBe('VIEWER');
        expect(notify.showSuccess).toHaveBeenCalledTimes(1);
    });
    it('keeps existing permission after failed update and renders new permission only upon successful change', async () => {
        await start();
        let change = fixture.componentInstance.changeUserPermission(permissionUser, 'VIEWER');
        const mutation = http.expectOne(base + '/email');
        fixture.detectChanges();
        expect(host.querySelector('.revoke-button')?.hasAttribute('disabled')).toBe(true);
        await fixture.componentInstance.changeUserPermission(permissionUser, 'VIEWER');
        http.expectNone(base + '/email');
        mutation.flush({}, { status: 403, statusText: 'Forbidden' });
        await change;
        expect(fixture.componentInstance.documentUsers()[0].permission).toBe('EDITOR');
        expect(notify.showError).toHaveBeenCalledTimes(1);
        change = fixture.componentInstance.changeUserPermission(permissionUser, 'VIEWER');
        http.expectOne(base + '/email').flush({ data: null });
        await change;
        fixture.detectChanges();
        expect(host.querySelector('.user-role-field')?.textContent).toContain('Viewer');
    });
    it('keeps link access unchanged on failed mutation and sends null for explicit restriction', async () => {
        await start();
        let change = fixture.componentInstance.onPublicAccessChange('VIEWER');
        const failure = http.expectOne(base + '/doc/public-access');
        expect(failure.request.body).toEqual({ publicAccess: 'VIEWER' });
        failure.flush({}, { status: 503, statusText: 'Unavailable' });
        await change;
        fixture.detectChanges();
        expect(host.querySelector('.access-error,.error-text')?.textContent).toContain(
            'Failed to update general access',
        );
        expect(data.document.publicAccess).toBeNull();
        change = fixture.componentInstance.onPublicAccessChange('VIEWER');
        http.expectOne(base + '/doc/public-access').flush({
            data: { ...data.document, publicAccess: 'VIEWER' },
        });
        await change;
        fixture.detectChanges();
        expect(data.document.publicAccess).toBe('VIEWER');
        expect(host.querySelector('.access-description')?.textContent).toContain(
            'Anyone on the internet',
        );
        expect(host.querySelector('.public-access-field')?.textContent).toContain('Viewer');
        change = fixture.componentInstance.onPublicAccessChange('RESTRICTED');
        const restricted = http.expectOne(base + '/doc/public-access');
        expect(restricted.request.body).toEqual({ publicAccess: null });
        restricted.flush({ data: { ...data.document, publicAccess: null } });
        await change;
        fixture.detectChanges();
        expect(host.querySelector('.access-description')?.textContent).toContain(
            'Only people with access',
        );
    });
    it('keeps rejected mutations locked until their select panel has detached', async () => {
        await start();
        const panel = document.createElement('div');
        document.body.appendChild(panel);
        const source = {
            panelOpen: true,
            panel: new ElementRef(panel),
            writeValue: vi.fn(),
        } as unknown as MatSelect;
        try {
            const roleChange = fixture.componentInstance.changeUserPermission(
                permissionUser,
                'VIEWER',
                source,
            );
            http.expectOne(base + '/email').flush({}, { status: 503, statusText: 'Unavailable' });
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            fixture.detectChanges();
            expect(notify.showError).toHaveBeenCalledTimes(1);
            expect(fixture.componentInstance.documentUsers()[0].permission).toBe('EDITOR');
            expect(
                host.querySelector('.user-role-field mat-select')?.getAttribute('aria-disabled'),
            ).toBe('true');
            // An acknowledged rollback is not yet safe to interact with: the old
            // overlay still occupies the document and may intercept the next click.
            await fixture.componentInstance.changeUserPermission(permissionUser, 'VIEWER', source);
            http.expectNone(base + '/email');
            panel.remove();
            await roleChange;
            fixture.detectChanges();
            expect(
                host.querySelector('.user-role-field mat-select')?.getAttribute('aria-disabled'),
            ).toBe('false');

            document.body.appendChild(panel);
            const accessChange = fixture.componentInstance.onPublicAccessChange('VIEWER', source);
            http.expectOne(base + '/doc/public-access').flush(
                {},
                { status: 503, statusText: 'Unavailable' },
            );
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            fixture.detectChanges();
            expect(
                host
                    .querySelector('.public-access-field mat-select')
                    ?.getAttribute('aria-disabled'),
            ).toBe('true');
            expect(data.document.publicAccess).toBeNull();
            await fixture.componentInstance.onPublicAccessChange('EDITOR', source);
            http.expectNone(base + '/doc/public-access');
            panel.remove();
            await accessChange;
            fixture.detectChanges();
            expect(
                host
                    .querySelector('.public-access-field mat-select')
                    ?.getAttribute('aria-disabled'),
            ).toBe('false');
        } finally {
            panel.remove();
        }
    });
    it('revokes only after confirmation and server success', async () => {
        await start();
        host.querySelector<HTMLButtonElement>('.revoke-button')!.click();
        confirmation.next(false);
        confirmation.complete();
        fixture.detectChanges();
        http.expectNone(base + '/doc/users/person');
        confirmation = new Subject();
        host.querySelector<HTMLButtonElement>('.revoke-button')!.click();
        confirmation.next(true);
        const req = http.expectOne(base + '/doc/users/person');
        expect(req.request.method).toBe('DELETE');
        expect(host.textContent).toContain('Synthetic Person');
        req.flush({ data: null });
        await render();
        expect(host.textContent).not.toContain('Synthetic Person');
        expect(host.textContent).toContain('No one else has access yet.');
    });
});
