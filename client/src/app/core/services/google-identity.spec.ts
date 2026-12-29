import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleIdentity } from './google-identity';
import { Maintenance } from './maintenance';

describe('Deferred Google identity SDK', () => {
    let loader: GoogleIdentity;
    const active = signal(false);
    const script = () =>
        document.head.querySelector<HTMLScriptElement>(
            'script[src="https://accounts.google.com/gsi/client"]',
        );
    beforeEach(() => {
        active.set(false);
        vi.stubGlobal('google', undefined);
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: Maintenance, useValue: { active } },
            ],
        });
        loader = TestBed.inject(GoogleIdentity);
    });
    afterEach(() => {
        script()?.remove();
        vi.unstubAllGlobals();
        TestBed.resetTestingModule();
    });
    it('does not create a script while maintenance is confirmed', async () => {
        active.set(true);
        await expect(loader.load()).rejects.toThrow('Maintenance active');
        expect(script()).toBeNull();
    });
    it('single-flights the normal SDK request and uses loaded identity without duplicate script', async () => {
        const first = loader.load();
        expect(loader.load()).toBe(first);
        const tag = script()!;
        vi.stubGlobal('google', { accounts: { id: {} } });
        tag.dispatchEvent(new Event('load'));
        await first;
        await loader.load();
        expect(
            document.head.querySelectorAll('script[src="https://accounts.google.com/gsi/client"]'),
        ).toHaveLength(1);
    });
    it('removes failed script and permits a fresh retry', async () => {
        const first = loader.load();
        const failed = script()!;
        failed.dispatchEvent(new Event('error'));
        await expect(first).rejects.toThrow('unavailable');
        expect(script()).toBeNull();
        const retry = loader.load();
        expect(script()).not.toBe(failed);
        vi.stubGlobal('google', { accounts: { id: {} } });
        script()!.dispatchEvent(new Event('load'));
        await retry;
    });
});
