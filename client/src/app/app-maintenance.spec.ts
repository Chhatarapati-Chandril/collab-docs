import {
    HttpErrorResponse,
    HttpHeaders,
    provideHttpClient,
    withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, OnDestroy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { initializeApplication } from './app.config';
import { AppBootstrap } from './core/services/app-bootstrap';
import { Auth } from './core/services/auth';
import { SignOutTransition } from './shared/services/sign-out-transition';
import { Notifier } from './shared/services/notifier';
import { Maintenance, MAINTENANCE_HEADER, MAINTENANCE_POLL_MS } from './core/services/maintenance';
import { maintenanceInterceptor } from './core/interceptors/maintenance-interceptor';
import { environment } from '../environments/environment';

let destroyed = 0;
let allowLogin: Promise<boolean> | null = null;
@Component({
    standalone: true,
    template: '<p id="login-fixture">Sign in fixture</p>',
})
class LoginFixture {}
@Component({
    standalone: true,
    template: '<p id="retained-editor">Retained editor fixture</p>',
})
class RetainedEditor implements OnDestroy {
    ngOnDestroy() {
        destroyed++;
    }
}

describe('App maintenance startup and route preservation', () => {
    let http: HttpTestingController;
    let maintenance: Maintenance;
    const live = environment.apiUrl + '/health/live';
    const refresh = environment.apiUrl + '/auth/refresh';
    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
        destroyed = 0;
        allowLogin = null;
        TestBed.configureTestingModule({
            imports: [App],
            providers: [
                provideRouter([
                    { path: 'editor/fixture', component: RetainedEditor },
                    {
                        path: 'login',
                        component: LoginFixture,
                        canActivate: [() => allowLogin ?? true],
                    },
                ]),
                { provide: Notifier, useValue: { showError: vi.fn() } },
                provideHttpClient(withInterceptors([maintenanceInterceptor])),
                provideHttpClientTesting(),
            ],
        });
        http = TestBed.inject(HttpTestingController);
        maintenance = TestBed.inject(Maintenance);
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });
    it('starts with maintenance probe, holds auth and bootstrap while fenced, restores session after explicit false', async () => {
        const bootstrap = TestBed.inject(AppBootstrap);
        TestBed.runInInjectionContext(initializeApplication);
        http.expectOne(live).flush({}, { headers: { [MAINTENANCE_HEADER]: 'true' } });
        await vi.advanceTimersByTimeAsync(0);
        expect(maintenance.active()).toBe(true);
        http.expectNone(refresh);
        expect(bootstrap.isReady()).toBe(false);
        await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
        http.expectOne(live).flush({}, { headers: { [MAINTENANCE_HEADER]: 'false' } });
        await vi.advanceTimersByTimeAsync(0);
        http.expectOne(refresh).flush({ data: { accessToken: 'synthetic' } });
        http.expectOne(environment.apiUrl + '/users/me').flush({ data: { id: 'fixture' } });
        await vi.advanceTimersByTimeAsync(1);
        expect(bootstrap.isReady()).toBe(true);
        expect(TestBed.inject(Auth).accessToken).toBe('synthetic');
    });
    it('lets ordinary unavailable initial probe follow normal bootstrap rather than showing maintenance', async () => {
        const bootstrap = TestBed.inject(AppBootstrap);
        TestBed.runInInjectionContext(initializeApplication);
        http.expectOne(live).error(new ProgressEvent('error'));
        await vi.advanceTimersByTimeAsync(0);
        http.expectOne(refresh).flush({}, { status: 401, statusText: 'No session' });
        await vi.advanceTimersByTimeAsync(600);
        expect(bootstrap.isReady()).toBe(true);
        expect(maintenance.active()).toBe(false);
    });
    it('checks an opaque refresh failure before routing when the backend fences between initial probe and auth', async () => {
        const bootstrap = TestBed.inject(AppBootstrap);
        TestBed.runInInjectionContext(initializeApplication);
        http.expectOne(live).flush({}, { headers: { [MAINTENANCE_HEADER]: 'false' } });
        await vi.advanceTimersByTimeAsync(0);
        http.expectOne(refresh).error(new ProgressEvent('error'));
        await vi.advanceTimersByTimeAsync(0);
        http.expectOne(live).flush({}, { headers: { [MAINTENANCE_HEADER]: 'true' } });
        await vi.advanceTimersByTimeAsync(0);
        expect(maintenance.active()).toBe(true);
        expect(bootstrap.isReady()).toBe(false);
        http.expectNone(refresh);
        await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
        http.expectOne(live).flush({}, { headers: { [MAINTENANCE_HEADER]: 'false' } });
        await vi.advanceTimersByTimeAsync(0);
        http.expectOne(refresh).flush({}, { status: 401, statusText: 'No session' });
        await vi.advanceTimersByTimeAsync(1);
        expect(bootstrap.isReady()).toBe(true);
        expect(maintenance.active()).toBe(false);
    });
    it('keeps the routed editor mounted/inert under maintenance and restores the same element and URL', async () => {
        vi.useRealTimers();
        const fixture = TestBed.createComponent(App);
        fixture.detectChanges();
        await TestBed.inject(Router).navigateByUrl('/editor/fixture');
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const editor = host.querySelector('#retained-editor');
        expect(editor).not.toBeNull();
        maintenance.observeError(
            new HttpErrorResponse({
                status: 503,
                headers: new HttpHeaders({ [MAINTENANCE_HEADER]: 'true' }),
            }),
        );
        fixture.detectChanges();
        expect(host.querySelector('dialog[open]')).not.toBeNull();
        expect(host.querySelector('.app-content')?.hasAttribute('inert')).toBe(true);
        expect(host.querySelector('#retained-editor')).toBe(editor);
        expect(destroyed).toBe(0);
        const check = maintenance.retry();
        http.expectOne(live).flush({}, { headers: { [MAINTENANCE_HEADER]: 'false' } });
        await check;
        fixture.detectChanges();
        expect(host.querySelector('dialog')).toBeNull();
        expect(host.querySelector('.app-content')?.hasAttribute('inert')).toBe(false);
        expect(host.querySelector('#retained-editor')).toBe(editor);
        expect(TestBed.inject(Router).url).toBe('/editor/fixture');
        expect(destroyed).toBe(0);
        fixture.destroy();
    });

    it('keeps the shared sign-out cover outside the inert route until navigation settles', async () => {
        vi.useRealTimers();
        const fixture = TestBed.createComponent(App);
        const router = TestBed.inject(Router);
        fixture.detectChanges();
        await router.navigateByUrl('/editor/fixture');
        let finishRequest!: () => void;
        vi.spyOn(TestBed.inject(Auth), 'logout').mockReturnValue(
            new Promise<void>((resolve) => {
                finishRequest = resolve;
            }),
        );
        let finishRoute!: (allowed: boolean) => void;
        allowLogin = new Promise<boolean>((resolve) => {
            finishRoute = resolve;
        });
        const action = TestBed.inject(SignOutTransition).run();
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const cover = host.querySelector('.progress-cover');
        expect(cover?.textContent).toContain('Signing you out');
        expect(host.querySelector('.app-content')?.hasAttribute('inert')).toBe(true);
        expect(host.querySelector('.app-content')?.contains(cover)).toBe(false);
        expect(cover?.querySelector('[role="status"]')?.getAttribute('aria-live')).toBe('polite');
        finishRequest();
        await vi.waitFor(() => expect(router.currentNavigation()).not.toBeNull());
        fixture.detectChanges();
        expect(host.querySelector('.progress-cover')).toBe(cover);
        expect(host.querySelector('.app-content')?.hasAttribute('inert')).toBe(true);
        finishRoute(true);
        await action;
        fixture.detectChanges();
        expect(router.url).toBe('/login');
        expect(host.querySelector('#login-fixture')).not.toBeNull();
        expect(host.querySelector('.progress-cover')).toBeNull();
        expect(host.querySelector('.app-content')?.hasAttribute('inert')).toBe(false);
        fixture.destroy();
    });
});
