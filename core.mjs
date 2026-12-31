// Request transformation only. No I/O, credentials, or persistent chat edits.
export const TOOL_NAME = 'gemini_prefill';
export const SIGNATURE_PLACEHOLDER = 'skip_thought_signature_validator';
export const DEFAULTS = Object.freeze({
    enabled: true,
    recoverPosts: true,
    backgroundSummaries: false,
    source: 'custom',
    prefill: '',
    beforeTool: '',
    signature: true,
    includeContinue: false,
    includeQuiet: false,
    includeImpersonate: false,
    debug: false,
});

const SOURCES = new Set(['makersuite', 'vertexai', 'openrouter', 'openai', 'custom']);
const NORMAL_TYPES = new Set(['normal', 'regenerate', 'swipe']);
const EXTRA_TYPES = { continue: 'includeContinue', quiet: 'includeQuiet', impersonate: 'includeImpersonate' };
const TOOL_PROCESSING = { claude: 'merge_tools', merge: 'merge_tools', semi: 'semi_tools', strict: 'strict_tools' };
let sequence = 0;

function createCallId() {
    const suffix = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}_${++sequence}`;
    return `wgp_${suffix}`;
}

export function normalizeSettings(saved = {}) {
    const settings = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
        if (typeof saved?.[key] === typeof DEFAULTS[key]) settings[key] = saved[key];
    }
    if (!['custom', 'native'].includes(settings.source)) settings.source = 'custom';
    return settings;
}

// Recognize only this extension's own synthetic pair, leaving real tool calls alone.
function ownTailLength(messages) {
    if (messages.length < 2) return 0;
    const assistant = messages.at(-2);
    const result = messages.at(-1);
    const calls = assistant?.tool_calls;
    const call = calls?.[0];
    if (assistant?.role !== 'assistant' || assistant.content !== '' || calls?.length !== 1
        || call?.function?.name !== TOOL_NAME || !String(call?.id ?? '').startsWith('wgp_')
        || result?.role !== 'tool' || result.name !== TOOL_NAME || result.tool_call_id !== call.id) return 0;
    let args;
    try { args = JSON.parse(call.function.arguments); } catch { return 0; }
    if (args?.mode !== 'assistant_prefill') return 0;
    const before = messages.at(-3);
    return args.before === true && before?.role === 'assistant'
        && typeof before.content === 'string' && !before.tool_calls?.length ? 3 : 2;
}

/** Check eligibility before evaluating macros, which can have side effects. */
export function getSkipReason(request, rawSettings) {
    const settings = normalizeSettings(rawSettings);
    if (!settings.enabled) return 'disabled';
    if (!request || !Array.isArray(request.messages)) return 'invalid-request';
    const model = String(request.model ?? '').toLowerCase();
    if (!/(^|[/\s:])gemini(?:[-/]|$)/.test(model)) return 'not-gemini';
    const source = String(request.chat_completion_source ?? '').toLowerCase();
    if (!SOURCES.has(source)) return 'unsupported-source';
    const type = String(request.type ?? 'normal').toLowerCase();
    if (Object.hasOwn(EXTRA_TYPES, type)) {
        if (!settings[EXTRA_TYPES[type]]) return `skip-${type}`;
    } else if (!NORMAL_TYPES.has(type)) return 'unsupported-type';
    if (request.custom_prompt_post_processing === 'single') return 'single-message';
    if (request.messages.some(message => message?.role === 'tool'
        && message?.name === 'silly_prefill')) return 'other-prefill';
    return null;
}

/** Mutates only the outgoing request, and only after all validation succeeds. */
export function applyPrefill(request, rawSettings, inputs = {}) {
    const settings = normalizeSettings(rawSettings);
    const reason = getSkipReason(request, settings);
    if (reason) return { applied: false, reason };
    const skip = value => ({ applied: false, reason: value });
    const source = String(request.chat_completion_source).toLowerCase();
    const type = String(request.type ?? 'normal').toLowerCase();
    const prefill = String(inputs.prefill ?? settings.prefill);
    const before = String(inputs.beforeTool ?? settings.beforeTool);
    if (!prefill.trim()) return skip('empty-prefill');

    // Work on a new array: saved history and other extensions' arrays stay intact.
    const messages = request.messages.slice();
    const tailLength = ownTailLength(messages);
    if (tailLength) messages.splice(-tailLength, tailLength);
    const last = messages.at(-1);
    let replacedNative = false;
    if (settings.source === 'native' && type !== 'continue'
        && last?.role === 'assistant' && last.content === prefill && !last.tool_calls?.length) {
        messages.pop();
        replacedNative = true;
    }

    const id = inputs.callId ?? createCallId();
    const call = {
        id,
        type: 'function',
        function: {
            name: TOOL_NAME,
            arguments: JSON.stringify({ mode: 'assistant_prefill', ...(before.trim() ? { before: true } : {}) }),
        },
    };
    if (settings.signature) {
        call.signature = SIGNATURE_PLACEHOLDER;
        if (source === 'openai' || source === 'custom') {
            call.extra_content = { google: { thought_signature: SIGNATURE_PLACEHOLDER } };
        }
    }
    if (before.trim()) messages.push({ role: 'assistant', content: before });
    messages.push(
        { role: 'assistant', content: '', tool_calls: [call] },
        { role: 'tool', name: TOOL_NAME, tool_call_id: id, content: prefill },
    );
        request.messages = messages;

    // Gemini streaming parser ignores thought parts when the UI setting is off.
    let summaryMode = 'off';
    if (prefill.includes('<scene_prep>')) {
        if (settings.backgroundSummaries && NORMAL_TYPES.has(type)) {
            if (!['makersuite', 'vertexai'].includes(source) || request.stream !== true) summaryMode = 'unsupported';
            else if (inputs.showThoughts !== false) summaryMode = 'visible';
            else summaryMode = 'requested';
        }
        request.include_reasoning = summaryMode === 'requested';
    }

    const upgraded = TOOL_PROCESSING[request.custom_prompt_post_processing];
    if (upgraded) request.custom_prompt_post_processing = upgraded;
    return { applied: true, model: request.model, type, source, chars: prefill.length, replacedNative, summaryMode };
}
