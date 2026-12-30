import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleIdentity } from '../../core/services/google-identity';
import { Maintenance } from '../../core/services/maintenance';
import { Notifier } from '../../shared/services/notifier';
import { environment } from '../../../environments/environment';
import { Login } from './login';
import { ThemeService } from '../../core/services/theme';
import { Auth } from '../../core/services/auth';
import { Router } from '@angular/router';

describe('Normal login SDK after maintenance', () => {
    const active = signal(true);
    const load = vi.fn();
    const initialize = vi.fn();
    const renderButton = vi.fn((host: HTMLElement) => {
        host.textContent = 'Fixture Google sign-in';
    });
    const showError = vi.fn();
    beforeEach(() => {
        active.set(true);
        vi.clearAllMocks();
        load.mockResolvedValue(undefined);
        vi.stubGlobal('google', { accounts: { id: { initialize, renderButton } } });
        TestBed.configureTestingModule({
            imports: [Login],
            providers: [
                provideRouter([]),
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: Maintenance, useValue: { active } },
                { provide: GoogleIdentity, useValue: { load } },
                { provide: Notifier, useValue: { showError } },
            ],
        });
    });
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.unstubAllGlobals();
    });
    it('does not initialize while fenced and renders Google sign-in once after recovery', async () => {
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        expect(load).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
        active.set(false);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(load).toHaveBeenCalledTimes(1);
        expect(initialize).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ client_id: environment.GOOGLE_CLIENT_ID }),
        );
        expect(
            (fixture.nativeElement as HTMLElement).querySelector('#googleButtonContainer')
                ?.textContent,
        ).toContain('Fixture Google sign-in');
        active.set(true);
        fixture.detectChanges();
        active.set(false);
        fixture.detectChanges();
        expect(initialize).toHaveBeenCalledTimes(1);
    });
    it('renders a retry button when SDK load fails and renders sign-in after successful retry', async () => {
        active.set(false);
        load.mockRejectedValueOnce(new Error('network'));
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(showError).toHaveBeenCalledTimes(1);
        expect(host.querySelector('.google-retry')).not.toBeNull();
        host.querySelector<HTMLButtonElement>('.google-retry')!.click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(initialize).toHaveBeenCalledTimes(1);
        expect(host.querySelector('#googleButtonContainer')?.textContent).toContain(
            'Fixture Google sign-in',
        );
        expect(host.querySelector('.google-retry')).toBeNull();
    });
    it('rerenders only when effective theme changes without reinitializing Google', async () => {
        active.set(false);
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        await fixture.whenStable();
        const theme = TestBed.inject(ThemeService);
        theme.setTheme('light');
        fixture.detectChanges();
        expect(renderButton).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: 'outline' }),
        );
        const count = renderButton.mock.calls.length;
        theme.setTheme('dark');
        fixture.detectChanges();
        expect(renderButton).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: 'filled_black' }),
        );
        expect(renderButton.mock.calls.length).toBe(count + 1);
        expect(initialize).toHaveBeenCalledTimes(1);
        theme.setTheme('system');
        fixture.detectChanges();
    });

    it('reports loading and failed login, and ignores duplicate credentials while pending', async () => {
        active.set(false);
        let resolveSdk!: () => void;
        load.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                resolveSdk = resolve;
            }),
        );
        const auth = TestBed.inject(Auth);
        let rejectAuth!: (error: Error) => void;
        const login = vi.spyOn(auth, 'googleLogin').mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectAuth = reject;
            }),
        );
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('[role=status]')?.textContent).toContain(
            'Preparing Google sign-in',
        );
        resolveSdk();
        await fixture.whenStable();
        fixture.detectChanges();
        const callback = initialize.mock.calls[0][0].callback;
        callback({ credential: 'fixture' });
        callback({ credential: 'fixture' });
        fixture.detectChanges();
        expect(login).toHaveBeenCalledTimes(1);
        expect(host.querySelector('[role=status]')?.textContent).toContain('Signing you in');
        rejectAuth(new Error('fixture auth failure'));
        await vi.waitFor(() => expect(showError).toHaveBeenCalledTimes(1));
        fixture.detectChanges();
        expect(navigate).not.toHaveBeenCalled();
        expect(fixture.componentInstance.signingIn()).toBe(false);
    });
    it('restores only lost appearance focus after rendering and leaves deliberate navigation alone', async () => {
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        await fixture.whenStable();
        const component = fixture.componentInstance;
        const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
            '.appearance',
        )!;
        const trigger = { menuOpen: false } as import('@angular/material/menu').MatMenuTrigger;
        const focus = vi.spyOn(button, 'focus');
        const other = document.createElement('button');
        document.body.append(other);
        try {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            component.restoreAppearanceFocus('keydown', button, trigger);
            fixture.detectChanges();
            await fixture.whenStable();
            expect(focus).toHaveBeenCalledWith({ preventScroll: true });
            focus.mockClear();
            other.focus();
            component.restoreAppearanceFocus('keydown', button, trigger);
            fixture.detectChanges();
            await fixture.whenStable();
            expect(focus).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(other);
            other.blur();
            component.restoreAppearanceFocus('tab', button, trigger);
            component.restoreAppearanceFocus('keydown', button, {
                menuOpen: true,
            } as import('@angular/material/menu').MatMenuTrigger);
            fixture.detectChanges();
            await fixture.whenStable();
            expect(focus).not.toHaveBeenCalled();
            const menu = document.createElement('div');
            menu.classList.add('login-appearance-menu');
            menu.append(other);
            document.body.append(menu);
            try {
                other.focus();
                component.restoreAppearanceFocus('click', button, trigger);
                component.restoreAppearanceFocus(
                    'keydown',
                    document.createElement('button'),
                    trigger,
                );
                fixture.detectChanges();
                await fixture.whenStable();
                expect(focus).toHaveBeenCalledWith({ preventScroll: true });
            } finally {
                menu.remove();
            }
        } finally {
            other.remove();
        }
    });
});
