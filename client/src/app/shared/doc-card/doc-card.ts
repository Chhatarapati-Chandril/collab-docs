import { Component, EventEmitter, Input, Output } from '@angular/core';
import {
    LucideFileText,
    LucideEllipsisVertical,
    LucideImage,
    LucidePencil,
    LucideShare2,
    LucideCopy,
    LucideTrash2,
} from '@lucide/angular';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { Document } from '../../core/models/doc.model';
import { RelativeTimePipe } from '../pipes/relative-time.pipe';
import { DatePipe } from '@angular/common';
import { getColorForId } from '../utils/avatar.util';
import { StableMenuFocus } from '../directives/stable-menu-focus';

export type DocCardPendingAction = 'copy' | 'delete' | 'confirm-delete';

@Component({
    selector: 'app-doc-card',
    standalone: true,
    imports: [
        MatButtonModule,
        MatMenuModule,
        StableMenuFocus,
        RelativeTimePipe,
        DatePipe,
        LucideFileText,
        LucideEllipsisVertical,
        LucideImage,
        LucidePencil,
        LucideShare2,
        LucideCopy,
        LucideTrash2,
    ],
    templateUrl: './doc-card.html',
    styleUrl: './doc-card.scss',
})
export class DocCard {
    @Input({ required: true }) document!: Document;
    @Input() isOwner = false;
    @Input() viewMode: 'grid' | 'list' = 'grid';
    @Input() pendingAction: DocCardPendingAction | null = null;

    get pendingLabel(): string | null {
        return this.pendingAction === 'copy'
            ? 'Copying…'
            : this.pendingAction === 'delete'
              ? 'Deleting…'
              : null;
    }

    @Output() open = new EventEmitter<string>();
    @Output() rename = new EventEmitter<Document>();
    @Output() share = new EventEmitter<Document>();
    @Output() copyDoc = new EventEmitter<string>();
    @Output() delete = new EventEmitter<string>();
    @Output() changeCover = new EventEmitter<Document>();

    readonly getColorForId = getColorForId;

    get canEditCover(): boolean {
        return this.isOwner || this.document?.permission === 'EDITOR';
    }

    get hasValidTitle(): boolean {
        const title = this.document?.title;
        return !!title && title.trim() !== '' && title.trim().toLowerCase() !== 'untitled document';
    }

    get watermarkChar(): string {
        return this.hasValidTitle ? this.document.title.trim().charAt(0).toUpperCase() : '';
    }
}
