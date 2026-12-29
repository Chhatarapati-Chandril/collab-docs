import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';
import { Collab } from '../../core/services/collab';
import { PresenceBar } from './presence-bar';

const docs: Y.Doc[] = [];
const peer = () => {
    const doc = new Y.Doc();
    docs.push(doc);
    return new Awareness(doc);
};

describe('Rendered collaborator presence', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        docs.splice(0).forEach((doc) => doc.destroy());
    });

    it('names collaborator avatars and renders contrast-safe foregrounds without changing their palette', async () => {
        const awareness = peer();
        const status = signal('connected');
        awareness.setLocalStateField('user', { name: 'Synthetic Collaborator', color: '#50c322' });
        TestBed.configureTestingModule({
            imports: [PresenceBar],
            providers: [{ provide: Collab, useValue: { status, getAwareness: () => awareness } }],
        });
        const f = TestBed.createComponent(PresenceBar);
        f.detectChanges();
        await f.whenStable();
        f.detectChanges();
        const el = f.nativeElement.querySelector('.avatar') as HTMLElement;
        expect(el.getAttribute('role')).toBe('img');
        expect(el.getAttribute('aria-label')).toBe('Synthetic Collaborator');
        expect(el.style.backgroundColor).toBe('rgb(80, 195, 34)');
        expect(el.style.color).toBe('rgb(0, 0, 0)');
        expect(el.textContent?.trim()).toBe('SC');
        awareness.setLocalStateField('user', {
            name: 'Anonymous peer',
            color: 'transparent',
            isAnonymous: true,
            avatarEmoji: '🌿',
        });
        f.detectChanges();
        expect(el.getAttribute('aria-label')).toBe('Anonymous peer');
        expect(el.style.backgroundColor).toBe('rgb(158, 158, 158)');
        expect(el.textContent?.trim()).toBe('🌿');
        status.set('disconnected');
        f.detectChanges();
        await f.whenStable();
        f.detectChanges();
        expect(f.nativeElement.querySelector('.avatar')).toBeNull();
    });
});
