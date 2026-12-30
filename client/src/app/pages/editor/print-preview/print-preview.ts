import {
    AfterViewInit,
    Component,
    ElementRef,
    OnDestroy,
    ViewChild,
    ViewEncapsulation,
    effect,
    inject,
    signal,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import Quill from 'quill';
import { PrintSnapshot } from './print-snapshot';

export interface PrintPreviewData {
    title: string;
    // Clear this reference on close so an old dialog doesn't retain document data.
    snapshot: PrintSnapshot | null;
    // Checked continuously, at the print action, and in beforeprint.
    authorized: () => boolean;
}

@Component({
    selector: 'app-print-preview',
    imports: [MatDialogModule, MatButtonModule, MatIconModule],
    templateUrl: './print-preview.html',
    styleUrl: './print-preview.scss',
    // All stylesheet selectors are feature-prefixed. Print media needs to
    // reach Material's overlay ancestors, outside this component's DOM.
    encapsulation: ViewEncapsulation.None,
})
export class PrintPreview implements AfterViewInit, OnDestroy {
    private readonly dialog = inject(MatDialogRef<PrintPreview>);
    readonly data = inject<PrintPreviewData>(MAT_DIALOG_DATA);
    readonly ready = signal(false);
    readonly invalidated = signal(false);
    readonly failed = signal(false);
    readonly printFailed = signal(false);
    readonly failedImages = signal(0);
    readonly replacedMedia = this.data.snapshot?.replacedMedia ?? 0;
    readonly omittedFormats = this.data.snapshot?.omittedFormats ?? 0;

    @ViewChild('printHost', { static: true }) private host!: ElementRef<HTMLElement>;
    private preview: Quill | null = null;
    private pageStyle: HTMLStyleElement | null = null;

    private readonly beforePrint = (): void => {
        if (!this.data.authorized() || this.invalidated()) this.invalidate();
        else if (!this.ready() || this.failed()) {
            // A direct browser shortcut can be used while the snapshot is
            // preparing. Drop partial preview content before native print.
            this.invalidate();
        }
    };

    constructor() {
        effect(() => {
            if (!this.data.authorized() && !this.invalidated()) this.invalidate();
        });
        window.addEventListener('beforeprint', this.beforePrint);
    }

    ngAfterViewInit(): void {
        if (!this.data.authorized() || !this.data.snapshot || this.invalidated()) {
            this.invalidate();
            return;
        }
        try {
            // No Yjs/awareness binding, no external providers, and no toolbar.
            // The widget renders a private, local snapshot of the source Delta.
            this.preview = new Quill(this.host.nativeElement, {
                readOnly: true,
                modules: { toolbar: false, history: { userOnly: true } },
            });
            this.preview.setContents(this.data.snapshot.contents, 'silent');
            this.preview.disable();

            // Links remain styled in the PDF but cannot navigate the SPA while
            // the read-only preview dialog is active.
            for (const anchor of this.preview.root.querySelectorAll('a')) {
                anchor.tabIndex = -1;
                anchor.addEventListener('click', (event) => event.preventDefault());
            }
            // Chromium doesn't reliably apply named pages to nested CDK
            // overlays. Install a static print rule only during this dialog's
            // lifetime, and remove it synchronously on invalidation/close.
            this.pageStyle = document.createElement('style');
            this.pageStyle.setAttribute('data-collabdocs-preview-page', '');
            this.pageStyle.textContent = '@page { size: A4 portrait; margin: 40pt; }';
            document.head.append(this.pageStyle);

            // The preview instance now owns the rendered copy.
            this.data.snapshot = null;
            void this.waitForLocalImages();
        } catch {
            this.failed.set(true);
            this.clearSnapshot();
        }
    }

    private async waitForLocalImages(): Promise<void> {
        const images = [...(this.preview?.root.querySelectorAll('img') ?? [])];
        const decoded = await Promise.all(images.map((img) => this.decodeImage(img)));
        if (this.invalidated()) return;
        for (const [index, ok] of decoded.entries()) {
            if (!ok) {
                images[index].replaceWith(document.createTextNode('[Image could not be rendered]'));
                this.failedImages.update((value) => value + 1);
            }
        }
        if (!this.invalidated() && this.data.authorized()) this.ready.set(true);
        else this.invalidate();
    }

    private async decodeImage(img: HTMLImageElement): Promise<boolean> {
        if (img.complete) return img.naturalWidth > 0;
        const timeoutMs = 2000;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                img.decode().then(
                    () => img.naturalWidth > 0,
                    () => false,
                ),
                new Promise<boolean>((resolve) => {
                    timeout = setTimeout(() => resolve(false), timeoutMs);
                }),
            ]);
        } catch {
            return false;
        } finally {
            if (timeout !== undefined) clearTimeout(timeout);
        }
    }

    onPrint(): void {
        // Role loss or maintenance can occur between rendering and click.
        if (!this.data.authorized() || this.invalidated()) {
            this.invalidate();
            return;
        }
        if (!this.ready() || this.failed()) return;
        this.printFailed.set(false);
        try {
            window.print();
        } catch {
            this.printFailed.set(true);
        }
    }

    close(): void {
        this.invalidate();
    }

    invalidate(): void {
        if (this.invalidated()) return;
        this.invalidated.set(true);
        this.clearSnapshot();
        this.dialog.close();
    }

    private clearSnapshot(): void {
        this.data.snapshot = null;
        this.data.title = '';
        this.pageStyle?.remove();
        this.pageStyle = null;
        // Clearing immediately instead of waiting for Angular's exit animation
        // ensures invalidated preview content is not left in the overlay DOM.
        this.preview?.root.replaceChildren();
        this.preview = null;
    }

    ngOnDestroy(): void {
        window.removeEventListener('beforeprint', this.beforePrint);
        this.invalidated.set(true);
        this.clearSnapshot();
    }
}
