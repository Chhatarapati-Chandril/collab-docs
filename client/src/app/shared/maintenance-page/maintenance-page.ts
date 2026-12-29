import { AfterViewInit, Component, ElementRef, ViewChild, inject } from '@angular/core';
import { Maintenance } from '../../core/services/maintenance';

@Component({
    selector: 'app-maintenance-page',
    standalone: true,
    templateUrl: './maintenance-page.html',
    styleUrl: './maintenance-page.scss',
})
export class MaintenancePage implements AfterViewInit {
    readonly maintenance = inject(Maintenance);
    @ViewChild('page', { static: true }) private page!: ElementRef<HTMLDialogElement>;

    ngAfterViewInit(): void {
        // Native modal makes the preserved application and Material overlays
        // inert, traps keyboard focus, and does not recreate the router outlet.
        const dialog = this.page.nativeElement;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }
}
