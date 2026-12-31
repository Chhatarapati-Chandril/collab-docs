import { Component } from '@angular/core';
import { LucideArrowUp, LucideArrowUpRight } from '@lucide/angular';
import { BrandMark } from '../../../shared/brand-mark/brand-mark';

const questions = [
    {
        title: 'Do I need an account?',
        answer: 'The playground works without an account. When you are ready to create or share your own documents, sign in with Google.',
    },
    {
        title: 'What happens to my playground edits?',
        answer: 'They stay in memory in this browser tab. Reloading or leaving the page discards them. The sample never saves to your account or the live collaboration service.',
    },
    {
        title: 'How do I write with someone else?',
        answer: 'Create a document, then invite someone by email or configure link access. Owners manage access; editors can edit and viewers can read.',
    },
    {
        title: 'Can AI help me draft or revise?',
        answer: 'The signed-in workspace includes the Collab AI writing assistant for drafting, rewriting and summarising. Requests can include your document context, so avoid sharing sensitive information with the assistant.',
    },
] as const;

@Component({
    selector: 'app-login-product-guide',
    standalone: true,
    imports: [BrandMark, LucideArrowUp, LucideArrowUpRight],
    templateUrl: './product-guide.html',
    styleUrl: './product-guide.scss',
})
export class LoginProductGuide {
    readonly questions = questions;
}
