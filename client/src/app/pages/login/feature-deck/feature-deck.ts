import { Component, input, output } from '@angular/core';

@Component({
    selector: 'app-login-feature-deck',
    standalone: true,
    templateUrl: './feature-deck.html',
    styleUrl: './feature-deck.scss',
})
export class LoginFeatureDeck {
    // The parent owns the actual two local replicas. This view only reflects
    // their current proposed edit, document name and acknowledged merge.
    readonly term = input.required<string>();
    readonly documentName = input.required<string>();
    readonly merged = input.required<boolean>();
    readonly openNotebook = output<void>();
}
