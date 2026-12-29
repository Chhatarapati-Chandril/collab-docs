import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { paperLeaves } from './paper-geometry';
@Component({
    selector: 'app-fold-plate',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './fold-plate.html',
    styleUrl: './fold-plate.scss',
})
export class FoldPlate {
    readonly open = signal(92);
    readonly leaves = computed(() => paperLeaves(this.open()));
}
