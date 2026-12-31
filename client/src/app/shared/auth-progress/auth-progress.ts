import { Component, input } from '@angular/core';
import { BrandMark } from '../brand-mark/brand-mark';

@Component({
    selector: 'app-auth-progress',
    standalone: true,
    imports: [BrandMark],
    templateUrl: './auth-progress.html',
    styleUrl: './auth-progress.scss',
})
export class AuthProgress {
    readonly action = input<'sign-in' | 'sign-out'>('sign-in');
    readonly slow = input(false);
}
