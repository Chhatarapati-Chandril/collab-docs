import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, switchMap, throwError } from 'rxjs';
import { Auth, SKIP_AUTH_RETRY } from '../services/auth';
import { appLogger } from '../utils/app-logger.util';

const AUTH_EXCLUDED_PATHS = [
    '/auth/login',
    '/auth/register',
    '/auth/refresh',
    '/auth/google',
    '/auth/logout',
];

export const authInterceptor: HttpInterceptorFn = (req, next) => {
    const authService = inject(Auth);
    const router = inject(Router);

    const isExcluded = AUTH_EXCLUDED_PATHS.some((path) => req.url.includes(path));

    // Requests tagged with SKIP_AUTH_RETRY (e.g. the /users/me call inside
    // refreshAccessToken$) must never trigger a second refresh attempt — doing
    // so would use an already-rotated refresh token and cause logout.
    const skipRetry = req.context.get(SKIP_AUTH_RETRY);

    const token = authService.accessToken;
    const generation = authService.sessionGeneration;

    const authReq =
        !isExcluded && token
            ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
            : req;

    return next(authReq).pipe(
        catchError((error: unknown) => {
            if (
                error instanceof HttpErrorResponse &&
                error.status === 401 &&
                !isExcluded &&
                !skipRetry
            ) {
                appLogger.warn(`401 on ${req.url} — attempting token refresh`);

                return authService.refreshRejectedToken$(token, generation).pipe(
                    catchError((refreshError: unknown) => {
                        appLogger.error('Refresh failed — redirecting to /login');
                        if (!authService.isAuthenticated()) void router.navigate(['/login']);
                        return throwError(() => refreshError);
                    }),
                    switchMap((newToken) => {
                        appLogger.success('Token refreshed - retrying original request');
                        return next(
                            req.clone({ setHeaders: { Authorization: `Bearer ${newToken}` } }),
                        );
                    }),
                );
            }
            return throwError(() => error);
        }),
    );
};
