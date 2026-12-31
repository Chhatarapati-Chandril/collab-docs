import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/services/auth';
import { Notifications } from '../../core/services/notifications';
import { ThemeService, ThemeType } from '../../core/services/theme';
import { User } from '../../core/models/user.model';
import { Navbar } from './navbar';
import { Notifier } from '../services/notifier';
import { SignOutTransition } from '../services/sign-out-transition';

describe('Workspace navigation contracts', () => {
    let fixture: ComponentFixture<Navbar>;
    let host: HTMLElement;
    let dialogResult: Subject<boolean>;
    const user = signal<User | null>({
        id: 'browser-author',
        displayName: 'Alex Morgan',
        email: 'alex@example.invalid',
        avatarUrl: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
    });
    const theme = signal<ThemeType>('system');
    const unread = signal(0);
    const setTheme = vi.fn((mode: ThemeType) => theme.set(mode));
    const getNotifications = vi.fn(async () => undefined);
    const logout = vi.fn<() => Promise<void>>(async () => undefined);
    const isAuthenticated = signal(true);
    const showError = vi.fn();
    const open = vi.fn();
    let navigate: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        user.set({
            id: 'browser-author',
            displayName: 'Alex Morgan',
            email: 'alex@example.invalid',
            avatarUrl: null,
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
        });
        theme.set('system');
        unread.set(0);
        setTheme.mockClear();
        getNotifications.mockClear();
        logout.mockReset().mockResolvedValue(undefined);
        isAuthenticated.set(true);
        showError.mockClear();
        open.mockReset();
        dialogResult = new Subject();
        open.mockReturnValue({ afterClosed: () => dialogResult.asObservable() });
        TestBed.configureTestingModule({
            imports: [Navbar],
            providers: [
                provideRouter([]),
                { provide: Auth, useValue: { user, logout, isAuthenticated } },
                { provide: Notifier, useValue: { showError } },
                {
                    provide: Notifications,
                    useValue: { unreadCount: unread, getNotifications },
                },
                { provide: ThemeService, useValue: { themeSig: theme, setTheme } },
                { provide: MatDialog, useValue: { open } },
            ],
        });
        navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        fixture = TestBed.createComponent(Navbar);
        host = fixture.nativeElement;
    });
    afterEach(() => {
        dialogResult.complete();
        TestBed.resetTestingModule();
    });

    it('renders local brand and account identity, adaptive theme and real unread count labels', () => {
        fixture.detectChanges();
        expect(host.querySelector('app-brand-mark svg path')).not.toBeNull();
        expect(host.querySelector('.trigger-avatar')?.textContent?.trim()).toBe('AM');
        expect(host.querySelector('.theme-toggle-btn')).toBeNull();
        expect(fixture.componentInstance.themeLabel()).toBe('Theme: system. Choose theme');
        expect(fixture.componentInstance.themeIcon()).toBe('desktop_windows');
        expect(getNotifications).toHaveBeenCalledOnce();
        const colors = fixture.componentInstance.accountColors();
        expect(colors.background).toMatch(/^hsl\(/);
        expect(['#000000', '#ffffff']).toContain(colors.foreground);

        fixture.componentInstance.selectTheme('dark');
        fixture.detectChanges();
        expect(setTheme).toHaveBeenCalledWith('dark');
        expect(fixture.componentInstance.themeIcon()).toBe('dark_mode');
        expect(host.querySelector('[aria-label="Account menu"] .trigger-avatar')).not.toBeNull();
        fixture.componentInstance.selectTheme('light');
        unread.set(3);
        fixture.detectChanges();
        expect(fixture.componentInstance.themeIcon()).toBe('light_mode');
        expect(
            host.querySelector('a[aria-label^="Notifications"]')?.getAttribute('aria-label'),
        ).toBe('Notifications, 3 unread');
    });

    it('uses one press treatment and matching hover tooltips for header icons', () => {
        fixture.detectChanges();
        const bell = fixture.debugElement.query(By.css('.notification-link'));
        const profile = fixture.debugElement.query(By.css('button[aria-label="Account menu"]'));
        expect(bell.injector.get(MatIconButton).disableRipple).toBe(true);
        expect(profile.injector.get(MatIconButton).disableRipple).toBe(true);
        expect(bell.injector.get(MatTooltip).message).toBe('Notifications');
        expect(profile.injector.get(MatTooltip).message).toBe('Profile');
    });

    it('does not preload notifications without an authenticated identity', () => {
        user.set(null);
        fixture.detectChanges();
        expect(getNotifications).not.toHaveBeenCalled();
        expect(fixture.componentInstance.userDisplayName()).toBe('');
        expect(fixture.componentInstance.accountColors().background).toBe('#9e9e9e');
        expect(host.querySelector('.trigger-avatar')?.textContent?.trim()).toBe('');
    });

    it('cancels sign-out without clearing the session and navigates only after confirmation', async () => {
        fixture.detectChanges();
        fixture.componentInstance.onLogout();
        expect(open).toHaveBeenCalledOnce();
        dialogResult.next(false);
        expect(logout).not.toHaveBeenCalled();
        dialogResult.complete();

        dialogResult = new Subject();
        open.mockReturnValue({ afterClosed: () => dialogResult.asObservable() });
        fixture.componentInstance.onLogout();
        dialogResult.next(true);
        await Promise.resolve();
        expect(logout).toHaveBeenCalledOnce();
        expect(navigate).toHaveBeenCalledWith(['/login']);
        await vi.waitFor(() => expect(TestBed.inject(SignOutTransition).pending()).toBe(false));
    });

    it('disables repeated sign-out entry points across confirmation and pending logout', async () => {
        fixture.detectChanges();
        let finish!: () => void;
        logout.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                }),
        );
        fixture.componentInstance.onLogout();
        fixture.componentInstance.onLogout();
        expect(open).toHaveBeenCalledOnce();
        dialogResult.next(true);
        fixture.detectChanges();
        expect(logout).toHaveBeenCalledOnce();
        expect(TestBed.inject(SignOutTransition).pending()).toBe(true);
        expect(
            (host.querySelector('[aria-label="Account menu"]') as HTMLButtonElement).disabled,
        ).toBe(true);
        fixture.componentInstance.onLogout();
        expect(open).toHaveBeenCalledOnce();
        expect(logout).toHaveBeenCalledOnce();
        finish();
        await vi.waitFor(() => expect(TestBed.inject(SignOutTransition).pending()).toBe(false));
        expect(navigate).toHaveBeenCalledOnce();
        expect(showError).not.toHaveBeenCalled();
    });
});
