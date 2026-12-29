import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LoginEditorPreview } from './editor-preview';

describe('Ephemeral login editor demo', () => {
    let fixture: ComponentFixture<LoginEditorPreview>;
    let host: HTMLElement;
    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [LoginEditorPreview] });
        fixture = TestBed.createComponent(LoginEditorPreview);
        host = fixture.nativeElement as HTMLElement;
        fixture.detectChanges();
    });
    afterEach(() => TestBed.resetTestingModule());

    it('renames local document metadata without loading the editor or treating a blank name as saved text', () => {
        const component = fixture.componentInstance;
        component.rename('A'.repeat(45));
        fixture.detectChanges();
        expect(host.querySelector('#demo-heading')?.textContent).toContain('A'.repeat(38));
        expect(component.documentName()).toHaveLength(38);
        component.rename('  ');
        fixture.detectChanges();
        expect(host.querySelector('#demo-heading')?.textContent?.trim()).toBe('Untitled document');
        expect(component.state()).toBe('preview');
        expect(host.querySelector('.ql-editor')).toBeNull();
    });

    it('does not create an editor until asked, then merges a separate replica and resets', async () => {
        const component = fixture.componentInstance;
        expect(component.state()).toBe('preview');
        expect(host.querySelector('.ql-editor')).toBeNull();
        component.reset();
        component.addTeammateNote();
        const pending = component.activate();
        await component.activate(); // concurrent activation must not duplicate the editor
        await pending;
        fixture.detectChanges();
        expect(component.state()).toBe('ready');
        const editor = host.querySelector<HTMLElement>('.ql-editor')!;
        expect(editor.getAttribute('aria-label')).toBe('Sample document');
        expect(editor.textContent).toContain('A walk without a map');
        component.addTeammateNote();
        component.addTeammateNote();
        expect(editor.textContent?.match(/Meet at the old bookshop at nine/g)).toHaveLength(1);
        expect(component.teammateEdited()).toBe(true);
        component.reset();
        expect(editor.textContent).not.toContain('Meet at the old bookshop at nine');
        expect(editor.textContent).toContain('A walk without a map');
        expect(component.teammateEdited()).toBe(false);
        await component.activate();
        expect(host.querySelectorAll('.ql-editor')).toHaveLength(1);
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        expect(editor.dispatchEvent(drop)).toBe(false);
    });
    it('direct teammate action activates a local editor and merges exactly one note', async () => {
        const component = fixture.componentInstance;
        await component.tryTeammateEdit();
        fixture.detectChanges();
        expect(component.state()).toBe('ready');
        expect(host.querySelector('.ql-editor')?.textContent).toContain(
            'Meet at the old bookshop at nine',
        );
        expect(component.teammateEdited()).toBe(true);
    });
    it('ignores late library initialization after destruction', async () => {
        const pending = fixture.componentInstance.activate();
        fixture.destroy();
        await pending;
        expect(host.querySelector('.ql-editor')).toBeNull();
    });
});
