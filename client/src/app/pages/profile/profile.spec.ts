import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Profile } from './profile';
import { Auth } from '../../core/services/auth';
import { Notifier } from '../../shared/services/notifier';
import { environment } from '../../../environments/environment';

describe('Rendered profile editing', () => {
    let fixture: ComponentFixture<Profile>;
    let host: HTMLElement;
    let http: HttpTestingController;
    let auth: Auth;
    const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
    const me = `${environment.apiUrl}/users/me`;
    const user = {
        id: 'synthetic',
        email: 'user@example.test',
        displayName: 'Old Name',
        avatarUrl: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
    };
    const render = async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
        fixture.detectChanges();
    };
    const edit = (name: string) => {
        host.querySelector<HTMLElement>('.inline-edit-display')!.click();
        fixture.detectChanges();
        const input = host.querySelector<HTMLInputElement>('input')!;
        input.value = name;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();
        return input;
    };
    beforeEach(async () => {
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            imports: [Profile],
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: Notifier, useValue: notifier },
            ],
        });
        auth = TestBed.inject(Auth);
        http = TestBed.inject(HttpTestingController);
        const login = auth.googleLogin('synthetic fixture');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: 'fixture', user },
        });
        await login;
        fixture = TestBed.createComponent(Profile);
        host = fixture.nativeElement;
        fixture.detectChanges();
        await render();
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
    });
    it('validates input without mutating profile and cancels to original identity', async () => {
        expect(host.textContent).toContain('user@example.test');
        let input = edit('x');
        expect(fixture.componentInstance.nameControl.invalid).toBe(true);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await render();
        http.expectNone(me);
        expect(host.querySelector('.name-text')?.textContent).toBe('Old Name');
        input = edit('New Name');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await render();
        http.expectNone(me);
        expect(host.querySelector('.name-text')?.textContent).toBe('Old Name');
    });
    it('updates profile only after PATCH and profile refetch; reflects identity globally', async () => {
        const input = edit('New Name');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const update = http.expectOne(me);
        expect(update.request.method).toBe('PATCH');
        expect(update.request.body).toEqual({ displayName: 'New Name' });
        update.flush({ data: { ...user, displayName: 'New Name' } });
        await Promise.resolve();
        await Promise.resolve();
        const fetch = http.expectOne(me);
        expect(fetch.request.method).toBe('GET');
        fetch.flush({ data: { ...user, displayName: 'New Name' } });
        await render();
        expect(auth.user()?.displayName).toBe('New Name');
        expect(host.querySelector('.name-text')?.textContent).toBe('New Name');
        expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
    });
    it('keeps input actionable and old global identity when update fails', async () => {
        const input = edit('New Name');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        http.expectOne(me).flush(
            { error: { message: 'Name rejected' } },
            { status: 400, statusText: 'Bad Request' },
        );
        await render();
        expect(notifier.showError).toHaveBeenCalledWith('Name rejected');
        expect(notifier.showSuccess).not.toHaveBeenCalled();
        expect(auth.user()?.displayName).toBe('Old Name');
        expect(host.querySelector('input')).not.toBeNull();
        http.expectNone(me);
    });
});
