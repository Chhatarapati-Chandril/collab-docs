import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Auth } from '../../core/services/auth';
import { Notifier } from './notifier';

export const SIGN_OUT_SLOW_MS = 12_000;

@Injectable({ providedIn: 'root' })
export class SignOutTransition {
    private readonly auth = inject(Auth);
    private readonly router = inject(Router);
    private readonly notifier = inject(Notifier);
    private readonly pendingSig = signal(false);
    private readonly slowSig = signal(false);
    readonly pending = this.pendingSig.asReadonly();
    readonly slow = this.slowSig.asReadonly();

    async run(): Promise<void> {
        if (this.pending()) return;
        this.pendingSig.set(true);
        this.slowSig.set(false);
        const timer = setTimeout(() => this.slowSig.set(true), SIGN_OUT_SLOW_MS);
        let confirmed = false;
        let navigated = false;
        try {
            try {
                await this.auth.logout();
                confirmed = true;
            } catch {
                // Auth owns session clearing; don't claim successful server logout after a failed request.
            }
            // Existing Auth clears local session before the server request completes.
            if (confirmed || !this.auth.isAuthenticated()) {
                try {
                    navigated = await this.router.navigate(['/login']);
                } catch {
                    // A failed route is reported after removing the cover.
                }
                navigated ||= this.router.url.split(/[?#]/)[0] === '/login';
            }
        } finally {
            clearTimeout(timer);
            this.slowSig.set(false);
            this.pendingSig.set(false);
        }
        if (!confirmed) {
            this.notifier.showError(
                navigated
                    ? 'Your local session ended, but server sign-out could not be confirmed.'
                    : 'Sign-out could not be confirmed. Please try again.',
            );
        } else if (!navigated) {
            this.notifier.showError(
                'You are signed out, but the sign-in page could not open. Please try again.',
            );
        }
    }
}
