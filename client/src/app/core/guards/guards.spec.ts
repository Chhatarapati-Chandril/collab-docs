import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
    ActivatedRouteSnapshot,
    Router,
    RouterStateSnapshot,
    provideRouter,
} from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '../services/auth';
import { AppBootstrap } from '../services/app-bootstrap';
import { authGuard } from './auth-guard';
import { noAuthGuard } from './no-auth-guard';
import { environment } from '../../../environments/environment';

describe('Route access after bootstrap', () => {
    let bootstrap: AppBootstrap;
    let auth: Auth;
    let http: HttpTestingController;
    let navigate: ReturnType<typeof vi.spyOn>;
    const invoke = (guard: typeof authGuard) =>
        TestBed.runInInjectionContext(() =>
            guard(new ActivatedRouteSnapshot(), {} as RouterStateSnapshot),
        );
    beforeEach(() => {
        TestBed.configureTestingModule({
            providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
        });
        bootstrap = TestBed.inject(AppBootstrap);
        auth = TestBed.inject(Auth);
        http = TestBed.inject(HttpTestingController);
        navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
    });
    it('waits for bootstrap before redirecting anonymous visitors to login', async () => {
        const result = invoke(authGuard);
        const complete = vi.fn();
        void Promise.resolve(result).then(complete);
        await Promise.resolve();
        expect(complete).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        bootstrap.setReady();
        expect(await result).toBe(false);
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/login']);
    });
    it('allows a restored authenticated session and redirects away from login', async () => {
        const protectedResult = invoke(authGuard);
        const publicResult = invoke(noAuthGuard);
        const login = auth.googleLogin('synthetic fixture');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: 'fixture', user: { id: 'user' } },
        });
        await login;
        bootstrap.setReady();
        expect(await protectedResult).toBe(true);
        expect(await publicResult).toBe(false);
        expect(navigate).toHaveBeenCalledExactlyOnceWith(['/home']);
    });
    it('lets a visitor enter login after bootstrap without redirecting', async () => {
        bootstrap.setReady();
        expect(await invoke(noAuthGuard)).toBe(true);
        expect(navigate).not.toHaveBeenCalled();
    });
});
