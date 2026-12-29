import { HttpClient, HttpContext, HttpContextToken, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import {
    defer,
    finalize,
    lastValueFrom,
    map,
    shareReplay,
    of,
    catchError,
    firstValueFrom,
    Observable,
    switchMap,
    throwError,
} from 'rxjs';
import {
    ApiResponse,
    LoginResponse,
    RefreshResponse,
    RegisterResponse,
} from '../models/api-response.model';
import { User } from '../models/user.model';
import { environment } from '../../../environments/environment';

interface LoginPayload {
    email: string;
    password: string;
}
interface RegisterPayload {
    email: string;
    displayName: string;
    password: string;
}

/**
 * HttpContext token that tells the auth interceptor to skip the automatic
 * token-refresh retry for a specific request.
 *
 * Used internally by refreshAccessToken$() when it fetches /users/me so
 * that interceptor doesn't attempt a second refresh on that call.
 */
export const SKIP_AUTH_RETRY = new HttpContextToken<boolean>(() => false);

@Injectable({ providedIn: 'root' })
export class Auth {
    private http = inject(HttpClient);
    private baseUrl = `${environment.apiUrl}/auth`;

    private accessTokenSig = signal<string | null>(null);
    private userSig = signal<User | null>(null);

    readonly user = this.userSig.asReadonly();
    readonly isAuthenticated = computed(() => this.accessTokenSig() !== null);

    private inFlightRefresh: Observable<string> | null = null;
    private sessionVersion = 0;
    private loggingOut = false;

    private assertSession(version: number): void {
        if (version !== this.sessionVersion) throw new Error('Session changed');
    }

    get sessionGeneration(): number {
        return this.sessionVersion;
    }

    get accessToken(): string | null {
        return this.accessTokenSig();
    }

    async login(payload: LoginPayload): Promise<void> {
        if (this.loggingOut) throw new Error('Logging out');
        const version = ++this.sessionVersion;
        const pending = this.inFlightRefresh;
        if (pending) await lastValueFrom(pending).catch(() => undefined);
        this.assertSession(version);
        const res = await firstValueFrom(
            this.http.post<ApiResponse<LoginResponse>>(`${this.baseUrl}/login`, payload, {
                withCredentials: true, // required so the refreshToken cookie gets set
            }),
        );
        this.assertSession(version);
        this.accessTokenSig.set(res.data.accessToken);
        this.userSig.set(res.data.user);
    }

    async googleLogin(idToken: string): Promise<void> {
        if (this.loggingOut) throw new Error('Logging out');
        const version = ++this.sessionVersion;
        const pending = this.inFlightRefresh;
        if (pending) await lastValueFrom(pending).catch(() => undefined);
        this.assertSession(version);
        const res = await firstValueFrom(
            this.http.post<ApiResponse<LoginResponse>>(
                `${this.baseUrl}/google`,
                { idToken },
                { withCredentials: true },
            ),
        );
        this.assertSession(version);
        this.accessTokenSig.set(res.data.accessToken);
        this.userSig.set(res.data.user);
    }

    async register(payload: RegisterPayload): Promise<void> {
        await firstValueFrom(
            this.http.post<ApiResponse<RegisterResponse>>(`${this.baseUrl}/register`, payload, {
                withCredentials: true,
            }),
        );
    }

    async logout(): Promise<void> {
        this.loggingOut = true;
        const pending = this.inFlightRefresh;
        this.clearSession();
        try {
            // Let a refresh that may already be rotating the HTTP-only cookie
            // settle before revoking that cookie on the server.
            if (pending) await lastValueFrom(pending).catch(() => undefined);
            await firstValueFrom(
                this.http.post(`${this.baseUrl}/logout`, {}, { withCredentials: true }),
            );
        } finally {
            this.loggingOut = false;
            if (typeof google !== 'undefined' && google?.accounts?.id) {
                google.accounts.id.disableAutoSelect();
            }
        }
    }

    async fetchProfile(): Promise<User> {
        const version = this.sessionVersion;
        const res = await firstValueFrom(
            this.http.get<ApiResponse<User>>(`${environment.apiUrl}/users/me`),
        );
        this.assertSession(version);
        this.userSig.set(res.data);
        return res.data;
    }

    /** Share the complete refresh lifecycle, including profile lookup, with all waiters. */
    refreshAccessToken$(): Observable<string> {
        return defer(() => {
            if (this.loggingOut) return throwError(() => new Error('Logging out'));
            if (this.inFlightRefresh) return this.inFlightRefresh;

            const version = this.sessionVersion;
            const hadSession = this.accessTokenSig() !== null;
            const context = new HttpContext().set(SKIP_AUTH_RETRY, true);
            const request$ = this.http
                .post<ApiResponse<RefreshResponse>>(
                    `${this.baseUrl}/refresh`,
                    {},
                    { withCredentials: true },
                )
                .pipe(
                    switchMap((res) => {
                        this.assertSession(version);
                        const token = res.data.accessToken;
                        this.accessTokenSig.set(token);
                        return this.http
                            .get<ApiResponse<User>>(`${environment.apiUrl}/users/me`, { context })
                            .pipe(
                                map((profile) => {
                                    this.assertSession(version);
                                    this.userSig.set(profile.data);
                                    return token;
                                }),
                            );
                    }),
                    catchError((err: unknown) => {
                        if (this.inFlightRefresh === request$) this.inFlightRefresh = null;
                        const transient =
                            err instanceof HttpErrorResponse &&
                            (err.status === 0 || err.status === 429 || err.status >= 500);
                        // A temporary outage is not a logout. Keep the existing session
                        // so collaboration can retain local changes and retry when DB returns.
                        if (version === this.sessionVersion && !(hadSession && transient)) {
                            this.clearSession();
                        }
                        return throwError(() => err);
                    }),
                    finalize(() => {
                        if (this.inFlightRefresh === request$) this.inFlightRefresh = null;
                    }),
                    // Do not abort a rotating cookie just because one HTTP caller
                    // unsubscribes; all waiters see the same success/error.
                    shareReplay({ bufferSize: 1, refCount: false }),
                );
            this.inFlightRefresh = request$;
            return request$;
        });
    }

    /** Get fresh credentials for transports outside HttpClient. */
    socketToken$(): Observable<string> {
        const token = this.accessToken;
        if (!token) return throwError(() => new Error('No active session'));
        try {
            const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const payload = JSON.parse(atob(encoded)) as { exp?: number };
            if (payload.exp && payload.exp * 1000 > Date.now() + 5000) return of(token);
        } catch {
            // Invalid or expired token: obtain a fresh one via the cookie.
        }
        return this.refreshAccessToken$();
    }

    /** Reuse a token already rotated by another request instead of rotating twice. */
    refreshRejectedToken$(
        rejected: string | null,
        generation = this.sessionVersion,
    ): Observable<string> {
        return defer(() => {
            this.assertSession(generation);
            if (this.inFlightRefresh) return this.inFlightRefresh;
            if (this.accessToken && this.accessToken !== rejected) return of(this.accessToken);
            return this.refreshAccessToken$();
        });
    }

    clearSession(): void {
        this.sessionVersion++;
        this.accessTokenSig.set(null);
        this.userSig.set(null);
    }
}
