import { Component, OnInit, inject, signal, computed } from '@angular/core';
import { Router } from '@angular/router';
import { take } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import {
    LucideLayoutGrid,
    LucideList,
    LucidePlus,
    LucideChevronDown,
    LucideFilePlus,
    LucideImage,
    LucideSearch,
    LucideX,
    LucideSearchX,
    LucideFileText,
} from '@lucide/angular';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { Docs } from '../../core/services/docs';
import { Document } from '../../core/models/doc.model';
import { DocCard, DocCardPendingAction } from '../../shared/doc-card/doc-card';
import { StableMenuFocus } from '../../shared/directives/stable-menu-focus';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { appLogger } from '../../core/utils/app-logger.util';
import { RenameDialog, RenameDialogData } from '../../shared/rename-dialog/rename-dialog';
import { ConfirmDialog, ConfirmDialogData } from '../../shared/confirm-dialog/confirm-dialog';
import { SharePanel, SharePanelData } from '../../shared/share-panel/share-panel';
import {
    CoverDialog,
    CoverDialogData,
    CoverDialogResult,
} from '../../shared/cover-dialog/cover-dialog';
import { MatDialog } from '@angular/material/dialog';
import { HOME_CONSTANTS } from './home.constants';

export type DocSort = 'updated' | 'created' | 'title';
export type DocFilter = 'all' | 'owned' | 'shared';
export type DocumentWithOwnership = Document & { isOwner: boolean };

@Component({
    selector: 'app-home',
    standalone: true,
    imports: [
        MatButtonModule,
        LucideLayoutGrid,
        LucideList,
        LucidePlus,
        LucideChevronDown,
        LucideFilePlus,
        LucideImage,
        LucideSearch,
        LucideX,
        LucideSearchX,
        LucideFileText,
        MatProgressSpinnerModule,
        MatButtonToggleModule,
        MatMenuModule,
        StableMenuFocus,
        MatSnackBarModule,
        DocCard,
    ],
    templateUrl: './home.html',
    styleUrl: './home.scss',
})
export class Home implements OnInit {
    private docsService = inject(Docs);
    private router = inject(Router);
    private dialog = inject(MatDialog);
    private snackBar = inject(MatSnackBar);

    readonly CONSTANTS = HOME_CONSTANTS;
    readonly creationState = signal<'choosing-cover' | 'creating' | null>(null);
    readonly pendingCardActions = signal(new Map<string, DocCardPendingAction>());

    isLoading = signal(true);
    readonly loadError = signal<string | null>(null);
    allDocuments = signal<DocumentWithOwnership[]>([]);
    filterSig = signal<DocFilter>('all');
    readonly search = signal('');
    readonly sort = signal<DocSort>('updated');
    readonly scopeCounts = computed(() => {
        const docs = this.allDocuments();
        const owned = docs.filter((doc) => doc.isOwner).length;
        return { all: docs.length, owned, shared: docs.length - owned };
    });
    viewModeSig = signal<'grid' | 'list'>('grid');

    constructor() {
        try {
            const savedMode = localStorage.getItem(HOME_CONSTANTS.viewModeKey);
            if (savedMode === 'list' || savedMode === 'grid') {
                this.viewModeSig.set(savedMode);
            }
        } catch (e) {
            appLogger.warn(`Failed to read view mode from localStorage: ${e}`);
        }
    }

    setViewMode(mode: 'grid' | 'list'): void {
        this.viewModeSig.set(mode);
        try {
            localStorage.setItem(HOME_CONSTANTS.viewModeKey, mode);
        } catch (e) {
            appLogger.warn(`Failed to save view mode to localStorage: ${e}`);
        }
    }

    filteredDocuments = computed(() => {
        const docs = this.allDocuments();
        const filter = this.filterSig();

        const query = this.search().trim().toLocaleLowerCase();
        const sort = this.sort();
        return docs
            .filter((doc) => {
                const inScope =
                    filter === 'all' || (filter === 'owned' ? doc.isOwner : !doc.isOwner);
                const owner = doc.isOwner ? 'Me' : (doc.owner?.displayName ?? '');
                return (
                    inScope &&
                    (!query ||
                        [doc.title || 'Untitled document', owner].some((value) =>
                            value.toLocaleLowerCase().includes(query),
                        ))
                );
            })
            .sort((a, b) => {
                if (sort === 'title') return a.title.localeCompare(b.title);
                const date = sort === 'created' ? 'createdAt' : 'updatedAt';
                return new Date(b[date]).getTime() - new Date(a[date]).getTime();
            });
    });

    ngOnInit(): void {
        this.loadDocuments();
    }

    async loadDocuments(): Promise<void> {
        this.isLoading.set(true);
        this.loadError.set(null);
        try {
            const res = await this.docsService.getDocuments();
            const owned = res.myDocuments.documents.map((d) => ({ ...d, isOwner: true }));
            const shared = res.sharedWithMe.documents.map((d) => ({ ...d, isOwner: false }));
            this.allDocuments.set([...owned, ...shared]);
        } catch (err) {
            this.loadError.set(extractErrorMessage(err, HOME_CONSTANTS.errorFetching));
            appLogger.error('Failed to load documents');
        } finally {
            this.isLoading.set(false);
        }
    }

    async onCreate(): Promise<void> {
        return this.onCreateBlank();
    }

    async onCreateBlank(): Promise<void> {
        if (this.creationState()) return;
        this.creationState.set('creating');
        await this.createDocument();
    }

    private async createDocument(
        payload?: Parameters<Docs['createDocument']>[0],
        failure = 'Failed to create document',
    ): Promise<void> {
        try {
            const doc = await this.docsService.createDocument(payload);
            try {
                const opened = await this.router.navigate(['/editor', doc.id]);
                if (!opened) this.showActionError('Document created, but could not open it');
            } catch {
                this.showActionError('Document created, but could not open it');
            }
        } catch {
            this.showActionError(failure);
        } finally {
            this.creationState.set(null);
        }
    }

    private showActionError(message: string): void {
        this.snackBar.open(message, 'Close', { duration: 3000, panelClass: 'error-snackbar' });
    }

    onCreateWithCover(): void {
        if (this.creationState()) return;
        this.creationState.set('choosing-cover');
        const dialogRef = this.dialog.open<CoverDialog, CoverDialogData, CoverDialogResult>(
            CoverDialog,
            {
                data: {
                    mode: 'create',
                    documentTitle: 'Untitled Document',
                },
                width: '880px',
                maxWidth: '92vw',
                panelClass: 'cover-dialog-panel',
            },
        );

        dialogRef
            .afterClosed()
            .pipe(take(1))
            .subscribe({
                next: async (result) => {
                    if (result?.action === 'apply' && result.coverImageUrl) {
                        this.creationState.set('creating');
                        await this.createDocument(
                            {
                                title: 'Untitled Document',
                                coverImageUrl: result.coverImageUrl,
                                coverPublicId: result.coverPublicId,
                                coverType: result.coverType,
                            },
                            'Failed to create document with cover',
                        );
                    } else {
                        this.creationState.set(null);
                    }
                },
                complete: () => {
                    if (this.creationState() === 'choosing-cover') this.creationState.set(null);
                },
            });
    }

    onChangeCover(doc: Document): void {
        const dialogRef = this.dialog.open<CoverDialog, CoverDialogData, CoverDialogResult>(
            CoverDialog,
            {
                data: {
                    mode: 'edit',
                    currentCoverImageUrl: doc.coverImageUrl,
                    currentCoverPublicId: doc.coverPublicId,
                    currentCoverType: doc.coverType,
                    documentTitle: doc.title,
                },
                width: '880px',
                maxWidth: '92vw',
                panelClass: 'cover-dialog-panel',
            },
        );

        dialogRef.afterClosed().subscribe(async (result) => {
            if (!result) return;

            if (result.action === 'apply' && result.coverImageUrl) {
                // Optimistic UI update
                const oldDoc: DocumentWithOwnership = {
                    ...doc,
                    isOwner: (doc as DocumentWithOwnership).isOwner ?? true,
                };
                this.allDocuments.update((docs) =>
                    docs.map((d) =>
                        d.id === doc.id
                            ? {
                                  ...d,
                                  coverImageUrl: result.coverImageUrl,
                                  coverPublicId: result.coverPublicId,
                                  coverType: result.coverType,
                              }
                            : d,
                    ),
                );

                try {
                    await this.docsService.setCover(doc.id, {
                        coverImageUrl: result.coverImageUrl,
                        coverPublicId: result.coverPublicId,
                        coverType: result.coverType,
                    });
                    this.snackBar.open('Document cover updated', undefined, {
                        duration: 2500,
                        panelClass: 'success-snackbar',
                    });
                } catch {
                    // Revert on error
                    this.allDocuments.update((docs) =>
                        docs.map((d) => (d.id === doc.id ? oldDoc : d)),
                    );
                    this.snackBar.open('Failed to update cover', 'Close', {
                        duration: 3000,
                        panelClass: 'error-snackbar',
                    });
                }
            } else if (result.action === 'remove') {
                const oldDoc: DocumentWithOwnership = {
                    ...doc,
                    isOwner: (doc as DocumentWithOwnership).isOwner ?? true,
                };
                this.allDocuments.update((docs) =>
                    docs.map((d) =>
                        d.id === doc.id
                            ? {
                                  ...d,
                                  coverImageUrl: null,
                                  coverPublicId: null,
                                  coverType: null,
                              }
                            : d,
                    ),
                );

                try {
                    await this.docsService.removeCover(doc.id);
                    this.snackBar.open('Document cover removed', undefined, {
                        duration: 2500,
                        panelClass: 'success-snackbar',
                    });
                } catch {
                    this.allDocuments.update((docs) =>
                        docs.map((d) => (d.id === doc.id ? oldDoc : d)),
                    );
                    this.snackBar.open('Failed to remove cover', 'Close', {
                        duration: 3000,
                        panelClass: 'error-snackbar',
                    });
                }
            }
        });
    }

    onOpen(id: string): void {
        this.router.navigate(['/editor', id]);
    }

    onRename(doc: Document): void {
        const dialogRef = this.dialog.open<RenameDialog, RenameDialogData, string>(RenameDialog, {
            data: { currentTitle: doc.title },
        });

        dialogRef.afterClosed().subscribe(async (newTitle) => {
            if (newTitle && newTitle !== doc.title) {
                // Optimistic UI Update
                this.allDocuments.update((docs) =>
                    docs.map((d) => (d.id === doc.id ? { ...d, title: newTitle } : d)),
                );

                try {
                    await this.docsService.updateDocument(doc.id, { title: newTitle });
                } catch {
                    // Revert on error
                    this.allDocuments.update((docs) =>
                        docs.map((d) => (d.id === doc.id ? { ...d, title: doc.title } : d)),
                    );
                }
            }
        });
    }

    onShare(doc: Document): void {
        this.dialog.open<SharePanel, SharePanelData>(SharePanel, {
            data: { document: doc, isOwner: (doc as DocumentWithOwnership).isOwner },
            width: '800px',
            maxWidth: '90vw',
        });
    }

    private setCardAction(id: string, action: DocCardPendingAction | null): void {
        this.pendingCardActions.update((actions) => {
            const next = new Map(actions);
            if (action) next.set(id, action);
            else next.delete(id);
            return next;
        });
    }

    async onCopy(id: string): Promise<void> {
        if (this.pendingCardActions().has(id)) return;
        this.setCardAction(id, 'copy');
        try {
            await this.docsService.copyDocument(id);
            void this.loadDocuments();
        } catch {
            this.showActionError('Failed to copy document');
        } finally {
            this.setCardAction(id, null);
        }
    }

    onDelete(id: string): void {
        if (this.pendingCardActions().has(id)) return;
        this.setCardAction(id, 'confirm-delete');
        const dialogRef = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(
            ConfirmDialog,
            { data: HOME_CONSTANTS.deleteDialog },
        );
        dialogRef
            .afterClosed()
            .pipe(take(1))
            .subscribe({
                next: async (confirmed) => {
                    if (!confirmed) {
                        this.setCardAction(id, null);
                        return;
                    }
                    this.setCardAction(id, 'delete');
                    try {
                        await this.docsService.deleteDocument(id);
                        void this.loadDocuments();
                    } catch {
                        this.showActionError('Failed to delete document');
                    } finally {
                        this.setCardAction(id, null);
                    }
                },
                complete: () => {
                    if (this.pendingCardActions().get(id) === 'confirm-delete')
                        this.setCardAction(id, null);
                },
            });
    }
}
