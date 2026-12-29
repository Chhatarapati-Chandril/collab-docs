import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Maintenance } from './maintenance';

const SDK_URL = 'https://accounts.google.com/gsi/client';

@Injectable({ providedIn: 'root' })
export class GoogleIdentity {
    private readonly document = inject(DOCUMENT);
    private readonly maintenance = inject(Maintenance);
    private pending?: Promise<void>;

    load(): Promise<void> {
        if (this.maintenance.active()) return Promise.reject(new Error('Maintenance active'));
        if (typeof google !== 'undefined' && google.accounts?.id) return Promise.resolve();
        if (this.pending) return this.pending;
        const script = this.document.createElement('script');
        script.src = SDK_URL;
        script.async = true;
        this.pending = new Promise<void>((resolve, reject) => {
            const deadline = setTimeout(
                () => reject(new Error('Google sign-in SDK timed out')),
                15_000,
            );
            script.addEventListener(
                'load',
                () => {
                    clearTimeout(deadline);
                    if (typeof google !== 'undefined' && google.accounts?.id) resolve();
                    else reject(new Error('Google sign-in SDK unavailable'));
                },
                { once: true },
            );
            script.addEventListener(
                'error',
                () => {
                    clearTimeout(deadline);
                    reject(new Error('Google sign-in SDK unavailable'));
                },
                { once: true },
            );
            this.document.head.appendChild(script);
        }).catch((error: unknown) => {
            script.remove();
            this.pending = undefined;
            throw error;
        });
        return this.pending;
    }
}
