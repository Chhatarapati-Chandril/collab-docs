import { Component, ElementRef, ViewChild, effect, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { LucideMail, LucidePencil } from '@lucide/angular';
import { MatInputModule } from '@angular/material/input';
import { MatFormFieldModule } from '@angular/material/form-field';

import { Auth } from '../../core/services/auth';
import { Users } from '../../core/services/users';
import { Notifier } from '../../shared/services/notifier';
import { PROFILE_CONSTANTS } from './profile.constants';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { getAvatarColors, getColorForUser, getInitial } from '../../shared/utils/avatar.util';

@Component({
    selector: 'app-profile',
    standalone: true,
    imports: [
        ReactiveFormsModule,
        MatButtonModule,
        LucideMail,
        LucidePencil,
        MatInputModule,
        MatFormFieldModule,
    ],
    templateUrl: './profile.html',
    styleUrl: './profile.scss',
})
export class Profile {
    private auth = inject(Auth);
    private usersService = inject(Users);
    private notifier = inject(Notifier);

    readonly CONSTANTS = PROFILE_CONSTANTS;
    readonly user = this.auth.user;

    readonly getColorForUser = getColorForUser;
    readonly getAvatarColors = getAvatarColors;
    readonly getInitial = getInitial;

    readonly isEditingName = signal(false);
    readonly isSavingName = signal(false);
    readonly saveError = signal<string | null>(null);
    readonly nameControl = new FormControl('', {
        validators: [
            Validators.required,
            Validators.minLength(2),
            Validators.pattern(/^[^\s]+(\s+[^\s]+)*$/),
        ],
        nonNullable: true,
    });

    @ViewChild('nameInput') nameInputRef?: ElementRef<HTMLInputElement>;
    @ViewChild('editNameButton') editNameButtonRef?: ElementRef<HTMLButtonElement>;

    constructor() {
        effect(() => {
            const currentUser = this.user();
            if (currentUser && !this.isEditingName()) {
                this.nameControl.setValue(currentUser.displayName);
            }
        });
    }

    startEditingName(): void {
        if (this.isEditingName() || this.isSavingName()) return;
        this.nameControl.reset(this.user()?.displayName ?? '');
        this.saveError.set(null);
        this.isEditingName.set(true);
        setTimeout(() => {
            if (this.nameInputRef) {
                this.nameInputRef.nativeElement.focus();
                this.nameInputRef.nativeElement.select();
            }
        });
    }

    cancelEditingName(): void {
        if (this.isSavingName()) return;
        this.closeNameEditor();
    }

    private closeNameEditor(): void {
        this.nameControl.reset(this.user()?.displayName ?? '');
        this.saveError.set(null);
        this.isEditingName.set(false);
        setTimeout(() => this.editNameButtonRef?.nativeElement.focus());
    }

    async saveName(): Promise<void> {
        if (!this.isEditingName() || this.isSavingName()) return;
        this.saveError.set(null);
        if (this.nameControl.invalid) {
            this.nameControl.markAsTouched();
            return;
        }

        const newName = this.nameControl.value.trim();
        if (!this.nameControl.dirty || newName === this.user()?.displayName) {
            this.closeNameEditor();
            return;
        }

        this.isSavingName.set(true);
        try {
            await this.usersService.updateProfile({ displayName: newName });
            // Refresh the shared authenticated identity only after the mutation succeeds.
            await this.auth.fetchProfile();

            this.notifier.showSuccess(this.CONSTANTS.saveSuccess);
            this.closeNameEditor();
        } catch (err) {
            const message = extractErrorMessage(err, this.CONSTANTS.saveFailed);
            this.saveError.set(message);
            this.notifier.showError(message);
            // Keep the draft and validation state intact for a retry.
        } finally {
            this.isSavingName.set(false);
        }
    }

    getNameErrorMessage(): string {
        if (this.nameControl.hasError('required')) return this.CONSTANTS.requiredError;
        if (this.nameControl.hasError('minlength')) return this.CONSTANTS.displayNameMinLength;
        if (this.nameControl.hasError('pattern')) return this.CONSTANTS.displayNamePatternError;
        return '';
    }
}
