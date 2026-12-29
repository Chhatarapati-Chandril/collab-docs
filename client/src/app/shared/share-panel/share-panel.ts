import { Component, ElementRef, ViewChild, inject, signal, OnInit, OnDestroy } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ErrorStateMatcher } from '@angular/material/core';

export class NoErrorMatcher implements ErrorStateMatcher {
    isErrorState(): boolean {
        return false;
    }
}
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { LucideGlobe, LucideLockKeyhole, LucideX } from '@lucide/angular';
import { MatInputModule } from '@angular/material/input';
import { MatSelect, MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatDialog } from '@angular/material/dialog';
import { of, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged, switchMap } from 'rxjs/operators';

import { Document, Permission } from '../../core/models/doc.model';
import { User } from '../../core/models/user.model';
import { Share, DocPermissionUser } from '../../core/services/share';
import { Users } from '../../core/services/users';
import { SHARE_PANEL_CONSTANTS } from './share-panel.constants';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { Notifier } from '../services/notifier';
import { ConfirmDialog, ConfirmDialogData } from '../confirm-dialog/confirm-dialog';
import { getAvatarColors, getInitial, getColorForUser } from '../utils/avatar.util';

export interface SharePanelData {
    document: Document;
    isOwner?: boolean;
}

@Component({
    selector: 'app-share-panel',
    standalone: true,
    imports: [
        ReactiveFormsModule,
        MatDialogModule,
        MatButtonModule,
        LucideGlobe,
        LucideLockKeyhole,
        LucideX,
        MatInputModule,
        MatSelectModule,
        MatFormFieldModule,
        MatProgressSpinnerModule,
        MatAutocompleteModule,
    ],
    templateUrl: './share-panel.html',
    styleUrl: './share-panel.scss',
})
export class SharePanel implements OnInit, OnDestroy {
    private shareService = inject(Share);
    private usersService = inject(Users);
    private fb = inject(FormBuilder);
    private dialogRef = inject(MatDialogRef<SharePanel>);
    private dialog = inject(MatDialog);
    private notifier = inject(Notifier);

    readonly data = inject<SharePanelData>(MAT_DIALOG_DATA);
    readonly SHARE_PANEL_CONSTANTS = SHARE_PANEL_CONSTANTS;

    readonly getInitial = getInitial;
    readonly getColorForUser = getColorForUser;
    readonly getAvatarColors = getAvatarColors;
    readonly noErrorMatcher = new NoErrorMatcher();

    // Manage access state
    readonly documentUsers = signal<DocPermissionUser[]>([]);
    readonly isLoadingUsers = signal(true);
    readonly usersError = signal<string | null>(null);
    readonly pendingUsers = signal<ReadonlySet<string>>(new Set());

    // Email share form
    readonly shareForm = this.fb.nonNullable.group({
        email: ['', [Validators.required, Validators.email]],
        permission: ['EDITOR' as Permission, [Validators.required]],
    });

    readonly isSharing = signal(false);
    readonly shareError = signal<string | null>(null);

    // Autocomplete state
    readonly suggestedUsers = signal<User[]>([]);
    readonly isSearching = signal(false);
    private searchSubscription?: Subscription;

    // Public access state
    readonly publicAccess = signal<Permission | null>(this.data.document.publicAccess);
    readonly isUpdatingAccess = signal(false);
    readonly accessError = signal<string | null>(null);

    @ViewChild('doneButton', { read: ElementRef }) doneButtonRef?: ElementRef<HTMLButtonElement>;

    ngOnInit(): void {
        this.dialogRef.addPanelClass('cd-ui-dialog');
        this.loadDocumentUsers();
        this.searchSubscription = this.shareForm.controls.email.valueChanges
            .pipe(
                debounceTime(300),
                distinctUntilChanged(),
                switchMap((email) => {
                    if (!email || email.trim().length === 0) {
                        return of([]);
                    }
                    this.isSearching.set(true);
                    return this.usersService.searchUsers(email).catch(() => [] as User[]);
                }),
            )
            .subscribe((users) => {
                this.suggestedUsers.set(users);
                this.isSearching.set(false);
            });
    }

    ngOnDestroy(): void {
        this.searchSubscription?.unsubscribe();
    }

    async loadDocumentUsers(): Promise<void> {
        this.isLoadingUsers.set(true);
        this.usersError.set(null);
        try {
            const users = await this.shareService.getDocumentUsers(this.data.document.id);
            this.documentUsers.set(users);
        } catch (err) {
            this.usersError.set(extractErrorMessage(err, 'Failed to load document users'));
        } finally {
            this.isLoadingUsers.set(false);
        }
    }

    private setUserPending(id: string, pending: boolean): void {
        this.pendingUsers.update((current) => {
            const next = new Set(current);
            if (pending) next.add(id);
            else next.delete(id);
            return next;
        });
    }

    private waitForSelectPanelDetach(panel?: HTMLElement): Promise<void> {
        if (!panel?.isConnected) return Promise.resolve();
        // MatSelect closes logically before its exit animation removes the overlay.
        // The exiting backdrop still catches input, so a fast HTTP acknowledgement
        // must not make the same control actionable until the panel is detached.
        return new Promise<void>((resolve) => {
            const finishIfDetached = () => {
                if (panel.isConnected) return;
                observer.disconnect();
                resolve();
            };
            const observer = new MutationObserver(finishIfDetached);
            observer.observe(panel.ownerDocument, { childList: true, subtree: true });
            finishIfDetached();
        });
    }

    async changeUserPermission(
        docUser: DocPermissionUser,
        newPermission: Permission,
        source?: MatSelect,
    ): Promise<void> {
        const previous = this.documentUsers().find((user) => user.id === docUser.id);
        if (
            !this.data.isOwner ||
            !previous ||
            this.isSharing() ||
            this.pendingUsers().has(docUser.id)
        ) {
            if (previous) source?.writeValue(previous.permission);
            return;
        }
        // Capture the public panel reference before Material handles selection closure.
        const closingPanel = source?.panelOpen ? source.panel?.nativeElement : undefined;
        // Keep the select aligned with acknowledged permissions while a request is pending.
        source?.writeValue(previous.permission);
        if (previous.permission === newPermission) return;
        this.setUserPending(docUser.id, true);
        try {
            await this.shareService.shareViaEmail({
                docId: this.data.document.id,
                email: docUser.user.email,
                permission: newPermission,
            });
            this.documentUsers.update((users) =>
                users.map((u) => (u.id === docUser.id ? { ...u, permission: newPermission } : u)),
            );
            source?.writeValue(newPermission);
            this.notifier.showSuccess(SHARE_PANEL_CONSTANTS.permissionUpdateSuccess);
        } catch (err) {
            this.notifier.showError(extractErrorMessage(err, 'Failed to update permission'));
            source?.writeValue(previous.permission);
        } finally {
            await this.waitForSelectPanelDetach(closingPanel);
            this.setUserPending(docUser.id, false);
        }
    }

    revokeUserAccess(docUser: DocPermissionUser, event?: Event): void {
        const trigger =
            event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : undefined;
        if (!this.data.isOwner || this.isSharing() || this.pendingUsers().has(docUser.id)) return;
        this.setUserPending(docUser.id, true);
        const dialogRef = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(
            ConfirmDialog,
            {
                data: {
                    title: SHARE_PANEL_CONSTANTS.revokeConfirmTitle,
                    message: SHARE_PANEL_CONSTANTS.revokeConfirmMsg,
                    confirmLabel: 'Revoke',
                    cancelLabel: 'Cancel',
                },
                panelClass: ['cd-ui-dialog', 'cd-ui-permission-confirm'],
                autoFocus: '.confirm-cancel',
                width: '400px',
                maxWidth: '90vw',
            },
        );

        dialogRef.afterClosed().subscribe(async (confirmed) => {
            let removed = false;
            try {
                if (confirmed) {
                    await this.shareService.removePermission(
                        this.data.document.id,
                        docUser.user.id,
                    );
                    this.documentUsers.update((users) => users.filter((u) => u.id !== docUser.id));
                    removed = true;
                    this.notifier.showSuccess(SHARE_PANEL_CONSTANTS.revokeSuccess);
                }
            } catch (err) {
                this.notifier.showError(extractErrorMessage(err, 'Failed to revoke access'));
            } finally {
                this.setUserPending(docUser.id, false);
                setTimeout(() => {
                    if (removed) this.doneButtonRef?.nativeElement.focus();
                    else trigger?.focus();
                });
            }
        });
    }

    async onShareSubmit(): Promise<void> {
        if (
            !this.data.isOwner ||
            this.shareForm.invalid ||
            this.isSharing() ||
            this.isLoadingUsers() ||
            this.pendingUsers().size
        )
            return;

        const invite = this.shareForm.getRawValue();
        this.isSharing.set(true);
        this.shareError.set(null);
        // Keep the submitted address and role stable until acknowledgment. A
        // successful reset must not discard text typed during an in-flight invite.
        this.shareForm.disable({ emitEvent: false });

        try {
            await this.shareService.shareViaEmail({
                docId: this.data.document.id,
                email: invite.email,
                permission: invite.permission,
            });
            this.shareForm.controls.email.reset();
            this.notifier.showSuccess(SHARE_PANEL_CONSTANTS.inviteSuccess);
            await this.loadDocumentUsers();
        } catch (err) {
            this.shareError.set(extractErrorMessage(err, 'Failed to share document'));
        } finally {
            this.shareForm.enable({ emitEvent: false });
            this.isSharing.set(false);
        }
    }

    async onPublicAccessChange(
        newAccess: Permission | 'RESTRICTED',
        source?: MatSelect,
    ): Promise<void> {
        const closingPanel = source?.panelOpen ? source.panel?.nativeElement : undefined;
        source?.writeValue(this.publicAccess() || 'RESTRICTED');
        if (!this.data.isOwner || this.isUpdatingAccess()) return;
        const payloadAccess = newAccess === 'RESTRICTED' ? null : newAccess;
        if (payloadAccess === this.publicAccess()) return;

        this.isUpdatingAccess.set(true);
        this.accessError.set(null);

        try {
            const updatedDoc = await this.shareService.updatePublicAccess(this.data.document.id, {
                publicAccess: payloadAccess,
            });
            this.publicAccess.set(updatedDoc.publicAccess);
            source?.writeValue(updatedDoc.publicAccess || 'RESTRICTED');
            // Optionally, update the reference data so the parent component gets the new state
            this.data.document.publicAccess = updatedDoc.publicAccess;
        } catch (err) {
            this.accessError.set(extractErrorMessage(err, 'Failed to update general access'));
            // Revert on failure by re-setting to previous value
            this.publicAccess.set(this.data.document.publicAccess);
            source?.writeValue(this.data.document.publicAccess || 'RESTRICTED');
        } finally {
            await this.waitForSelectPanelDetach(closingPanel);
            this.isUpdatingAccess.set(false);
        }
    }
}
