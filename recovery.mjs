// Only SillyTavern's auto-parsed scene_prep text is eligible, never native reasoning.
function completePost(raw) {
    if (typeof raw !== 'string') return false;
    const text = raw.trim();
    const start = text.indexOf('<infoblock>');
    if (start < 200 || start !== text.lastIndexOf('<infoblock>') ||
        !text.endsWith('</infoblock>') || text.indexOf('</infoblock>') !== text.length - '</infoblock>'.length) return false;

    const prose = text.slice(0, start);
    if (/<[^>]*>|^\s*(?:[-*]\s+|\d+[.)]\s+)|(?:Progression|\bCheck|Target Length|STOP|Проверка|План)\s*:/im.test(prose)) return false;
    if (prose.trim().split(/\n+/).filter(line => line.trim().length > 20).length < 2) return false;

    const block = text.slice(start);
    const stack = [];
    const sections = ['user_stats', 'user_horny', 'general_stats', 'char_stats', 'char_horny'];
    let last = -1;
    const found = new Set();
    for (const [, close, tag] of block.matchAll(/<(\/?)([a-z_]+)>/g)) {
        if (close) {
            if (stack.pop() !== tag) return false;
            continue;
        }
        if (stack.length === 1) {
            const index = sections.indexOf(tag);
            if (index <= last) return false;
            last = index;
            found.add(tag);
        }
        if (stack.length === 2) found.add(stack[1] + '/' + tag);
        stack.push(tag);
    }
    return !stack.length && (!found.has('char_horny') || found.has('char_stats')) &&
        ['user_stats/basic_info', 'user_stats/outfit', 'general_stats/location',
            'general_stats/date', 'general_stats/time'].every(key => found.has(key));
}

// Require explicit OOC markers on both sides of the same exchange.
const oocStart = /^\s*(?:\*\*)?[OoОо]{2}[CcСс](?:\*\*)?\s*[:：](?:\*\*)?\s*/u;
function isOocReply(raw, previous) {
    if (!previous?.is_user || previous.is_system || typeof previous.mes !== 'string' ||
        !oocStart.test(previous.mes) || typeof raw !== 'string' || !oocStart.test(raw)) return false;
    const body = raw.replace(oocStart, '');
    return !!body.trim() && !/<\/?(?:scene_prep|think|thinking|infoblock)\b|^[\t *#\d.)-]*(?:Progression|Target Length|Relationship Progression|STOP|[a-z][a-z &-]* Check)\s*:/im.test(body);
}

// Called before other message listeners and the normal ST save. Never scan chat history.
export function recoverPost(message, type, previous) {
    if (!['normal', 'regenerate', 'swipe'].includes(type) || !message ||
        message.is_user || message.is_system || typeof message.mes !== 'string' || message.mes.trim()) return false;
    const { extra, swipe_id: id, swipes, swipe_info: info } = message;
    if (extra?.reasoning_type !== 'parsed' || !/gemini/i.test(extra.model ?? '') ||
        extra.display_text || (!completePost(extra.reasoning) && !isOocReply(extra.reasoning, previous))) return false;
    const post = extra.reasoning;
    if (swipes?.length && (!Number.isInteger(id) || typeof swipes[id] !== 'string' || swipes[id].trim())) return false;
    const meta = info?.[id]?.extra;
    if (meta?.reasoning && meta.reasoning !== post) return false;

    message.mes = post;
    if (swipes?.length) swipes[id] = post;
    for (const fields of [extra, meta]) {
        if (!fields) continue;
        delete fields.reasoning;
        delete fields.reasoning_type;
        delete fields.reasoning_duration;
    }
    return true;
}
