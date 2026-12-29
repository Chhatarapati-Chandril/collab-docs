import {
    Component,
    Injector,
    afterNextRender,
    inject,
    AfterViewInit,
    DestroyRef,
    effect,
    signal,
    ElementRef,
    viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { MatMenuModule, MatMenuTrigger, MenuCloseReason } from '@angular/material/menu';
import { NgTemplateOutlet } from '@angular/common';
import { Auth } from '../../core/services/auth';
import { Notifier } from '../../shared/services/notifier';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { environment } from '../../../environments/environment';
import { NOTIFIER_CONSTANTS } from '../../shared/services/notifier.constants';
import { ThemeService } from '../../core/services/theme';
import { Maintenance } from '../../core/services/maintenance';
import { GoogleIdentity } from '../../core/services/google-identity';
import { FoldPlate } from './fold-plate/fold-plate';
import { BrandMark } from '../../shared/brand-mark/brand-mark';
import { LoginEditorPreview } from './editor-preview/editor-preview';

@Component({
    selector: 'app-login',
    standalone: true,
    imports: [MatMenuModule, NgTemplateOutlet, LoginEditorPreview, FoldPlate, BrandMark],
    templateUrl: './login.html',
    styleUrl: './login.scss',
})
export class Login implements AfterViewInit {
    private readonly injector = inject(Injector);
    private authService = inject(Auth);
    private router = inject(Router);
    private notifier = inject(Notifier);
    readonly themeService = inject(ThemeService);
    readonly appearances = ['system', 'light', 'dark'] as const;

    private readonly buttonHost = viewChild.required<ElementRef<HTMLDivElement>>('googleButton');
    private resizeObserver?: ResizeObserver;
    private rendered?: { width: number; theme: 'light' | 'dark' };
    readonly googleReady = signal(false);
    readonly signingIn = signal(false);

    private isGoogleInitialized = false;
    private initializing = false;
    private destroyed = false;
    private readonly viewReady = signal(false);
    readonly googleLoadFailed = signal(false);
    private readonly maintenance = inject(Maintenance);
    private readonly googleIdentity = inject(GoogleIdentity);

    constructor() {
        inject(DestroyRef).onDestroy(() => {
            this.destroyed = true;
            this.resizeObserver?.disconnect();
        });
        effect(() => {
            const theme = this.themeService.effectiveTheme();
            if (!this.viewReady() || this.maintenance.active()) return;
            if (this.isGoogleInitialized) this.tryRenderGoogleButton(theme);
            else void this.initializeGoogle();
        });
    }

    restoreAppearanceFocus(
        reason: MenuCloseReason,
        button: HTMLButtonElement,
        trigger: MatMenuTrigger,
    ): void {
        // Material normally restores focus itself. If its deferred first-item
        // focus races an immediate close, repair only lost/detached menu focus.
        // Tab and a visitor's deliberate outside focus are left alone.
        if (reason === 'tab') return;
        afterNextRender(
            () => {
                if (trigger.menuOpen || !button.isConnected) return;
                const doc = button.ownerDocument;
                const focused = doc.activeElement;
                if (
                    focused === doc.body ||
                    focused === doc.documentElement ||
                    focused?.closest('.login-appearance-menu')
                ) {
                    button.focus({ preventScroll: true });
                }
            },
            { injector: this.injector },
        );
    }

    ngAfterViewInit(): void {
        this.viewReady.set(true);
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => {
                this.tryRenderGoogleButton(this.themeService.effectiveTheme());
            });
            this.resizeObserver.observe(this.buttonHost().nativeElement);
        }
    }

    async initializeGoogle(): Promise<void> {
        if (this.initializing || this.isGoogleInitialized || this.maintenance.active()) return;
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
            this.tryRenderGoogleButton(this.themeService.effectiveTheme());
        } catch {
            if (!this.destroyed && !this.maintenance.active()) {
                this.googleLoadFailed.set(true);
                this.notifier.showError(NOTIFIER_CONSTANTS.genericErrorMessage);
            }
        } finally {
            this.initializing = false;
        }
    }

    private tryRenderGoogleButton(theme: 'light' | 'dark'): void {
        if (
            !this.isGoogleInitialized ||
            this.destroyed ||
            this.maintenance.active() ||
            this.signingIn()
        )
            return;

        const container = this.buttonHost().nativeElement;
        const width = Math.min(300, container.clientWidth || 300);
        if (this.rendered?.width === width && this.rendered.theme === theme) return;
        if (typeof google !== 'undefined' && google.accounts?.id) {
            google.accounts.id.renderButton(container, {
                theme: theme === 'dark' ? 'filled_blue' : 'outline',
                size: 'large',
                width,
                type: 'standard',
            });
            this.rendered = { width, theme };
            this.googleReady.set(true);
        }
    }

    private handleGoogleLogin(response: google.accounts.id.CredentialResponse): void {
        if (this.destroyed || this.maintenance.active() || this.signingIn()) return;
        this.signingIn.set(true);
        this.authService
            .googleLogin(response.credential)
            .then(() => {
                if (!this.destroyed) return this.router.navigate(['/home']);
                return false;
            })
            .catch((err: unknown) => {
                const msg = extractErrorMessage(err);
                if (!this.destroyed) this.notifier.showError(msg);
            })
            .finally(() => {
                if (!this.destroyed) {
                    this.signingIn.set(false);
                    this.tryRenderGoogleButton(this.themeService.effectiveTheme());
                }
            });
    }
}
