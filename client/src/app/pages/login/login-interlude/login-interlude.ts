import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BrandMark } from '../../../shared/brand-mark/brand-mark';
import { AuthProgress } from '../../../shared/auth-progress/auth-progress';

/** Product-owned entry surface; Google's SDK owns the account chooser. */
@Component({
    selector: 'app-login-interlude',
    standalone: true,
    imports: [BrandMark, RouterLink, AuthProgress],
    templateUrl: './login-interlude.html',
    styleUrl: './login-interlude.scss',
})
export class LoginInterlude {
    readonly loading = input(false);
}
