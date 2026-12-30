import {
    Component,
    Injector,
    inject,
    AfterViewInit,
    DestroyRef,
    effect,
    signal,
    ElementRef,
    viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideArrowDown } from '@lucide/angular';
import { MatMenuModule, MatMenuTrigger, MenuCloseReason } from '@angular/material/menu';
import { NgTemplateOutlet } from '@angular/common';
import { Auth } from '../../core/services/auth';
import { AppBootstrap } from '../../core/services/app-bootstrap';
import { Notifier } from '../../shared/services/notifier';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { environment } from '../../../environments/environment';
import { NOTIFIER_CONSTANTS } from '../../shared/services/notifier.constants';
import { ThemeService } from '../../core/services/theme';
import { Maintenance } from '../../core/services/maintenance';
import { GoogleIdentity } from '../../core/services/google-identity';
import { FoldPlate } from './fold-plate/fold-plate';
import { BrandMark } from '../../shared/brand-mark/brand-mark';
import { restoreMenuFocusAfterClose } from '../../shared/utils/menu-focus.util';
import { LoginEditorPreview } from './editor-preview/editor-preview';
import { LoginFeatureDeck } from './feature-deck/feature-deck';
import { LoginProductGuide } from './product-guide/product-guide';
import { LoginInterlude } from './login-interlude/login-interlude';

@Component({
    selector: 'app-login',
    standalone: true,
    imports: [
        MatMenuModule,
        NgTemplateOutlet,
        RouterLink,
        LoginInterlude,
        LoginEditorPreview,
        FoldPlate,
        BrandMark,
        LoginFeatureDeck,
        LucideArrowDown,
        LoginProductGuide,
    ],
    templateUrl: './login.html',
    styleUrl: './login.scss',
})
export class Login implements AfterViewInit {
    private readonly injector = inject(Injector);
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly destroyRef = inject(DestroyRef);
    readonly entranceReady = inject(AppBootstrap).isReady;
    readonly dedicatedSignIn = inject(ActivatedRoute).snapshot.data['dedicatedSignIn'] === true;
    readonly chapterNavigation = [
        { id: 'playground', label: 'Playground' },
        { id: 'workspace', label: 'Workspace' },
        { id: 'questions', label: 'Questions' },
    ] as const;
    readonly activeChapter = signal<'top' | (typeof this.chapterNavigation)[number]['id']>('top');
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
        this.destroyRef.onDestroy(() => {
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
        restoreMenuFocusAfterClose(
            reason,
            button,
            trigger,
            { uniqueSelector: '.login-appearance-menu' },
            this.injector,
        );
    }

    restoreChapterFocus(
        reason: MenuCloseReason,
        button: HTMLButtonElement,
        trigger: MatMenuTrigger,
    ): void {
        // Anchor selections keep their native fragment focus and scroll behavior.
        // Escape closes the disclosure and returns keyboard focus to its trigger.
        if (reason === 'keydown') {
            restoreMenuFocusAfterClose(
                reason,
                button,
                trigger,
                { uniqueSelector: '.login-chapter-menu' },
                this.injector,
            );
        }
    }

    private observeChapterNavigation(): void {
        const view = this.host.nativeElement.ownerDocument.defaultView;
        if (!view) return;
        const chapters = ['top', ...this.chapterNavigation.map((item) => item.id)] as const;
        const targets = chapters.map((id) => ({
            id,
            element: this.host.nativeElement.querySelector<HTMLElement>('#' + id),
        }));
        let frame: number | undefined;
        const update = () => {
            frame = undefined;
            const marker = view.innerHeight * 0.35;
            let current: (typeof chapters)[number] = 'top';
            for (const { id, element } of targets) {
                const bounds = element?.getBoundingClientRect();
                if (bounds && bounds.height > 0 && bounds.top <= marker) {
                    current = id;
                }
            }
            this.activeChapter.set(current);
        };
        // Only reflect the visible chapter; never write scroll or URL history.
        const schedule = () => {
            if (frame === undefined) frame = view.requestAnimationFrame(update);
        };
        view.addEventListener('scroll', schedule, { passive: true });
        view.addEventListener('resize', schedule, { passive: true });
        view.addEventListener('hashchange', schedule);
        update();
        this.destroyRef.onDestroy(() => {
            view.removeEventListener('scroll', schedule);
            view.removeEventListener('resize', schedule);
            view.removeEventListener('hashchange', schedule);
            if (frame !== undefined) view.cancelAnimationFrame(frame);
        });
    }

    ngAfterViewInit(): void {
        this.viewReady.set(true);
        if (this.dedicatedSignIn) {
            this.host.nativeElement.querySelector<HTMLElement>('#sign-in')?.focus({
                preventScroll: true,
            });
        } else {
            this.observeChapterNavigation();
        }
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
                // Use Google's standard contrast variants, not a simulated sign-in action.
                theme: theme === 'dark' ? 'outline' : 'filled_black',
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
