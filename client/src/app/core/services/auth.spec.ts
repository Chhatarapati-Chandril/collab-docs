import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { authInterceptor } from '../interceptors/auth-interceptor';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Auth } from './auth';
import { environment } from '../../../environments/environment';

describe('Auth refresh lifecycle', () => {
    let auth: Auth;
    let http: HttpTestingController;
    const refresh = `${environment.apiUrl}/auth/refresh`;
    const me = `${environment.apiUrl}/users/me`;
    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [
                provideRouter([]),
                provideHttpClient(withInterceptors([authInterceptor])),
                provideHttpClientTesting(),
            ],
        });
        auth = TestBed.inject(Auth);
        http = TestBed.inject(HttpTestingController);
    });
    afterEach(() => {
        try {
            http.verify();
        } finally {
            TestBed.resetTestingModule();
        }
    });

    it('settles every waiter on failure and allows a new attempt', () => {
        const errors = [vi.fn(), vi.fn()];
        const first = auth.refreshAccessToken$().subscribe({ error: errors[0] });
        const second = auth.refreshAccessToken$().subscribe({ error: errors[1] });
        http.expectOne(refresh).flush({}, { status: 401, statusText: 'Unauthorized' });
        expect(errors.every((fn) => fn.mock.calls.length === 1)).toBe(true);
        expect(first.closed && second.closed).toBe(true);
        const next = vi.fn();
        auth.refreshAccessToken$().subscribe(next);
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({ data: { id: 'user' } });
        expect(next).toHaveBeenCalledWith('new');
    });

    it('holds a single refresh through profile lookup even if the leader unsubscribes', () => {
        const first = auth.refreshAccessToken$().subscribe();
        const next = vi.fn();
        auth.refreshAccessToken$().subscribe(next);
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        first.unsubscribe();
        auth.refreshAccessToken$().subscribe(next);
        http.expectNone(refresh);
        http.expectOne(me).flush({ data: { id: 'user' } });
        expect(next).toHaveBeenCalledTimes(2);
    });

    it('cannot restore a cleared session from a late response', () => {
        const error = vi.fn();
        auth.refreshAccessToken$().subscribe({ error });
        const req = http.expectOne(refresh);
        auth.clearSession();
        req.flush({ data: { accessToken: 'stale' } });
        expect(auth.accessToken).toBeNull();
        expect(auth.user()).toBeNull();
        expect(error).toHaveBeenCalled();
        http.expectNone(me);
    });
    it('fans out a failed refresh to multiple original 401 requests', () => {
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        const client = TestBed.inject(HttpClient);
        const errors = [vi.fn(), vi.fn()];
        client.get('/first').subscribe({ error: errors[0] });
        client.get('/second').subscribe({ error: errors[1] });
        http.expectOne('/first').flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectOne('/second').flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectOne(refresh).flush({}, { status: 401, statusText: 'Unauthorized' });
        expect(errors.every((fn) => fn.mock.calls.length === 1)).toBe(true);
        expect(navigate).toHaveBeenCalledWith(['/login']);
    });

    it('logout waits for pending cookie rotation and cannot restore session', async () => {
        const err = vi.fn();
        auth.refreshAccessToken$().subscribe({ error: err });
        const pending = http.expectOne(refresh);
        const logout = auth.logout();
        http.expectNone(`${environment.apiUrl}/auth/logout`);
        pending.flush({ data: { accessToken: 'late' } });
        await Promise.resolve();
        await Promise.resolve();
        http.expectOne(`${environment.apiUrl}/auth/logout`).flush({});
        await logout;
        expect(err).toHaveBeenCalled();
        expect(auth.accessToken).toBeNull();
    });
    it('temporary refresh failure preserves the previous session for collaboration recovery', async () => {
        const login = auth.googleLogin('synthetic');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: 'previous', user: { id: 'user' } },
        });
        await login;
        const error = vi.fn();
        auth.refreshAccessToken$().subscribe({ error });
        http.expectOne(refresh).flush({}, { status: 503, statusText: 'Temporarily unavailable' });
        expect(error).toHaveBeenCalled();
        expect(auth.accessToken).toBe('previous');
        expect(auth.user()?.id).toBe('user');
        const recovered = vi.fn();
        auth.refreshAccessToken$().subscribe(recovered);
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({ data: { id: 'user' } });
        expect(recovered).toHaveBeenCalledWith('new');
    });
});
