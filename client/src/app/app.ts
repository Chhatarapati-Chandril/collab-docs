import { Component, effect, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AppBootstrap } from './core/services/app-bootstrap';
import { SplashScreen } from './shared/splash-screen/splash-screen';
import { Auth } from './core/services/auth';
import { Maintenance } from './core/services/maintenance';
import { MaintenancePage } from './shared/maintenance-page/maintenance-page';
import { Notifications } from './core/services/notifications';
import { AuthProgress } from './shared/auth-progress/auth-progress';
import { SignOutTransition } from './shared/services/sign-out-transition';

@Component({
    selector: 'app-root',
    standalone: true,
    imports: [RouterOutlet, SplashScreen, MaintenancePage, AuthProgress],
    templateUrl: './app.html',
    styleUrl: './app.scss',
})
export class App {
    private bootstrap = inject(AppBootstrap);
    private auth = inject(Auth);
    private notifications = inject(Notifications);
    readonly maintenance = inject(Maintenance);
    readonly signOut = inject(SignOutTransition);

    readonly isReady = this.bootstrap.isReady;
    readonly isFullyHidden = signal(false);

    constructor() {
        effect(() => {
            if (this.isReady()) {
                setTimeout(() => this.isFullyHidden.set(true), 300);
            }
        });

        effect(() => {
            const token = this.auth.accessToken;
            if (token && !this.maintenance.active()) {
                this.notifications.connectSocket(token);
                this.notifications.requestNotificationPermission();
            } else {
                this.notifications.disconnectSocket();
            }
        });
    }
}
