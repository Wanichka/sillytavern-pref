import { applyPrefill, DEFAULTS, getSkipReason, normalizeSettings } from './core.mjs';
import { recoverPost } from './recovery.mjs';

const SETTINGS_KEY = 'gemini_prefill';
const ROOT_ID = 'wgp-settings';
let panelPromise = null;
let status = { kind: 'idle', text: 'Готово. Укажи текст начала ответа.' };

function getSettings() {
    const ctx = SillyTavern.getContext();
    const saved = ctx.extensionSettings[SETTINGS_KEY];
    const normalized = normalizeSettings(saved);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        ctx.extensionSettings[SETTINGS_KEY] = normalized;
        ctx.saveSettingsDebounced();
    } else {
        const changed = Object.keys(DEFAULTS).some(key => saved[key] !== normalized[key]);
        Object.assign(saved, normalized);
        if (changed) ctx.saveSettingsDebounced();
    }
    return ctx.extensionSettings[SETTINGS_KEY];
}

function setStatus(kind, text) {
    status = { kind, text };
    const element = document.getElementById('wgp-status');
    if (element) {
        element.dataset.kind = kind;
        element.textContent = text;
    }
}

const SKIP_TEXT = {
    disabled: 'Расширение выключено.',
    'invalid-request': 'В запросе нет списка сообщений.',
    'not-gemini': 'Пропущено: выбрана другая модель. Расширение работает только с Gemini.',
    'unsupported-source': 'Это подключение не поддерживается. Доступны AI Studio, Vertex AI, OpenRouter, OpenAI и Custom.',
    'empty-prefill': 'Текст начала ответа пустой — запрос отправлен без изменений.',
    'single-message': 'Не применено: режим «Single user message» удаляет вызовы инструментов. Выбери другой режим обработки промпта.',
    'skip-continue': 'Продолжение ответа пропущено. Его можно включить в дополнительных режимах.',
    'skip-quiet': 'Фоновый запрос пропущен.',
    'skip-impersonate': 'Генерация за пользователя пропущена.',
    'unsupported-type': 'Этот режим генерации не поддерживается.',
    'other-prefill': 'Не применено: в запросе уже работает Silly Prefill. Отключи одно из двух расширений.',
};

function handleRequest(request) {
    try {
        const ctx = SillyTavern.getContext();
        const settings = getSettings();
        const reason = getSkipReason(request, settings);
        if (reason) {
            setStatus('idle', SKIP_TEXT[reason] ?? 'Запрос отправлен без изменений.');
            return;
        }
        const raw = settings.source === 'native' ? ctx.powerUserSettings.user_prompt_bias : settings.prefill;
        // Resolve macros once, before changing anything in the request.
        const prefill = ctx.substituteParams(String(raw ?? ''));
        const beforeTool = ctx.substituteParams(settings.beforeTool);
        const result = applyPrefill(request, settings, { prefill, beforeTool, showThoughts: ctx.chatCompletionSettings?.show_thoughts });
        setStatus(result.applied ? 'success' : 'idle', result.applied
            ? `Применено к ${result.model}: ${result.chars} символов. Это подтверждение изменения запроса, а не ответа API.`
            : (SKIP_TEXT[result.reason] ?? 'Запрос отправлен без изменений.'));
        if (result.summaryMode === 'requested') setStatus('success', 'Prefill применён. Фоновые сводки запрошены. Получение зависит от прокси.');
        if (result.summaryMode === 'visible') setStatus('idle', 'Prefill применён без сводок. Сними «Запрашивать рассуждения» в настройках Таверны.');
        if (result.summaryMode === 'unsupported') setStatus('idle', 'Prefill применён без сводок. Нужен стриминг через AI Studio или Vertex AI.');
        if (settings.debug) console.debug('[Gemini Prefill]', result);
    } catch (error) {
        setStatus('error', 'Не удалось подготовить начало ответа. Проверь консоль браузера.');
        console.error('[Gemini Prefill] Не удалось подготовить запрос:', error.name);
    }
}

function updatePanel() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    const settings = getSettings();
    for (const element of root.querySelectorAll('[data-wgp-key]')) {
        const value = settings[element.dataset.wgpKey];
        if (element.type === 'checkbox') element.checked = value;
        else element.value = value;
    }
    root.querySelector('[data-wgp-key="prefill"]').disabled = settings.source === 'native';
    const raw = settings.source === 'native'
        ? SillyTavern.getContext().powerUserSettings.user_prompt_bias : settings.prefill;
    root.querySelector('#wgp-count').textContent = `${String(raw ?? '').length} символов`;
    setStatus(status.kind, status.text);
}

async function mountPanel() {
    if (document.getElementById(ROOT_ID)) return;
    if (panelPromise) return panelPromise;
    panelPromise = (async () => {
        const container = document.getElementById('extensions_settings2');
        if (!container) return;
        // Derive the path from this module: renaming the installation folder is fine.
        const pathname = new URL('.', import.meta.url).pathname;
        const extensionPath = pathname.split('/scripts/extensions/')[1];
        if (!extensionPath) throw new Error('Не удалось определить папку расширения.');
        const ctx = SillyTavern.getContext();
        const html = await ctx.renderExtensionTemplateAsync(decodeURIComponent(extensionPath.replace(/\/$/, '')), 'settings');
        if (document.getElementById(ROOT_ID)) return;
        container.insertAdjacentHTML('beforeend', html);
        const root = document.getElementById(ROOT_ID);
        root.addEventListener('input', event => {
            const element = event.target;
            const key = element.dataset?.wgpKey;
            if (!Object.hasOwn(DEFAULTS, key)) return;
            getSettings()[key] = element.type === 'checkbox' ? element.checked : element.value;
            ctx.saveSettingsDebounced();
            updatePanel();
            setStatus('idle', 'Настройки сохранены. Применятся к следующему подходящему запросу.');
        });
        document.getElementById('start_reply_with')?.addEventListener('input', updatePanel);
        updatePanel();
    })().catch(error => {
        console.error('[Gemini Prefill] Не удалось открыть настройки:', error.name);
        setStatus('error', 'Не удалось открыть настройки расширения. Обнови страницу.');
    }).finally(() => { panelPromise = null; });
    return panelPromise;
}

function onReply(id, type) {
    try {
        const ctx = SillyTavern.getContext();
        const settings = getSettings();
        if (!settings.enabled || !settings.recoverPosts || id !== ctx.chat.length - 1) return;
        const parser = ctx.powerUserSettings?.reasoning;
        if (!parser?.auto_parse || parser.prefix !== '<scene_prep>' || parser.suffix !== '</scene_prep>') return;
        const message = ctx.chat[id];
        if (!recoverPost(message, type, ctx.chat[id - 1])) return;
        ctx.updateMessageBlock(id, message);
        setStatus('success', 'Пост восстановлен из «Размышлений».');
    } catch (error) {
        console.warn('[Gemini Prefill] Ошибка восстановления поста:', error.name);
    }
}

function register() {
    const ctx = SillyTavern.getContext();
    ctx.eventSource.makeLast(ctx.eventTypes.CHAT_COMPLETION_SETTINGS_READY, handleRequest);
    ctx.eventSource.makeFirst(ctx.eventTypes.MESSAGE_RECEIVED, onReply);
}

getSettings();
register();
const ctx = SillyTavern.getContext();
ctx.eventSource.on(ctx.eventTypes.APP_READY, () => {
    register();
    void mountPanel();
});
if (ctx.eventTypes.CHATCOMPLETION_MODEL_CHANGED) {
    ctx.eventSource.on(ctx.eventTypes.CHATCOMPLETION_MODEL_CHANGED, () => setStatus('idle', 'Модель изменена. Ожидаю следующий запрос.'));
}
if (ctx.eventTypes.SETTINGS_LOADED) ctx.eventSource.on(ctx.eventTypes.SETTINGS_LOADED, updatePanel);
if (document.readyState !== 'loading') void mountPanel();
