import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, beforeEach } from 'vitest';
import { Collab, ConnectionStatus } from '../../core/services/collab';
import { OfflineIndicator } from './offline-indicator';

describe('OfflineIndicator', () => {
    const status = signal<ConnectionStatus>('connecting');

    beforeEach(async () => {
        status.set('connecting');
        await TestBed.configureTestingModule({
            imports: [OfflineIndicator],
            providers: [
                {
                    provide: Collab,
                    useValue: {
                        status,
                        errorMessage: signal<string | null>(null),
                        hasPendingChanges: signal(false),
                    },
                },
            ],
        }).compileComponents();
    });

    it('does not display before the first successful connection', () => {
        const fixture = TestBed.createComponent(OfflineIndicator);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('.offline-indicator')).toBeNull();
        status.set('disconnected');
        fixture.detectChanges();
        expect(host.querySelector('.offline-indicator')).toBeNull();
    });

    it('shows loss of connectivity, reconnecting, and hides on recovery', () => {
        const fixture = TestBed.createComponent(OfflineIndicator);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        status.set('connected');
        fixture.detectChanges();
        status.set('disconnected');
        fixture.detectChanges();
        expect(host.textContent).toContain('Connection unavailable');
        status.set('connecting');
        fixture.detectChanges();
        expect(host.querySelector('.reconnecting')).not.toBeNull();
        expect(host.textContent).toContain('Reconnecting');
        status.set('connected');
        fixture.detectChanges();
        expect(host.querySelector('.offline-indicator')).toBeNull();
    });
});
