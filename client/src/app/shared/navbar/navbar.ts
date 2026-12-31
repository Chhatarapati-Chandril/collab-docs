import {
    afterNextRender,
    Component,
    computed,
    ElementRef,
    inject,
    Injector,
    OnInit,
    signal,
    viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { BreakpointObserver } from '@angular/cdk/layout';
import { toSignal } from '@angular/core/rxjs-interop';
import { finalize, map, take } from 'rxjs';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { MatToolbarModule } from '@angular/material/toolbar';
import {
    LucideSun,
    LucideMoon,
    LucideMonitor,
    LucideCheck,
    LucideBell,
    LucideUserRound,
    LucideLogOut,
    LucideChevronRight,
    LucideArrowLeft,
} from '@lucide/angular';
import { BrandMark } from '../brand-mark/brand-mark';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { MatBadgeModule } from '@angular/material/badge';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog } from '@angular/material/dialog';
import { MatDividerModule } from '@angular/material/divider';
import { Auth } from '../../core/services/auth';
import { Notifications } from '../../core/services/notifications';
import { ThemeService, ThemeType } from '../../core/services/theme';
import { ConfirmDialog, ConfirmDialogData } from '../confirm-dialog/confirm-dialog';
import { getAvatarColors, getColorForUser, getInitial } from '../utils/avatar.util';
import { StableMenuFocus } from '../directives/stable-menu-focus';
import { SignOutTransition } from '../services/sign-out-transition';

@Component({
    selector: 'app-navbar',
    standalone: true,
    imports: [
        RouterLink,
        RouterLinkActive,
        MatToolbarModule,
        BrandMark,
        LucideSun,
        LucideMoon,
        LucideMonitor,
        LucideCheck,
        LucideBell,
        LucideUserRound,
        LucideLogOut,
        LucideChevronRight,
        LucideArrowLeft,
        NgTemplateOutlet,
        MatButtonModule,
        MatMenuModule,
        StableMenuFocus,
        MatBadgeModule,
        MatTooltipModule,
        MatDividerModule,
    ],
    templateUrl: './navbar.html',
    styleUrl: './navbar.scss',
})
export class Navbar implements OnInit {
    private authService = inject(Auth);
    private notificationsService = inject(Notifications);
    readonly signOut = inject(SignOutTransition);
    readonly signOutDialogOpen = signal(false);
    private dialog = inject(MatDialog);
    readonly themeService = inject(ThemeService);
    readonly themeChoices = [
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'system', label: 'System / Automatic' },
    ] as const;

    private readonly injector = inject(Injector);
    private readonly breakpoints = inject(BreakpointObserver);
    private readonly compactQueries = ['(hover: none)', '(pointer: coarse)', '(max-width: 480px)'];
    readonly compactAppearance = toSignal(
        this.breakpoints.observe(this.compactQueries).pipe(map((state) => state.matches)),
        { initialValue: this.breakpoints.isMatched(this.compactQueries) },
    );
    readonly touchAppearanceOpen = signal(false);
    private readonly appearanceBack = viewChild('appearanceBack', {
        read: ElementRef<HTMLButtonElement>,
    });
    private readonly appearanceTouch = viewChild('appearanceTouch', {
        read: ElementRef<HTMLButtonElement>,
    });

    showTouchAppearance(event: Event): void {
        event.stopPropagation();
        this.touchAppearanceOpen.set(true);
        afterNextRender(() => this.appearanceBack()?.nativeElement.focus(), {
            injector: this.injector,
        });
    }

    backFromTouchAppearance(event: Event): void {
        event.stopPropagation();
        this.touchAppearanceOpen.set(false);
        afterNextRender(() => this.appearanceTouch()?.nativeElement.focus(), {
            injector: this.injector,
        });
    }

    resetTouchAppearance(): void {
        this.touchAppearanceOpen.set(false);
    }

    readonly user = this.authService.user;
    readonly userDisplayName = computed(() => this.user()?.displayName ?? '');
    readonly unreadCount = this.notificationsService.unreadCount;

    readonly accountColors = computed(() =>
        getAvatarColors(getColorForUser(this.user()?.id || '')),
    );
    readonly getInitial = getInitial;

    readonly themeIcon = computed(() => {
        const current = this.themeService.themeSig();
        return current === 'light'
            ? 'light_mode'
            : current === 'dark'
              ? 'dark_mode'
              : 'desktop_windows';
    });

    readonly themeLabel = computed(() => `Theme: ${this.themeService.themeSig()}. Choose theme`);

    selectTheme(theme: ThemeType): void {
        this.themeService.setTheme(theme);
    }

    ngOnInit() {
        if (this.authService.user()) {
            // Pre-load notifications to populate the unread badge on app load
            this.notificationsService.getNotifications().catch(console.error);
        }
    }

    onLogout(): void {
        if (this.signOut.pending() || this.signOutDialogOpen()) return;
        this.signOutDialogOpen.set(true);
        const dialogRef = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(
            ConfirmDialog,
            {
                data: {
                    title: 'Sign out?',
                    message: 'Are you sure you want to sign out of your account?',
                    confirmLabel: 'Sign out',
                    cancelLabel: 'Cancel',
                },
            },
        );

        dialogRef
            .afterClosed()
            .pipe(
                take(1),
                finalize(() => this.signOutDialogOpen.set(false)),
            )
            .subscribe((confirmed) => {
                if (confirmed) void this.signOut.run();
            });
    }
}
