import { Component, computed, inject, OnInit } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { MatToolbarModule } from '@angular/material/toolbar';
import {
    LucideSun,
    LucideMoon,
    LucideMonitor,
    LucideCheck,
    LucideBell,
    LucideCircleUserRound,
    LucideUserRound,
    LucideLogOut,
    LucideChevronDown,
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
        LucideCircleUserRound,
        LucideUserRound,
        LucideLogOut,
        LucideChevronDown,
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
    private router = inject(Router);
    private dialog = inject(MatDialog);
    readonly themeService = inject(ThemeService);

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

        dialogRef.afterClosed().subscribe((confirmed) => {
            if (confirmed) {
                this.authService.logout().then(() => this.router.navigate(['/login']));
            }
        });
    }
}
