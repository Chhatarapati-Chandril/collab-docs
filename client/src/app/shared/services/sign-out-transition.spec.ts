import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/services/auth';
import { Notifier } from './notifier';
import { SignOutTransition, SIGN_OUT_SLOW_MS } from './sign-out-transition';

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((ok, fail) => {
        resolve = ok;
        reject = fail;
    });
    return { promise, resolve, reject };
}

describe('Sign-out transition', () => {
    const isAuthenticated = signal(true);
    const logout = vi.fn<() => Promise<void>>();
    const navigate = vi.fn<() => Promise<boolean>>();
    const showError = vi.fn();
    const router = { navigate, url: '/home' };
    let service: SignOutTransition;
    beforeEach(() => {
        vi.useFakeTimers();
        isAuthenticated.set(true);
        logout.mockReset();
        navigate.mockReset();
        showError.mockClear();
        router.url = '/home';
        TestBed.configureTestingModule({
            providers: [
                { provide: Auth, useValue: { isAuthenticated, logout } },
                { provide: Router, useValue: router },
                { provide: Notifier, useValue: { showError } },
            ],
        });
        service = TestBed.inject(SignOutTransition);
    });
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.useRealTimers();
    });

    it('stays pending until the actual request and route settle; duplicate starts do nothing', async () => {
        const request = deferred<void>();
        const route = deferred<boolean>();
        logout.mockReturnValue(request.promise);
        navigate.mockReturnValue(route.promise);
        const pending = service.run();
        expect(service.pending()).toBe(true);
        await service.run();
        expect(logout).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(SIGN_OUT_SLOW_MS);
        expect(service.slow()).toBe(true);
        expect(navigate).not.toHaveBeenCalled();
        request.resolve();
        await Promise.resolve();
        expect(navigate).toHaveBeenCalledWith(['/login']);
        expect(service.pending()).toBe(true);
        route.resolve(true);
        await pending;
        expect(service.pending()).toBe(false);
        expect(service.slow()).toBe(false);
        expect(showError).not.toHaveBeenCalled();
    });
    it('reports a server failure after the local session has ended without claiming confirmation', async () => {
        logout.mockImplementation(async () => {
            isAuthenticated.set(false);
            throw new Error('fixture request failed');
        });
        navigate.mockResolvedValue(true);
        await service.run();
        expect(navigate).toHaveBeenCalledWith(['/login']);
        expect(service.pending()).toBe(false);
        expect(showError).toHaveBeenCalledWith(
            'Your local session ended, but server sign-out could not be confirmed.',
        );
    });
    it('releases pending state after a failure before local clearing and permits an ordinary retry', async () => {
        logout
            .mockRejectedValueOnce(new Error('fixture request failed'))
            .mockResolvedValueOnce(undefined);
        navigate.mockResolvedValue(true);
        await service.run();
        expect(navigate).not.toHaveBeenCalled();
        expect(service.pending()).toBe(false);
        expect(showError).toHaveBeenCalledWith(
            'Sign-out could not be confirmed. Please try again.',
        );
        await service.run();
        expect(logout).toHaveBeenCalledTimes(2);
        expect(navigate).toHaveBeenCalledOnce();
        expect(service.pending()).toBe(false);
    });
    it('reports a failed route after successful sign-out, and accepts the already-open login route', async () => {
        logout.mockResolvedValue(undefined);
        navigate
            .mockRejectedValueOnce(new Error('fixture route failure'))
            .mockResolvedValueOnce(false);
        await service.run();
        expect(service.pending()).toBe(false);
        expect(showError).toHaveBeenCalledWith(
            'You are signed out, but the sign-in page could not open. Please try again.',
        );
        showError.mockClear();
        router.url = '/login#top';
        await service.run();
        expect(showError).not.toHaveBeenCalled();
    });
});
