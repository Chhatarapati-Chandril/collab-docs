import { ApplicationConfig, provideAppInitializer, inject } from '@angular/core';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { firstValueFrom, catchError, of, tap, timeout } from 'rxjs';

import { routes } from './app.routes';
import { maintenanceInterceptor } from './core/interceptors/maintenance-interceptor';
import { Maintenance } from './core/services/maintenance';
import { authInterceptor } from './core/interceptors/auth-interceptor';
import { loggingInterceptor } from './core/interceptors/logging-interceptor';
import { Auth } from './core/services/auth';
import { AppBootstrap, SPLASH_SCREEN_MIN_DISPLAY_MS } from './core/services/app-bootstrap';
import { appLogger } from './core/utils/app-logger.util';

import { ThemeService } from './core/services/theme';

export function initializeApplication(): void {
    const authService = inject(Auth);
    const bootstrap = inject(AppBootstrap);
    const themeService = inject(ThemeService);
    const maintenance = inject(Maintenance);

    themeService.initializeTheme();

    appLogger.info('Connecting to backend...');
    const startTime = Date.now();

    // We do NOT return the promise here. Returning it would block the root component
    // from rendering entirely. We want the root component to render immediately so it
    // can show the splash screen while this async work finishes.
    void (async () => {
        await maintenance.start();
        do {
            await maintenance.waitUntilAvailable();
            let verifyAmbiguousFailure = false;
            await firstValueFrom(
                authService.refreshAccessToken$().pipe(
                    timeout(60_000),
                    tap(() => appLogger.success('Connected — session restored')),
                    catchError((err: unknown) => {
                        if (err instanceof HttpErrorResponse) {
                            verifyAmbiguousFailure = err.status === 0 || err.status === 503;
                            if (err.status === 401) {
                                appLogger.success('Connected — no active session');
                            } else if (err.status === 0) {
                                appLogger.error('Backend unreachable — is the server running?');
                            } else {
                                appLogger.warn(`Connected — unexpected error (${err.status})`);
                            }
                        } else {
                            verifyAmbiguousFailure = true;
                            appLogger.error('Unexpected error during startup connection check');
                        }
                        return of(null);
                    }),
                ),
            );
            // A fenced CORS preflight can appear as an opaque network failure.
            // Confirm through the bounded process-only probe before routing.
            if (verifyAmbiguousFailure && !maintenance.active()) await maintenance.retry();
            // If the fence appeared between liveness and refresh, wait
            // for explicit recovery rather than redirecting to login.
        } while (maintenance.active());
    })().finally(() => {
        const elapsed = Date.now() - startTime;
        const delay = Math.max(0, SPLASH_SCREEN_MIN_DISPLAY_MS - elapsed);
        setTimeout(() => bootstrap.setReady(), delay);
    });
}

export const appConfig: ApplicationConfig = {
    providers: [
        provideRouter(routes),
        provideHttpClient(
            withInterceptors([maintenanceInterceptor, loggingInterceptor, authInterceptor]),
        ),
        provideAnimationsAsync(),
        provideAppInitializer(initializeApplication),
    ],
};
