import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPrefill } from '../core.mjs';
for (const [type, source, stream, showThoughts, enabled, expected] of [
    ['normal', 'makersuite', true, false, true, 'requested'],
    ['swipe', 'vertexai', true, false, true, 'requested'],
    ['regenerate', 'makersuite', true, false, true, 'requested'],
    ['normal', 'makersuite', true, true, true, 'visible'],
    ['normal', 'makersuite', false, false, true, 'unsupported'],
    ['normal', 'custom', true, false, true, 'unsupported'],
    ['normal', 'makersuite', true, false, false, 'off'],
]) {
    test([type, source, stream, showThoughts, enabled, expected].join(' '), () => {
        const request = { messages: [{role:'user', content:'test'}], type, model:'gemini-4-carbon',
            chat_completion_source:source, stream, reasoning_effort:'high', include_reasoning:showThoughts };
        const result = applyPrefill(request, {backgroundSummaries:enabled}, {prefill:'<scene_prep>', showThoughts});
        assert.equal(result.summaryMode, expected);
        assert.equal(request.include_reasoning, expected === 'requested');
        assert.equal(request.reasoning_effort, 'high');
    });
}
