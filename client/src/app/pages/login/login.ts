import { Component, inject, AfterViewInit, DestroyRef, effect, signal } from '@angular/core';
import { Router } from '@angular/router';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { Auth } from '../../core/services/auth';
import { Notifier } from '../../shared/services/notifier';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { environment } from '../../../environments/environment';
import { NOTIFIER_CONSTANTS } from '../../shared/services/notifier.constants';
import { getColorForUser } from '../../shared/utils/avatar.util';
import { ThemeService, ThemeType } from '../../core/services/theme';
import { Maintenance } from '../../core/services/maintenance';
import { GoogleIdentity } from '../../core/services/google-identity';

@Component({
    selector: 'app-login',
    standalone: true,
    imports: [MatButtonToggleModule, MatIconModule],
    templateUrl: './login.html',
    styleUrl: './login.scss',
})
export class Login implements AfterViewInit {
    private authService = inject(Auth);
    private router = inject(Router);
    private notifier = inject(Notifier);
    readonly themeService = inject(ThemeService);

    readonly getColorForUser = getColorForUser;

    private isGoogleInitialized = false;
    private initializing = false;
    private destroyed = false;
    private readonly viewReady = signal(false);
    readonly googleLoadFailed = signal(false);
    readonly googleConfigured = environment.GOOGLE_CLIENT_ID.trim().length > 0;
    private readonly maintenance = inject(Maintenance);
    private readonly googleIdentity = inject(GoogleIdentity);

    constructor() {
        inject(DestroyRef).onDestroy(() => {
            this.destroyed = true;
        });
        effect(() => {
            const theme = this.themeService.themeSig();
            if (!this.viewReady() || this.maintenance.active()) return;
            if (this.isGoogleInitialized) this.tryRenderGoogleButton(theme);
            else void this.initializeGoogle();
        });
    }

    ngAfterViewInit(): void {
        this.viewReady.set(true);
    }

    async initializeGoogle(): Promise<void> {
        if (
            !this.googleConfigured ||
            this.initializing ||
            this.isGoogleInitialized ||
            this.maintenance.active()
        )
            return;
        this.initializing = true;
        this.googleLoadFailed.set(false);
        try {
            await this.googleIdentity.load();
            if (this.destroyed || this.maintenance.active()) return;
            google.accounts.id.initialize({
                client_id: environment.GOOGLE_CLIENT_ID,
                callback: (response: google.accounts.id.CredentialResponse) =>
                    this.handleGoogleLogin(response),
            });
            this.isGoogleInitialized = true;
            this.tryRenderGoogleButton(this.themeService.themeSig());
        } catch {
            if (!this.destroyed && !this.maintenance.active()) {
                this.googleLoadFailed.set(true);
                this.notifier.showError(NOTIFIER_CONSTANTS.genericErrorMessage);
            }
        } finally {
            this.initializing = false;
        }
    }

    private tryRenderGoogleButton(theme: ThemeType): void {
        if (!this.isGoogleInitialized) return;

        const container = document.getElementById('googleButtonContainer');
        if (container && typeof google !== 'undefined' && google?.accounts?.id) {
            const isDark =
                theme === 'dark' ||
                (theme === 'system' &&
                    window.matchMedia &&
                    window.matchMedia('(prefers-color-scheme: dark)').matches);

            // Re-rendering on the same container automatically clears the previous button
            google.accounts.id.renderButton(container, {
                theme: isDark ? 'filled_blue' : 'filled_black',
                size: 'large',
                width: 300,
                type: 'standard',
            });
        }
    }

    private handleGoogleLogin(response: google.accounts.id.CredentialResponse): void {
        if (this.destroyed || this.maintenance.active()) return;
        this.authService
            .googleLogin(response.credential)
            .then(() => this.router.navigate(['/home']))
            .catch((err: unknown) => {
                const msg = extractErrorMessage(err);
                this.notifier.showError(msg);
            });
    }
}
