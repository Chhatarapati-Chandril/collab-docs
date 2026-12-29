import { Component } from '@angular/core';

/** The original CollabDocs stacked-page mark, shared across entry and workspace. */
@Component({
    selector: 'app-brand-mark',
    standalone: true,
    template: `
        <svg viewBox="0 0 32 30" aria-hidden="true">
            <path
                d="m2 6 12 4 14-8-1 5-13 8L1 11Zm-1 9 13 4 13-8-1 5-12 7-14-4Zm0 7 13 4 12-7-1 5-11 6-14-4Z"
                fill="currentColor"
            />
        </svg>
    `,
    styles: `
        :host {
            display: block;
            width: 28px;
            height: 28px;
            flex: none;
        }
        svg {
            display: block;
            width: 100%;
            height: 100%;
        }
    `,
})
export class BrandMark {}
