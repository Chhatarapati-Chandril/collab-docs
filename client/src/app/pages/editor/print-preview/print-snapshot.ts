import { Delta } from 'quill';

export interface PrintSnapshot {
    readonly contents: Delta;
    readonly replacedMedia: number;
    readonly omittedFormats: number;
}

type Attributes = NonNullable<Delta['ops'][number]['attributes']>;

const BOOLEAN_FORMATS = new Set(['bold', 'italic', 'underline', 'strike', 'blockquote']);
const INLINE_COLOR = /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\)|transparent|[a-z]{1,24})$/i;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i;
// Do not decode unbounded embedded images merely to open a preview. Existing PDF
// download is independent and remains unchanged.
const MAX_INLINE_IMAGE_CHARS = 4 * 1024 * 1024;
const MAX_INLINE_IMAGES_CHARS = 12 * 1024 * 1024;

function safeLink(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    try {
        return ['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(value).protocol);
    } catch {
        return false;
    }
}

function supportedAttribute(key: string, value: unknown): boolean {
    if (BOOLEAN_FORMATS.has(key)) return value === true;
    switch (key) {
        case 'header':
            return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6;
        case 'indent':
            return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8;
        case 'list':
            return (
                typeof value === 'string' &&
                ['ordered', 'bullet', 'checked', 'unchecked'].includes(value)
            );
        case 'align':
            return typeof value === 'string' && ['center', 'right', 'justify'].includes(value);
        case 'script':
            return value === 'sub' || value === 'super';
        case 'direction':
            return value === 'rtl';
        case 'font':
            return value === 'serif' || value === 'monospace';
        case 'size':
            return typeof value === 'string' && ['small', 'large', 'huge'].includes(value);
        case 'code-block':
            return (
                value === true || (typeof value === 'string' && /^[a-z0-9-]{1,24}$/i.test(value))
            );
        case 'color':
        case 'background':
            return typeof value === 'string' && INLINE_COLOR.test(value);
        case 'link':
            return safeLink(value);
        case 'width':
        case 'height':
            return (
                (typeof value === 'string' || typeof value === 'number') &&
                /^\d{1,4}$/.test(String(value)) &&
                Number(value) > 0
            );
        default:
            return false;
    }
}

/**
 * Create a standalone, non-binding print Delta. Never serialize to or reparse
 * HTML. Remote media, SVG and active embeds aren't loaded by preview, even for
 * valid document content. The source Delta and Yjs document remain untouched.
 */
export function createPrintSnapshot(source: Delta): PrintSnapshot {
    const contents = new Delta();
    let replacedMedia = 0;
    let omittedFormats = 0;
    let imageChars = 0;
    for (const op of source.ops) {
        const attributes: Attributes = {};
        for (const [key, value] of Object.entries(op.attributes ?? {})) {
            if (supportedAttribute(key, value)) attributes[key] = value;
            else omittedFormats++;
        }
        if (typeof op.insert === 'string') {
            contents.insert(op.insert, attributes);
            continue;
        }
        const embed = op.insert;
        // Only actual inserts belong to a complete document Delta.
        if (!embed || typeof embed !== 'object') continue;
        const image = embed['image'];
        if (
            typeof image === 'string' &&
            image.length <= MAX_INLINE_IMAGE_CHARS &&
            imageChars + image.length <= MAX_INLINE_IMAGES_CHARS &&
            DATA_IMAGE.test(image)
        ) {
            imageChars += image.length;
            contents.insert({ image }, attributes);
            continue;
        }
        replacedMedia++;
        // Never include an untrusted URL in a placeholder (it may contain a
        // signed token), and never instantiate a video/iframe/custom blot.
        contents.insert(
            'video' in embed
                ? '[Video not shown in print preview]'
                : '[Media not shown in print preview]',
        );
    }
    return { contents, replacedMedia, omittedFormats };
}
