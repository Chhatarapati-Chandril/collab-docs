import { HttpClient, HttpContext, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth, SKIP_AUTH_RETRY } from '../services/auth';
import { Notifier } from '../../shared/services/notifier';
import { authInterceptor } from './auth-interceptor';
import { loggingInterceptor } from './logging-interceptor';
import { environment } from '../../../environments/environment';

describe('HTTP interception at the transport boundary', () => {
    let http: HttpTestingController;
    let client: HttpClient;
    let auth: Auth;
    const showError = vi.fn();
    const refresh = `${environment.apiUrl}/auth/refresh`;
    const me = `${environment.apiUrl}/users/me`;
    beforeEach(async () => {
        showError.mockClear();
        TestBed.configureTestingModule({
            providers: [
                provideRouter([]),
                provideHttpClient(withInterceptors([authInterceptor, loggingInterceptor])),
                provideHttpClientTesting(),
                { provide: Notifier, useValue: { showError } },
            ],
        });
        auth = TestBed.inject(Auth);
        client = TestBed.inject(HttpClient);
        http = TestBed.inject(HttpTestingController);
        const login = auth.googleLogin('fixture');
        const req = http.expectOne(`${environment.apiUrl}/auth/google`);
        expect(req.request.withCredentials).toBe(true);
        expect(req.request.headers.has('Authorization')).toBe(false);
        req.flush({ data: { accessToken: 'old', user: { id: 'user' } } });
        await login;
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
    });
    it('retries a failed request exactly once preserving method, URL and body after profile restoration', () => {
        const result = vi.fn();
        const payload = { title: 'Renamed' };
        client.patch('/docs/test?revision=2', payload).subscribe(result);
        const first = http.expectOne('/docs/test?revision=2');
        expect(first.request.headers.get('Authorization')).toBe('Bearer old');
        first.flush({}, { status: 401, statusText: 'Unauthorized' });
        const rotate = http.expectOne(refresh);
        expect(rotate.request.withCredentials).toBe(true);
        expect(rotate.request.headers.has('Authorization')).toBe(false);
        rotate.flush({ data: { accessToken: 'new' } });
        const profile = http.expectOne(me);
        expect(profile.request.headers.get('Authorization')).toBe('Bearer new');
        expect(profile.request.context.get(SKIP_AUTH_RETRY)).toBe(true);
        http.expectNone('/docs/test?revision=2');
        profile.flush({ data: { id: 'user' } });
        const retry = http.expectOne('/docs/test?revision=2');
        expect(retry.request.method).toBe('PATCH');
        expect(retry.request.body).toEqual(payload);
        expect(retry.request.headers.get('Authorization')).toBe('Bearer new');
        retry.flush({ ok: true });
        expect(result).toHaveBeenCalledExactlyOnceWith({ ok: true });
        http.expectNone(refresh);
    });
    it('reuses already rotated credentials for a late original 401', () => {
        client.get('/a').subscribe();
        client.get('/b').subscribe();
        const a = http.expectOne('/a');
        const b = http.expectOne('/b');
        a.flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({ data: { id: 'user' } });
        http.expectOne('/a').flush({});
        b.flush({}, { status: 401, statusText: 'Unauthorized' });
        const retry = http.expectOne('/b');
        expect(retry.request.headers.get('Authorization')).toBe('Bearer new');
        retry.flush({});
        http.expectNone(refresh);
    });
    it('does not recurse on profile 401, explicit skip requests, or retry 401', () => {
        const errors = vi.fn();
        client
            .get('/skip', { context: new HttpContext().set(SKIP_AUTH_RETRY, true) })
            .subscribe({ error: errors });
        http.expectOne('/skip').flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectNone(refresh);
        client.get('/try').subscribe({ error: errors });
        http.expectOne('/try').flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({ data: { id: 'user' } });
        http.expectOne('/try').flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectNone(refresh);
        expect(errors).toHaveBeenCalledTimes(2);
    });
    it('clears session and redirects when profile lookup rejects rotated credentials without another refresh', () => {
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        const error = vi.fn();
        client.get('/private').subscribe({ error });
        http.expectOne('/private').flush({}, { status: 401, statusText: 'Unauthorized' });
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({}, { status: 401, statusText: 'Unauthorized' });
        expect(auth.isAuthenticated()).toBe(false);
        expect(navigate).toHaveBeenCalledWith(['/login']);
        expect(error).toHaveBeenCalledTimes(1);
        http.expectNone(refresh);
        http.expectNone('/private');
    });
    it('reports network/server failures without retrying or treating forbidden as session expiry', () => {
        const errors = vi.fn();
        client.get('/unavailable').subscribe({ error: errors });
        http.expectOne('/unavailable').flush({}, { status: 503, statusText: 'Unavailable' });
        client.get('/network').subscribe({ error: errors });
        http.expectOne('/network').error(new ProgressEvent('error'));
        client.get('/forbidden').subscribe({ error: errors });
        http.expectOne('/forbidden').flush({}, { status: 403, statusText: 'Forbidden' });
        expect(showError).toHaveBeenCalledTimes(2);
        expect(errors).toHaveBeenCalledTimes(3);
        expect(auth.accessToken).toBe('old');
        http.expectNone(refresh);
    });
});
