import { AiActionType, AiTone } from '../../core/models/ai.model';

export const GEMINI_WORKSPACE_CONSTANTS = {
    title: 'Gemini Workspace',
    promptPlaceholder: 'Ask about your document…',
    suggestedStarters: [
        {
            title: 'Summarize the draft',
            detail: 'Find the key ideas.',
            prompt: 'Please provide a clear, structured summary of this document with key takeaways.',
        },
        {
            title: 'Polish the writing',
            detail: 'Tighten the language.',
            prompt: 'Review the text and improve vocabulary, flow, and sentence variety while preserving meaning.',
        },
        {
            title: 'Proofread',
            detail: 'Check grammar and spelling.',
            prompt: 'Proofread this document and correct all grammar, spelling, punctuation, and typos.',
        },
        {
            title: 'Continue writing',
            detail: 'Draft the next passage.',
            prompt: 'Continue writing naturally from where the document leaves off, matching the existing style.',
        },
    ],
    tools: [
        { label: 'Summarize document', action: AiActionType.SUMMARIZE },
        { label: 'Continue writing', action: AiActionType.CONTINUE },
        { label: 'Improve writing', action: AiActionType.IMPROVE },
        { label: 'Fix grammar & spelling', action: AiActionType.FIX_GRAMMAR },
        { label: 'Rewrite text', action: AiActionType.REWRITE },
        { label: 'Expand text', action: AiActionType.EXPAND },
        { label: 'Shorten text', action: AiActionType.SHORTEN },
        { label: 'Explain concepts', action: AiActionType.EXPLAIN },
    ],
    tones: [
        AiTone.PROFESSIONAL,
        AiTone.CASUAL,
        AiTone.FORMAL,
        AiTone.FRIENDLY,
        AiTone.ACADEMIC,
        AiTone.PERSUASIVE,
        AiTone.CONCISE,
    ],
    languages: [
        'Spanish',
        'French',
        'German',
        'Italian',
        'Portuguese',
        'Hindi',
        'Japanese',
        'Chinese (Simplified)',
    ],
};
