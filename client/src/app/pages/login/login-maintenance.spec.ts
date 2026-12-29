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
    it('does not request the Google SDK when development OAuth is unconfigured', async () => {
        const previous = environment.GOOGLE_CLIENT_ID;
        environment.GOOGLE_CLIENT_ID = '';
        try {
            active.set(false);
            const fixture = TestBed.createComponent(Login);
            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();
            const host = fixture.nativeElement as HTMLElement;
            expect(host.querySelector('[role="status"]')?.textContent).toContain(
                'Google sign-in is not configured for this development environment.',
            );
            expect(host.querySelector('#googleButtonContainer')).toBeNull();
            expect(load).not.toHaveBeenCalled();
            expect(initialize).not.toHaveBeenCalled();
            expect(showError).not.toHaveBeenCalled();
        } finally {
            environment.GOOGLE_CLIENT_ID = previous;
        }
    });
});
