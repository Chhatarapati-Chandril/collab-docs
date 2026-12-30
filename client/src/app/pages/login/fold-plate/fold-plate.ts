import {
    afterNextRender,
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    DestroyRef,
    inject,
    input,
    output,
    signal,
} from '@angular/core';
import { paperLeaves } from './paper-geometry';
import { PROOF } from '../editor-preview/merge-copy';

const REST = 92;
const FOLDED = 20;
const TRAVEL_MS = 920;

// A finite gesture, not a render loop. Smoothstep gives the binding a quiet start
// and stop; at most 29 distinct geometry samples are drawn on any one gesture.
export function foldSample(from: number, to: number, elapsedMs: number) {
    const t = Math.min(1, Math.max(0, Math.floor((elapsedMs / TRAVEL_MS) * 28) / 28));
    return Math.round(from + (to - from) * t * t * (3 - 2 * t));
}

@Component({
    selector: 'app-fold-plate',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './fold-plate.html',
    styleUrl: './fold-plate.scss',
})
export class FoldPlate {
    readonly proof = input<string>(PROOF.original);
    readonly loading = input(false);
    readonly merge = output<void>();
    readonly words = PROOF;
    readonly term = input('old');
    readonly wordMeasure = computed(() => Math.max(2, Math.min(9, this.term().length + 0.5)));
    readonly expected = input<string>(PROOF.merged);
    readonly amend = output<string>();
    readonly name = input('Working draft');
    readonly open = signal(REST);
    readonly destination = signal(REST);
    readonly leaves = computed(() => paperLeaves(this.open()));
    readonly motionPaused = signal(false);
    readonly canDrift = computed(
        () =>
            this.open() === REST &&
            this.destination() === REST &&
            this.proof() !== this.expected() &&
            !this.loading(),
    );
    private media?: MediaQueryList;
    private frame?: number;

    constructor() {
        let previouslyMerged = false;
        effect(() => {
            const merged = this.proof() === this.expected();
            if (merged !== previouslyMerged) {
                const next = merged ? FOLDED : REST;
                if (!this.media || this.media.matches) this.setPose(next);
                else this.animate(this.open(), next);
            }
            previouslyMerged = merged;
        });
        const destroy = inject(DestroyRef);
        afterNextRender(() => {
            this.media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
            const settle = () => {
                if (this.media?.matches) this.setPose(this.destination());
            };
            this.media?.addEventListener('change', settle);
            destroy.onDestroy(() => this.media?.removeEventListener('change', settle));
        });
        destroy.onDestroy(() => this.stop());
    }

    setPose(value: number) {
        this.stop();
        this.destination.set(value);
        this.open.set(value);
    }

    toggleMotion() {
        this.motionPaused.update((paused) => !paused);
    }

    turn() {
        const next = this.destination() >= (REST + FOLDED) / 2 ? FOLDED : REST;
        if (!this.media || this.media.matches) this.setPose(next);
        else this.animate(this.open(), next);
    }

    private animate(from: number, to: number) {
        this.stop();
        this.destination.set(to);
        this.open.set(from);
        const start = performance.now();
        const draw = (now: number) => {
            const elapsed = now - start;
            this.open.set(foldSample(from, to, elapsed));
            if (elapsed < TRAVEL_MS) this.frame = requestAnimationFrame(draw);
            else this.frame = undefined;
        };
        this.frame = requestAnimationFrame(draw);
    }

    private stop() {
        if (this.frame !== undefined) cancelAnimationFrame(this.frame);
        this.frame = undefined;
    }
}
