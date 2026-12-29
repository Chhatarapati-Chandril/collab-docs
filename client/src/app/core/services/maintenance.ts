import { HttpBackend, HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { DOCUMENT, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { Subject, firstValueFrom, takeUntil, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';

export const MAINTENANCE_MESSAGE = 'CollabDocs is temporarily unavailable for maintenance.';
export const MAINTENANCE_HEADER = 'X-CollabDocs-Migration-Fence';
export const MAINTENANCE_POLL_MS = 10_000;
export const NORMAL_POLL_MS = 60_000;
const PROBE_TIMEOUT_MS = 10_000;
const FAILURE_PROBE_INTERVAL_MS = 5_000;

export function isApiUrl(url: string): boolean {
    return url === environment.apiUrl || url.startsWith(environment.apiUrl + '/');
}

export function isMaintenanceResponse(error: unknown): boolean {
    return (
        error instanceof HttpErrorResponse &&
        error.status === 503 &&
        error.headers.get(MAINTENANCE_HEADER) === 'true'
    );
}

@Injectable({ providedIn: 'root' })
export class Maintenance {
    // Bypass all interceptors (including refresh and logging) to keep this a
    // credential-free process-only request, even while the database is fenced.
    private readonly http = new HttpClient(inject(HttpBackend));
    private readonly document = inject(DOCUMENT);
    private readonly activeSig = signal(false);
    private readonly checkingSig = signal(false);
    readonly active = this.activeSig.asReadonly();
    readonly checking = this.checkingSig.asReadonly();
    private readonly available = new Subject<void>();
    private readonly destroyed = new Subject<void>();
    private pending?: Promise<void>;
    private timer?: ReturnType<typeof setTimeout>;
    private started = false;
    private epoch = 0;
    private lastProbe = -Infinity;

    constructor() {
        inject(DestroyRef).onDestroy(() => {
            this.started = false;
            this.epoch++;
            this.clearTimer();
            this.document.removeEventListener('visibilitychange', this.visibilityChanged);
            this.destroyed.next();
            this.destroyed.complete();
            this.available.complete();
        });
    }

    start(): Promise<void> {
        if (!this.started) {
            this.started = true;
            this.document.addEventListener('visibilitychange', this.visibilityChanged);
        }
        return this.retry();
    }

    waitUntilAvailable(): Promise<void> {
        return this.active() ? firstValueFrom(this.available) : Promise.resolve();
    }

    observeError(error: unknown): void {
        if (isMaintenanceResponse(error)) {
            // A delayed normal probe must not undo newer explicit fence evidence.
            this.epoch++;
            this.setActive(true);
            this.schedule();
        } else if (
            error instanceof HttpErrorResponse &&
            (error.status === 0 || error.status === 503)
        ) {
            this.checkSoon();
        }
    }

    checkSoon(): void {
        if (
            this.started &&
            !this.active() &&
            !this.document.hidden &&
            Date.now() - this.lastProbe >= FAILURE_PROBE_INTERVAL_MS
        ) {
            void this.retry();
        }
    }

    retry(): Promise<void> {
        if (this.pending) return this.pending;
        this.clearTimer();
        this.checkingSig.set(true);
        this.lastProbe = Date.now();
        const epoch = this.epoch;
        this.pending = firstValueFrom(
            this.http
                .get<unknown>(environment.apiUrl + '/health/live', {
                    observe: 'response',
                    withCredentials: false,
                    credentials: 'omit',
                })
                .pipe(timeout(PROBE_TIMEOUT_MS), takeUntil(this.destroyed)),
        )
            .then(
                (response) => {
                    if (epoch !== this.epoch) return;
                    const flag = response.headers.get(MAINTENANCE_HEADER);
                    // An outage, invalid response or old deployment lacking the header
                    // is not proof of maintenance or proof that a known fence ended.
                    if (flag === 'true') this.setActive(true);
                    else if (flag === 'false') this.setActive(false);
                },
                () => undefined,
            )
            .finally(() => {
                this.pending = undefined;
                this.checkingSig.set(false);
                this.schedule();
            });
        return this.pending;
    }

    rejection(url: string): HttpErrorResponse {
        return new HttpErrorResponse({
            status: 503,
            statusText: 'Maintenance',
            url,
            headers: new HttpHeaders({ [MAINTENANCE_HEADER]: 'true' }),
            error: {
                statusCode: 503,
                message: MAINTENANCE_MESSAGE,
            },
        });
    }

    private setActive(active: boolean): void {
        const wasActive = this.active();
        this.activeSig.set(active);
        if (wasActive && !active) this.available.next();
    }

    private readonly visibilityChanged = () => {
        if (this.document.hidden) this.clearTimer();
        else if (this.started) void this.retry();
    };

    private clearTimer(): void {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
    }

    private schedule(): void {
        this.clearTimer();
        if (!this.started || this.document.hidden || this.pending) return;
        this.timer = setTimeout(
            () => void this.retry(),
            this.active() ? MAINTENANCE_POLL_MS : NORMAL_POLL_MS,
        );
    }
}
