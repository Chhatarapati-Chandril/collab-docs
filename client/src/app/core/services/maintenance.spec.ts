import {
    HttpClient,
    HttpErrorResponse,
    HttpHeaders,
    provideHttpClient,
    withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    Maintenance,
    MAINTENANCE_HEADER,
    MAINTENANCE_POLL_MS,
    NORMAL_POLL_MS,
} from './maintenance';
import { maintenanceInterceptor } from '../interceptors/maintenance-interceptor';
import { environment } from '../../../environments/environment';

describe('Explicit maintenance state and process-only polling', () => {
    let maintenance: Maintenance;
    let http: HttpTestingController;
    let client: HttpClient;
    let hidden: boolean;
    const live = environment.apiUrl + '/health/live';
    const docs = environment.apiUrl + '/docs';
    const refresh = environment.apiUrl + '/auth/refresh';
    const flag = (value: boolean) => ({ headers: { [MAINTENANCE_HEADER]: String(value) } });
    const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
    };
    const fenced = () =>
        new HttpErrorResponse({
            status: 503,
            headers: new HttpHeaders({ [MAINTENANCE_HEADER]: 'true' }),
        });
    beforeEach(() => {
        vi.useFakeTimers();
        hidden = false;
        vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withInterceptors([maintenanceInterceptor])),
                provideHttpClientTesting(),
            ],
        });
        maintenance = TestBed.inject(Maintenance);
        http = TestBed.inject(HttpTestingController);
        client = TestBed.inject(HttpClient);
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });
    it('enters verified maintenance without credentials; recovery waits for explicit false', async () => {
        const initial = maintenance.start();
        const req = http.expectOne(live);
        expect(req.request.method).toBe('GET');
        expect(req.request.withCredentials).toBe(false);
        expect(req.request.credentials).toBe('omit');
        expect(req.request.headers.has('Authorization')).toBe(false);
        req.flush({ status: 'ok' }, flag(true));
        await initial;
        expect(maintenance.active()).toBe(true);
        const resume = vi.fn();
        void maintenance.waitUntilAvailable().then(resume);
        await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
        http.expectOne(live).error(new ProgressEvent('error'));
        await settle();
        expect(maintenance.active()).toBe(true);
        expect(resume).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(MAINTENANCE_POLL_MS);
        http.expectOne(live).flush({ status: 'ok' }, flag(false));
        await settle();
        expect(maintenance.active()).toBe(false);
        expect(resume).toHaveBeenCalledTimes(1);
        http.expectNone(refresh);
    });
    it('does not classify healthy legacy response, network or ordinary server failures as maintenance', async () => {
        const initial = maintenance.start();
        http.expectOne(live).flush({ status: 'ok' });
        await initial;
        expect(maintenance.active()).toBe(false);
        maintenance.observeError(new HttpErrorResponse({ status: 503 }));
        expect(maintenance.active()).toBe(false);
        await vi.advanceTimersByTimeAsync(NORMAL_POLL_MS);
        http.expectOne(live).flush({}, { status: 503, statusText: 'Database unavailable' });
        await settle();
        expect(maintenance.active()).toBe(false);
    });
    it('times out an unknown bootstrap check without falsely declaring maintenance', async () => {
        const initial = maintenance.start();
        const req = http.expectOne(live);
        await vi.advanceTimersByTimeAsync(10_000);
        await initial;
        expect(req.cancelled).toBe(true);
        expect(maintenance.active()).toBe(false);
        expect(maintenance.checking()).toBe(false);
        await maintenance.waitUntilAvailable();
    });
    it('single-flights manual retry and suppresses polling while hidden, resumes upon visibility', async () => {
        const initial = maintenance.start();
        expect(maintenance.retry()).toBe(initial);
        http.expectOne(live).flush({}, flag(true));
        await initial;
        hidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(120_000);
        http.expectNone(live);
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        const check = maintenance.retry();
        http.expectOne(live).flush({}, flag(false));
        await check;
        expect(maintenance.active()).toBe(false);
    });
    it('blocks further writes and auth refresh after explicit API response; preserves original error', async () => {
        const initial = maintenance.start();
        http.expectOne(live).flush({}, flag(false));
        await initial;
        const errors = vi.fn();
        client.post(docs, { title: 'fixture' }).subscribe({ error: errors });
        http.expectOne(docs).flush(
            { message: 'Maintenance' },
            { status: 503, statusText: 'Unavailable', ...flag(true) },
        );
        expect(maintenance.active()).toBe(true);
        client.post(refresh, {}).subscribe({ error: errors });
        client.patch(docs + '/fixture', { title: 'ignored' }).subscribe({ error: errors });
        http.expectNone(refresh);
        http.expectNone(docs + '/fixture');
        expect(errors).toHaveBeenCalledTimes(3);
        const check = maintenance.retry();
        http.expectOne(live).flush({}, flag(false));
        await check;
        client.get(docs).subscribe();
        http.expectOne(docs).flush({ data: [] });
    });
    it('ignores an earlier normal probe when newer explicit maintenance evidence arrived', async () => {
        const initial = maintenance.start();
        const stale = http.expectOne(live);
        maintenance.observeError(fenced());
        stale.flush({}, flag(false));
        await initial;
        expect(maintenance.active()).toBe(true);
        const retry = maintenance.retry();
        http.expectOne(live).flush({}, flag(false));
        await retry;
        expect(maintenance.active()).toBe(false);
    });
    it('cancels an in-flight health check and all timers when the application is destroyed', async () => {
        const initial = maintenance.start();
        const req = http.expectOne(live);
        TestBed.resetTestingModule();
        await initial;
        expect(req.cancelled).toBe(true);
        await vi.advanceTimersByTimeAsync(120_000);
        http.expectNone(live);
    });
    it('coalesces repeated transport errors into one bounded liveness check', async () => {
        const initial = maintenance.start();
        http.expectOne(live).flush({}, flag(false));
        await initial;
        await vi.advanceTimersByTimeAsync(5000);
        maintenance.observeError(new HttpErrorResponse({ status: 503 }));
        maintenance.observeError(new HttpErrorResponse({ status: 0 }));
        maintenance.checkSoon();
        const probe = http.expectOne(live);
        probe.flush({}, flag(true));
        await maintenance.retry();
        expect(maintenance.active()).toBe(true);
        http.expectNone(live);
    });
});
