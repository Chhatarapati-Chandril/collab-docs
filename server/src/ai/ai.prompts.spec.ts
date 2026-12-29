import { Document } from '@prisma/client';
import { AiActionType, AiSummaryFormat, AiTone } from './ai.constants';
import { buildActionPrompt, buildChatPrompt } from './ai.prompts';

const doc = { title: 'Fixture plan' } as Document;
const docId = '0b9d2b46-7ab5-4d8f-882f-2492d4c265cd';

describe('AI prompt boundaries', () => {
    it('includes the generation request and bounds existing context', () => {
        const prompt = buildActionPrompt(doc, {
            docId,
            action: AiActionType.GENERATE,
            prompt: 'draft a plan',
            documentContent: 'A'.repeat(3000) + 'TRUNCATED',
        });
        expect(prompt.contents).toContain('Fixture plan');
        expect(prompt.contents).toContain('draft a plan');
        expect(prompt.contents).not.toContain('TRUNCATED');
        expect(prompt.systemInstruction).toContain('Return ONLY');
    });

    it('continues from the latest context rather than its beginning', () => {
        const prompt = buildActionPrompt(doc, {
            docId,
            action: AiActionType.CONTINUE,
            documentContent: 'OMIT ME' + 'C'.repeat(4000) + 'ending text',
        });
        expect(prompt.contents).toContain('ending text');
        expect(prompt.contents).not.toContain('OMIT ME');
    });

    it('summarizes the selection rather than unrelated document text', () => {
        const prompt = buildActionPrompt(doc, {
            docId,
            action: AiActionType.SUMMARIZE,
            selectedText: 'Selected material',
            documentContent: 'Unrelated private text',
            summaryFormat: AiSummaryFormat.EXECUTIVE,
        });
        expect(prompt.contents).toContain('Selected material');
        expect(prompt.contents).not.toContain('Unrelated private text');
        expect(prompt.systemInstruction).toContain(AiSummaryFormat.EXECUTIVE);
    });

    it('passes requested language and tone to their respective instructions', () => {
        const translate = buildActionPrompt(doc, {
            docId,
            action: AiActionType.TRANSLATE,
            selectedText: 'hello',
            targetLanguage: 'Hindi',
        });
        const tone = buildActionPrompt(doc, {
            docId,
            action: AiActionType.CHANGE_TONE,
            selectedText: 'hello',
            tone: AiTone.FORMAL,
        });
        expect(translate.systemInstruction).toContain('Hindi');
        expect(tone.systemInstruction).toContain(AiTone.FORMAL);
        expect(translate.contents).toContain('hello');
        expect(tone.contents).toContain('hello');
    });

    it('keeps chat history roles and final question, with context only in first user message', () => {
        const prompt = buildChatPrompt(doc, {
            docId,
            message: 'next question',
            selectedText: 'current selection',
            documentContent: 'document contents',
            history: [
                { role: 'user', content: 'old question' },
                { role: 'model', content: 'old answer' },
            ],
        });
        if (typeof prompt.contents === 'string')
            throw new Error('Expected structured chat history');
        expect(prompt.contents.map((entry) => entry.role)).toEqual(['user', 'model', 'user']);
        expect(prompt.contents[0].parts?.[0]?.text).toContain('current selection');
        expect(prompt.contents[1].parts?.[0]?.text).toBe('old answer');
        expect(prompt.contents[2].parts?.[0]?.text).toBe('next question');
        expect(JSON.stringify(prompt.contents)).toContain('old question');
        expect(JSON.stringify(prompt.contents)).toContain('document contents');
    });

    it('bounds chat document context and includes a first-turn question', () => {
        const prompt = buildChatPrompt(doc, {
            docId,
            message: 'new question',
            documentContent: 'X'.repeat(30000) + 'TRUNCATED',
        });
        expect(JSON.stringify(prompt.contents)).toContain('new question');
        expect(JSON.stringify(prompt.contents)).not.toContain('TRUNCATED');
    });
});
