import { AiTone } from '../../core/models/ai.model';
import { COLLAB_AI_NAME } from '../../core/constants/collab-ai-brand';

export const AI_SIDEBAR_CONSTANTS = {
    title: COLLAB_AI_NAME,
    floatingLabel: `Floating ${COLLAB_AI_NAME} Assistant`,
    restoreLabel: `Restore ${COLLAB_AI_NAME} Assistant`,
    promptLabel: `Message ${COLLAB_AI_NAME}`,
    chatPlaceholder: 'Ask about your document…',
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
    welcomeMessage:
        '**Work with your draft.**\n\nAsk a question about this document, or use **Tools** to summarize, rewrite, or polish your writing.',
};
