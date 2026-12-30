import {
    Component,
    computed,
    ElementRef,
    input,
    output,
    signal,
    viewChildren,
} from '@angular/core';
import { LucideChevronRight, LucideArrowUpRight, LucideCheck } from '@lucide/angular';
import type { Permission } from '../../../core/models/doc.model';
import { normalWord, PROOF } from '../editor-preview/merge-copy';

const TOPICS = [
    {
        id: 'write',
        number: '01',
        title: 'Write together',
        summary: 'Two independent edits, one result',
    },
    {
        id: 'access',
        number: '02',
        title: 'Choose who edits',
        summary: 'See the three access levels',
    },
    {
        id: 'return',
        number: '03',
        title: 'Pick up the thread',
        summary: 'Return to the same draft',
    },
] as const;
type Topic = (typeof TOPICS)[number]['id'];
type NotebookState = 'preview' | 'loading' | 'ready' | 'error';

const ROLES: readonly { id: Permission; label: string; description: string }[] = [
    { id: 'OWNER', label: 'Owner', description: 'Read, edit and manage access' },
    { id: 'EDITOR', label: 'Editor', description: 'Read and edit the document' },
    { id: 'VIEWER', label: 'Viewer', description: 'Read the document without editing' },
];

@Component({
    selector: 'app-login-feature-deck',
    standalone: true,
    imports: [LucideChevronRight, LucideArrowUpRight, LucideCheck],
    templateUrl: './feature-deck.html',
    styleUrl: './feature-deck.scss',
})
export class LoginFeatureDeck {
    // The real local replicas and document name remain owned by the notebook.
    readonly term = input.required<string>();
    readonly documentName = input.required<string>();
    readonly merged = input.required<boolean>();
    readonly proof = input<string>(PROOF.original);
    readonly mergePending = input(false);
    readonly notebookState = input<NotebookState>('preview');
    readonly proposedWord = computed(() => normalWord(this.term()));
    readonly lineChanged = computed(() => this.proof() === PROOF.changed);
    readonly canMerge = computed(
        () =>
            !this.merged() &&
            this.proof() === PROOF.original &&
            !!this.proposedWord() &&
            !this.mergePending(),
    );

    readonly topics = TOPICS;
    readonly roles = ROLES;
    readonly activeTopic = signal<Topic>('write');
    private readonly tabs = viewChildren<ElementRef<HTMLButtonElement>>('featureTab');
    readonly selectedRole = signal<Permission>('OWNER');
    readonly roleDraft = signal<string>(PROOF.original);
    readonly roleCanEdit = computed(() => this.selectedRole() !== 'VIEWER');
    readonly roleCanManage = computed(() => this.selectedRole() === 'OWNER');
    readonly roleDescription = computed(
        () => this.roles.find((role) => role.id === this.selectedRole())?.description ?? '',
    );
    readonly notebookStatus = computed(() => {
        switch (this.notebookState()) {
            case 'ready':
                return 'Notebook open';
            case 'loading':
                return 'Opening notebook…';
            case 'error':
                return 'Notebook unavailable. Try again.';
            default:
                return 'Notebook not opened';
        }
    });

    readonly openNotebook = output<void>();
    readonly mergeRevisions = output<void>();
    readonly renameNotebook = output<string>();

    selectTopic(topic: Topic): void {
        this.activeTopic.set(topic);
    }

    onTopicKey(event: KeyboardEvent, index: number): void {
        let next: number;
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowRight':
                next = (index + 1) % this.topics.length;
                break;
            case 'ArrowUp':
            case 'ArrowLeft':
                next = (index - 1 + this.topics.length) % this.topics.length;
                break;
            case 'Home':
                next = 0;
                break;
            case 'End':
                next = this.topics.length - 1;
                break;
            default:
                return;
        }
        event.preventDefault();
        this.selectTopic(this.topics[next].id);
        this.tabs()[next]?.nativeElement.focus();
    }

    updateRoleDraft(value: string): void {
        if (this.roleCanEdit()) this.roleDraft.set(value.slice(0, 160));
    }

    updateNotebookName(value: string): void {
        this.renameNotebook.emit(value.slice(0, 38));
    }
}
